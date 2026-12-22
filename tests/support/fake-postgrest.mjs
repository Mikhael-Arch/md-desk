// TEST ONLY. A small stand-in for Supabase's REST layer (PostgREST), in front of a real Postgres.
// It understands the requests @supabase/supabase-js sends (select / filters / order / limit / count /
// insert / upsert / update / delete / rpc) and runs them as the `service_role` database role, exactly
// like Supabase does, so missing GRANTs, constraints, foreign keys and types fail here as they would live.
// It is never used by the app in production.
import http from "node:http";
import { attachFakeRealtime } from "./fake-realtime.mjs";

const IDENT = /^[a-z_][a-z0-9_]*$/;
const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns", "or", "and"]);
const OPS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE", ilike: "ILIKE" };

class HttpError extends Error {
  constructor(status, body) {
    super(body.message);
    this.status = status;
    this.body = body;
  }
}

const q = (id) => {
  if (!IDENT.test(id)) throw new HttpError(400, { code: "PGRST100", message: `Bad identifier: ${id}`, details: null, hint: null });
  return `"${id}"`;
};

/** Split on commas that are not inside parentheses or double quotes. */
function splitTop(s) {
  const out = [];
  let depth = 0;
  let inQ = false;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === "\\" && i + 1 < s.length) {
        cur += c + s[++i];
        continue;
      }
      if (c === '"') inQ = false;
      cur += c;
      continue;
    }
    if (c === '"') inQ = true;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur !== "") out.push(cur);
  return out;
}

const unquote = (v) => (v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, "$1") : v);

/** Turn one PostgREST filter ("eq.5", "not.is.null", "in.(a,b)") on a column into SQL. */
function filterSql(column, expr, params) {
  let negate = false;
  let rest = expr;
  if (rest.startsWith("not.")) {
    negate = true;
    rest = rest.slice(4);
  }
  const dot = rest.indexOf(".");
  if (dot < 0) throw new HttpError(400, { code: "PGRST100", message: `Bad filter ${column}=${expr}`, details: null, hint: null });
  const op = rest.slice(0, dot);
  const val = rest.slice(dot + 1);
  const col = q(column);
  let sql;
  if (op in OPS) {
    let v = val;
    if (op === "like" || op === "ilike") v = v.replace(/\*/g, "%");
    params.push(v);
    sql = `${col} ${OPS[op]} $${params.length}`;
  } else if (op === "is") {
    const m = { null: "NULL", true: "TRUE", false: "FALSE", unknown: "UNKNOWN" }[val.toLowerCase()];
    if (!m) throw new HttpError(400, { code: "PGRST100", message: `Bad is value ${val}`, details: null, hint: null });
    sql = `${col} IS ${m}`;
  } else if (op === "in") {
    if (!val.startsWith("(") || !val.endsWith(")")) throw new HttpError(400, { code: "PGRST100", message: "Bad in()", details: null, hint: null });
    const items = splitTop(val.slice(1, -1)).map(unquote);
    if (items.length === 0) sql = "FALSE";
    else {
      const ph = items.map((it) => {
        params.push(it);
        return `$${params.length}`;
      });
      sql = `${col} IN (${ph.join(",")})`;
    }
  } else {
    throw new HttpError(400, { code: "PGRST100", message: `Operator ${op} not supported by the test adapter`, details: null, hint: null });
  }
  return negate ? `NOT (${sql})` : sql;
}

/** or=(a.eq.1,b.is.null,and(c.gt.2,d.lt.3)) */
function logicSql(kind, body, params) {
  if (!body.startsWith("(") || !body.endsWith(")")) throw new HttpError(400, { code: "PGRST100", message: "Bad or/and", details: null, hint: null });
  const parts = splitTop(body.slice(1, -1)).map((p) => {
    const m = p.match(/^(not\.)?(or|and)(\(.*\))$/);
    if (m) {
      const inner = logicSql(m[2], m[3], params);
      return m[1] ? `NOT ${inner}` : inner;
    }
    const d = p.indexOf(".");
    return filterSql(p.slice(0, d), p.slice(d + 1), params);
  });
  return `(${parts.join(kind === "or" ? " OR " : " AND ")})`;
}

