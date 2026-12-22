#!/usr/bin/env node
// Restore MD Desk from a folder of backup CSV files. See docs/MAINTENANCE.md › "Restore drill".
//
//   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_SERVICE_ROLE_KEY=... node scripts/restore-backup.mjs "path/to/2026-12 folder"
//
// Add --yes to really write. Without it, it only shows what it would do.
// The database must already have the tables (run supabase/schema.sql first in a NEW project).
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { RESTORE_ORDER, csvToRows, restoreBackup } from "./restore-lib.mjs";

const args = process.argv.slice(2);
const folder = args.find((a) => !a.startsWith("--"));
const really = args.includes("--yes");
if (!folder || !fs.existsSync(folder)) {
  console.error('Usage: node scripts/restore-backup.mjs "folder with md-desk-*.csv files" [--yes]');
  process.exit(1);
}
const files = fs.readdirSync(folder).filter((f) => f.endsWith(".csv"));
const tables = {};
for (const table of RESTORE_ORDER) {
  // md-desk-<table>-<date>.csv; if several dates, take the newest.
  const matches = files.filter((f) => new RegExp(`^md-desk-${table}-\\d{4}-\\d{2}-\\d{2}\\.csv$`).test(f)).sort();
  if (matches.length) tables[table] = fs.readFileSync(path.join(folder, matches.at(-1)), "utf8");
}
console.log("Found:");
for (const [t, text] of Object.entries(tables)) console.log(`  ${t}: ${csvToRows(t, text).length} row(s)`);
const missing = RESTORE_ORDER.filter((t) => !(t in tables));
if (missing.length) console.log(`Not in this folder (skipped): ${missing.join(", ")}`);
if (!really) {
  console.log("\nNothing written. Run again with --yes to restore.");
  process.exit(0);
}
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first (from Supabase › Project Settings › API).");
  process.exit(1);
}
const client = createClient(url, key, { auth: { persistSession: false } });
const counts = await restoreBackup(client, tables, (m) => console.log("  restored " + m));
console.log("\nDone.", counts);
console.log("Next: set new passcodes in Manage access (passcodes are never in backups), and re-share calendar links.");
