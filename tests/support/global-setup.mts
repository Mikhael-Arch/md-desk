import type { TestProject } from "vitest/node";
// @ts-expect-error plain JS helper
import { startTestDb } from "./testdb.mjs";

// One throw-away Postgres for the whole unit-test run. Never your real Supabase.
export default async function setup(project: TestProject) {
  const db = await startTestDb({ name: "unit", pgPort: 54391, httpPort: 54392, databases: ["mddesk_test", "mddesk_restore", "mddesk_fresh", "mddesk_upgraded"] });
  project.provide("testdb", { url: db.url, serviceKey: db.serviceKey, pgPort: db.pgPort });
  return async () => {
    await db.stop();
  };
}