function whereSql(url, params) {
  const conds = [];
  for (const [k, v] of url.searchParams) {
    if (k === "or" || k === "and") conds.push(logicSql(k, v, params));
    else if (!RESERVED.has(k)) conds.push(filterSql(k, v, params));
  }
  return conds.length ? `WHERE ${conds.join(" AND ")}` : "";
}

function selectList(url) {
  const raw = url.searchParams.get("select");
  if (!raw || raw === "*") return "*";
  return splitTop(raw)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      if (c === "*") return "*";
      if (c.includes("(")) throw new HttpError(400, { code: "PGRST100", message: "Embedded resources are not supported by the test adapter", details: null, hint: null });
      const [alias, col] = c.includes(":") ? c.split(":") : [null, c];
      return alias ? `${q(col)} AS ${q(alias)}` : q(col);
    })
    .join(", ");
}

function orderSql(url) {
  const raw = url.searchParams.get("order");
  if (!raw) return "";
  const parts = raw.split(",").map((p) => {
    const [col, ...mods] = p.split(".");
    let s = q(col);
    if (mods.includes("desc")) s += " DESC";
    if (mods.includes("nullsfirst")) s += " NULLS FIRST";
    if (mods.includes("nullslast")) s += " NULLS LAST";
    return s;
  });
  return `ORDER BY ${parts.join(", ")}`;
}

function limitSql(url) {
  let s = "";
  const limit = url.searchParams.get("limit");
  const offset = url.searchParams.get("offset");
  if (limit !== null) s += ` LIMIT ${Math.max(0, parseInt(limit, 10) || 0)}`;
  if (offset !== null) s += ` OFFSET ${Math.max(0, parseInt(offset, 10) || 0)}`;
  return s;
}

function prefer(req) {
  const p = {};
  for (const part of String(req.headers["prefer"] || "").split(",")) {
    const [k, v] = part.trim().split("=");
    if (k) p[k] = v;
  }
  return p;
}

const toParam = (v) => (v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v));

function pgErrorToHttp(err) {
  const map = { "23505": 409, "23503": 409, "23514": 400, "23502": 400, "22P02": 400, "22007": 400, "22008": 400, "22001": 400, "42501": 403, "42703": 400, "42P01": 404, "42883": 404, "57014": 500 };
  return new HttpError(map[err.code] ?? 400, { code: err.code, message: err.message, details: err.detail ?? null, hint: err.hint ?? null });
}

