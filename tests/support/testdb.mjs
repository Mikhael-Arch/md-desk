// TEST ONLY. Starts a private, throw-away Postgres on this laptop (never your real Supabase),
// loads supabase/schema.sql into it the way the Supabase SQL Editor would (twice, to prove it's
// safe to re-run), and puts the Supabase-style REST layer in front of it.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { createFakePostgrest } from "./fake-postgrest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const SERVICE_KEY = "test-service-role-key-not-a-real-secret-0001";
export const ANON_KEY = "test-anon-key-not-a-real-secret-0002";
const PG_PASSWORD = "test-only-password";

const ROLES_SQL = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
end $$;
`;
// Like Supabase: the API roles may use the public schema, but get NO table privileges unless schema.sql grants them.
const DB_SETUP_SQL = `
grant usage on schema public to anon, authenticated, service_role;
create extension if not exists pgcrypto;
`;

export function schemaSql() {
  return fs.readFileSync(path.join(ROOT, "supabase/schema.sql"), "utf8");
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // exists, owned by someone else
  }
}

/**
 * Refuse to start when another test run is still using this database folder or these ports.
 * Taking over a live database used to delete its postmaster.pid and then `drop database … with (force)`,
 * which ends the other run's connections ("terminating connection due to administrator command") in the
 * middle of a test, and the other run's exit then stopped Postgres under this one (ECONNREFUSED).
 * A postmaster.pid whose process is gone (a crash) is stale and is removed.
 */
export async function claimTestDb({ dir, ports }) {
  const pidFile = path.join(dir, "postmaster.pid");
  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, "utf8").split("\n")[0]);
    if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) {
      throw new Error(
        `Another test run is using ${path.relative(ROOT, dir)} (Postgres pid ${pid}). ` +
          `Wait for it to finish (or stop it), then run the tests again. Two runs at once break each other.`
      );
    }
    fs.rmSync(pidFile); // stale after a crash
  }
  for (const port of ports) {
    if (await portInUse(port)) {
      throw new Error(`Port ${port} is already in use (probably another test run). Wait for it to finish, then run the tests again.`);
    }
  }
}

/**
 * Start Postgres + the REST layer.
 * @param {{ name: string, pgPort: number, httpPort: number, databases?: string[] }} opts
 */
export async function startTestDb({ name, pgPort, httpPort, databases = ["mddesk_test"], quiet = true }) {
  const dir = path.join(ROOT, ".testdb", `pg-${name}`);
  const fresh = !fs.existsSync(path.join(dir, "PG_VERSION"));
  await claimTestDb({ dir, ports: [pgPort, httpPort] });
  const server = new EmbeddedPostgres({
    databaseDir: dir,
    user: "postgres",
    password: PG_PASSWORD,
    port: pgPort,
    persistent: true,
    onLog: quiet ? () => {} : console.log,
    onError: quiet ? () => {} : console.error,
    postgresFlags: ["-c", "timezone=UTC", "-c", "max_connections=60"],
  });
  if (fresh) await server.initialise();
  await server.start();

  const admin = new pg.Client({ host: "127.0.0.1", port: pgPort, user: "postgres", password: PG_PASSWORD, database: "postgres" });
  await admin.connect();
  await admin.query(ROLES_SQL);
  for (const db of databases) {
    await admin.query(`drop database if exists ${db} with (force)`);
    await admin.query(`create database ${db}`);
  }
  await admin.end();

  const connFor = (database) => ({ host: "127.0.0.1", port: pgPort, user: "postgres", password: PG_PASSWORD, database });
  const main = databases[0];
  const setup = new pg.Client(connFor(main));
  await setup.connect();
  await setup.query(DB_SETUP_SQL);
  await setup.query(schemaSql());
  await setup.query(schemaSql()); // second run must succeed too (safe to re-run)
  await setup.end();

  const pool = new pg.Pool({ ...connFor(main), max: 20 });
  // Return dates/timestamps as text (the REST layer serialises with json_agg anyway).
  const { server: http, fault, stats } = createFakePostgrest({ pool, serviceKey: SERVICE_KEY, anonKey: ANON_KEY });
  await new Promise((resolve) => http.listen(httpPort, "127.0.0.1", resolve));

  const url = `http://127.0.0.1:${httpPort}`;

  async function sql(text, params) {
    const c = await pool.connect();
    try {
      return await c.query(text, params);
    } finally {
      c.release();
    }
  }

  async function reset() {
    const r = await sql(`select tablename from pg_tables where schemaname = 'public'`);
    const tables = r.rows.map((x) => `public."${x.tablename}"`);
    if (tables.length) await sql(`truncate ${tables.join(", ")} cascade`);
    fault.mode = "ok";
    fault.delayMs = 0;
  }

  async function stop() {
    await new Promise((resolve) => http.close(() => resolve()));
    http.closeAllConnections?.();
    await pool.end();
    await server.stop();
  }

  return { url, serviceKey: SERVICE_KEY, anonKey: ANON_KEY, sql, reset, stop, fault, stats, connFor, pgPort };
}
