// supabase/schema.sql (a new install) must give exactly the same database as the upgrade files in
// supabase/migrations/ run in number order (an older install brought up to date). Each file is run twice,
// to prove it is safe to run again. Also checks the reminder schedule file (supabase/cron.sql).
import { readFileSync, readdirSync } from "fs";
import { afterAll, beforeAll, describe, expect, it, inject } from "vitest";
import pg from "pg";

const conn = (database: string) => ({ host: "127.0.0.1", port: inject("testdb").pgPort, user: "postgres", password: "test-only-password", database });
// Like a new Supabase project: the API roles may use the schema, but get nothing else unless the SQL grants it.
const PROJECT_SETUP = "grant usage on schema public to anon, authenticated, service_role; create extension if not exists pgcrypto;";
const MIGRATIONS = readdirSync("supabase/migrations").filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();

const fresh = new pg.Client(conn("mddesk_fresh"));
const upgraded = new pg.Client(conn("mddesk_upgraded"));

/** Everything that defines the database, sorted, so two databases can be compared. */
async function catalog(c: pg.Client) {
  const q = async (text: string) => (await c.query(text)).rows;
  return {
    columns: await q(`select table_name, column_name, data_type, udt_name, is_nullable, column_default
                      from information_schema.columns where table_schema = 'public' order by 1, 2`),
    constraints: await q(`select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
                          from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`),
    indexes: await q(`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by 2`),
    functions: await q(`select p.proname, pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as result,
                               md5(regexp_replace(p.prosrc, '\\s+', ' ', 'g')) as body,
                               has_function_privilege('service_role', p.oid, 'execute') as service_role,
                               has_function_privilege('anon', p.oid, 'execute') as anon,
                               has_function_privilege('authenticated', p.oid, 'execute') as authenticated
                        from pg_proc p where p.pronamespace = 'public'::regnamespace
                          and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') -- not pgcrypto's own
                        order by 1, 2`),
    triggers: await q(`select tgrelid::regclass::text as tbl, tgname, pg_get_triggerdef(oid) as def
                       from pg_trigger where not tgisinternal order by 1, 2`),
    rls: await q(`select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1`),
    grants: await q(`select table_name, grantee, privilege_type from information_schema.role_table_grants
                     where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role') order by 1, 2, 3`),
  };
}

beforeAll(async () => {
  await fresh.connect();
  await upgraded.connect();
  await fresh.query(PROJECT_SETUP);
  await fresh.query(readFileSync("supabase/schema.sql", "utf8"));
  await upgraded.query(PROJECT_SETUP);
  for (const f of MIGRATIONS) {
    const text = readFileSync(`supabase/migrations/${f}`, "utf8");
    await upgraded.query(text);
    await upgraded.query(text);
  }
}, 120_000);

afterAll(async () => {
  await fresh.end();
  await upgraded.end();
});

describe("database setup files", () => {
  it("upgrade files are numbered 0001, 0002, … with no gaps", () => {
    expect(MIGRATIONS.map((f) => Number(f.slice(0, 4)))).toEqual(MIGRATIONS.map((_, i) => i + 1));
    expect(readdirSync("supabase/migrations").filter((f) => !MIGRATIONS.includes(f))).toEqual([]);
  });

  it("schema.sql alone equals all upgrade files run in order", async () => {
    const [a, b] = await Promise.all([catalog(fresh), catalog(upgraded)]);
    for (const k of Object.keys(a) as (keyof typeof a)[]) expect(b[k], k).toEqual(a[k]);
    expect(a.columns.length).toBeGreaterThan(100);
  });

  it("a new install has row-level security on every table and gives the public keys nothing", async () => {
    const { rls, grants, functions } = await catalog(fresh);
    expect(rls.filter((t) => !t.relrowsecurity)).toEqual([]);
    expect(grants.filter((g) => g.grantee !== "service_role")).toEqual([]);
    expect(functions.filter((f) => f.anon || f.authenticated)).toEqual([]);
    expect(functions.filter((f) => !f.service_role)).toEqual([]);
  });

  it("cron.sql does nothing until its placeholders are replaced, then checks them", async () => {
    const file = readFileSync("supabase/cron.sql", "utf8");
    expect(file).toContain("'https://YOUR-APP.vercel.app'");
    expect(file).toContain("'YOUR_CRON_SECRET'");
    await fresh.query(file); // placeholders left: skipped with a notice, no error
    const withValues = (url: string, secret: string) => file.replace("'https://YOUR-APP.vercel.app'", `'${url}'`).replace("'YOUR_CRON_SECRET'", `'${secret}'`);
    const long = "s".repeat(40);
    await expect(fresh.query(withValues("http://example.vercel.app", long))).rejects.toThrow(/must start with https/);
    await expect(fresh.query(withValues("https://example.vercel.app", "short"))).rejects.toThrow(/at least 32 characters/);
    // The test database has no pg_cron, like a Supabase project where it isn't turned on yet: a clear message.
    await expect(fresh.query(withValues("https://example.vercel.app", long))).rejects.toThrow(/Database › Extensions/);
  });
});