export function createFakePostgrest({ pool, serviceKey, anonKey }) {
  const pkCache = new Map();
  const fault = { mode: "ok", delayMs: 0 };
  const stats = { requests: 0, byTable: {} };

  async function primaryKey(client, table) {
    if (pkCache.has(table)) return pkCache.get(table);
    const r = await client.query(
      `select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
       where i.indrelid = $1::regclass and i.indisprimary`,
      [`public.${table}`]
    );
    const pk = r.rows.map((x) => x.attname);
    pkCache.set(table, pk);
    return pk;
  }

  /** What run() should send back. */
  const answer = (status, body, headers) => ({ status, body, headers });

  /**
   * Do one request in one transaction and send its answer. Like the real PostgREST, the answer goes out only after
   * the COMMIT: sent any earlier, the caller's next query (on another connection) may not see what was just saved.
   */
  async function run(req, res, role, fn) {
    const { status, body, headers } = await transaction(req.headers["x-test-now"], role, fn);
    sendRaw(res, status, body, headers);
  }

  async function transaction(testNow, role, fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (testNow) await client.query("select set_config('testclock.at', $1, true)", [testNow]); // see testdb.mjs
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SET LOCAL statement_timeout = '8s'");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      if (e instanceof HttpError) throw e;
      throw pgErrorToHttp(e);
    } finally {
      client.release();
    }
  }

  async function readBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const s = Buffer.concat(chunks).toString("utf8");
    if (!s) return undefined;
    try {
      return JSON.parse(s);
    } catch {
      throw new HttpError(400, { code: "PGRST102", message: "Empty or invalid json", details: null, hint: null });
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");

    // Test controls (simulate Supabase being down, slow or paused).
    if (url.pathname === "/__test/fault") {
      const body = (await readBody(req)) ?? {};
      fault.mode = body.mode ?? "ok";
      fault.delayMs = body.delayMs ?? 0;
      return send(res, 200, { ok: true, fault });
    }
    if (url.pathname === "/__test/stats") return send(res, 200, stats);
    if (realtime && (await realtime.handle(req, res, readBody))) return;

    if (fault.mode === "down") {
      req.socket.destroy(); // connection dropped, like an unreachable server
      return;
    }
    if (fault.mode === "paused") {
      return send(res, 503, { message: "Project paused" }, { "Retry-After": "0" });
    }
    if (fault.delayMs) await new Promise((r) => setTimeout(r, fault.delayMs));

    const key = String(req.headers["authorization"] || "").replace(/^Bearer\s+/i, "") || String(req.headers["apikey"] || "");
    const role = key === serviceKey ? "service_role" : key === anonKey ? "anon" : null;
    if (!role) throw new HttpError(401, { code: "PGRST301", message: "Invalid API key", details: null, hint: null });

    const m = url.pathname.match(/^\/rest\/v1\/(rpc\/)?([a-z_][a-z0-9_]*)$/);
    if (!m) throw new HttpError(404, { code: "PGRST000", message: "Not found", details: null, hint: null });
    const isRpc = !!m[1];
    const name = m[2];
    stats.requests++;
    stats.byTable[name] = (stats.byTable[name] ?? 0) + 1;
    const pref = prefer(req);
    const accept = String(req.headers["accept"] || "");
    const wantObject = accept.includes("vnd.pgrst.object");
    const method = req.method;

    if (isRpc) {
      const args = method === "GET" ? Object.fromEntries(url.searchParams) : (await readBody(req)) ?? {};
      return run(req, res, role, async (c) => {
        const fn = await c.query(
          `select p.proretset, t.typtype, t.typname from pg_proc p join pg_type t on t.oid = p.prorettype
           where p.proname = $1 and p.pronamespace = 'public'::regnamespace`,
          [name]
        );
        if (!fn.rows.length) throw new HttpError(404, { code: "PGRST202", message: `Could not find the function public.${name}`, details: null, hint: null });
        const params = [];
        const argSql = Object.entries(args)
          .map(([k, v]) => {
            params.push(toParam(v));
            return `${q(k)} => $${params.length}`;
          })
          .join(", ");
        const { proretset, typtype } = fn.rows[0];
        let sql;
        if (proretset || typtype === "c") sql = `select coalesce(json_agg(_x), '[]'::json)::text as body from public.${q(name)}(${argSql}) _x`;
        else sql = `select to_json(public.${q(name)}(${argSql}))::text as body`;
        const r = await c.query(sql, params);
        let body = r.rows[0].body;
        if (wantObject && (proretset || typtype === "c")) {
          const arr = JSON.parse(body);
          if (arr.length !== 1) throw new HttpError(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${arr.length} rows`, hint: null });
          body = JSON.stringify(arr[0]);
        }
        return answer(200, body);
      });
    }

    const table = q(name);

    if (method === "GET" || method === "HEAD") {
      return run(req, res, role, async (c) => {
        const params = [];
        const where = whereSql(url, params);
        const sql = `select coalesce(json_agg(_x), '[]'::json)::text as body, count(*)::int as n from (select ${selectList(url)} from public.${table} ${where} ${orderSql(url)} ${limitSql(url)}) _x`;
        const r = await c.query(sql, params);
        const headers = {};
        const n = r.rows[0].n;
        if (pref.count === "exact") {
          const cnt = await c.query(`select count(*)::int as n from public.${table} ${where}`, params);
          const total = cnt.rows[0].n;
          const offset = parseInt(url.searchParams.get("offset") || "0", 10);
          headers["Content-Range"] = n > 0 ? `${offset}-${offset + n - 1}/${total}` : `*/${total}`;
        } else {
          headers["Content-Range"] = n > 0 ? `0-${n - 1}/*` : "*/*";
        }
        let body = r.rows[0].body;
        if (wantObject) {
          if (n !== 1) throw new HttpError(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${n} rows`, hint: null });
          body = JSON.stringify(JSON.parse(body)[0]);
        }
        return answer(200, method === "HEAD" ? "" : body, headers);
      });
    }

    const returnRep = pref.return === "representation";
    const wrap = (inner, params, c, status) =>
      c
        .query(`with _m as (${inner} returning *) select coalesce(json_agg(_x), '[]'::json)::text as body, count(*)::int as n from (select ${selectList(url)} from _m) _x`, params)
        .then((r) => {
          const n = r.rows[0].n;
          if (!returnRep) return answer(status === 201 ? 201 : 204, "", { "Content-Range": `*/${n}` });
          let body = r.rows[0].body;
          if (wantObject) {
            if (n !== 1) throw new HttpError(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${n} rows`, hint: null });
            body = JSON.stringify(JSON.parse(body)[0]);
          }
          return answer(status, body, { "Content-Range": `*/${n}` });
        });

    if (method === "POST") {
      const body = await readBody(req);
      const rows = Array.isArray(body) ? body : body && typeof body === "object" ? [body] : null;
      if (!rows) throw new HttpError(400, { code: "PGRST102", message: "Empty or invalid json", details: null, hint: null });
      const cols = url.searchParams.get("columns")?.split(",").map((c) => c.trim().replace(/^"(.*)"$/, "$1")) ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
      return run(req, res, role, async (c) => {
        const params = [];
        const missingDefault = pref.missing === "default";
        const values = rows
          .map(
            (r) =>
              `(${cols
                .map((k) => {
                  if (!(k in r) && missingDefault) return "DEFAULT";
                  params.push(toParam(r[k]));
                  return `$${params.length}`;
                })
                .join(", ")})`
          )
          .join(", ");
        let sql = cols.length ? `insert into public.${table} (${cols.map(q).join(", ")}) values ${values}` : `insert into public.${table} default values`;
        if (pref.resolution) {
          const target = url.searchParams.get("on_conflict")?.split(",") ?? (await primaryKey(c, name));
          if (pref.resolution === "ignore-duplicates") sql += ` on conflict (${target.map(q).join(", ")}) do nothing`;
          else {
            const set = cols.filter((k) => !target.includes(k)).map((k) => `${q(k)} = excluded.${q(k)}`);
            sql += set.length ? ` on conflict (${target.map(q).join(", ")}) do update set ${set.join(", ")}` : ` on conflict (${target.map(q).join(", ")}) do nothing`;
          }
        }
        return wrap(sql, params, c, 201);
      });
    }

    if (method === "PATCH") {
      const body = await readBody(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, { code: "PGRST102", message: "Empty or invalid json", details: null, hint: null });
      return run(req, res, role, async (c) => {
        const params = [];
        const set = Object.entries(body).map(([k, v]) => {
          params.push(toParam(v));
          return `${q(k)} = $${params.length}`;
        });
        if (!set.length) return answer(204, "");
        const where = whereSql(url, params);
        return wrap(`update public.${table} set ${set.join(", ")} ${where}`, params, c, 200);
      });
    }

    if (method === "DELETE") {
      return run(req, res, role, async (c) => {
        const params = [];
        const where = whereSql(url, params);
        return wrap(`delete from public.${table} ${where}`, params, c, 200);
      });
    }

    throw new HttpError(405, { code: "PGRST000", message: "Method not allowed", details: null, hint: null });
  }

  function sendRaw(res, status, body, headers = {}) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
    res.end(body);
  }
  function send(res, status, obj, headers = {}) {
    sendRaw(res, status, JSON.stringify(obj), headers);
  }

  let realtime = null;
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent || res.destroyed) return;
      if (e instanceof HttpError) return send(res, e.status, e.body);
      console.error("[fake-postgrest]", e);
      send(res, 500, { code: "XX000", message: String(e?.message || e), details: null, hint: null });
    });
  });
  realtime = attachFakeRealtime(server, { serviceKey, anonKey });
  return { server, fault, stats };
}
