// Restore MD Desk from the monthly backup CSV files (More › Backup). Used by scripts/restore-backup.mjs
// and by the restore drill test. Plain JavaScript so it runs with `node` and no build step.

/** Same rule as lib/csv.ts: a cell that would start a formula was saved with one extra leading apostrophe. */
const FORMULA_START = /^[\s']*[=+\-@]|^[\t\r]/;

/** Parse CSV text (quotes, commas and line breaks inside quotes, Excel's BOM) into rows of strings. */
export function parseCsv(text) {
  const s = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export function unescapeCell(v) {
  if (v.startsWith("'") && FORMULA_START.test(v.slice(1))) return v.slice(1);
  return v;
}

const JSON_COLUMNS = { voice_notes: ["suggestions"] };

/** CSV text → objects ready to insert (empty cells become null). */
export function csvToRows(table, text) {
  const [head, ...body] = parseCsv(text);
  if (!head) return [];
  const json = JSON_COLUMNS[table] ?? [];
  return body.map((r) => {
    const o = {};
    head.forEach((col, i) => {
      const raw = r[i] ?? "";
      if (raw === "") o[col] = null;
      else if (json.includes(col)) {
        try {
          o[col] = JSON.parse(unescapeCell(raw));
        } catch {
          o[col] = null;
        }
      } else o[col] = unescapeCell(raw);
    });
    return o;
  });
}

// Order matters (foreign keys). tasks ↔ brief_items point at each other, so tasks.brief_item_id is filled in afterwards.
export const RESTORE_ORDER = [
  "team_members",
  "briefs",
  "tasks",
  "brief_items",
  "decisions",
  "day_summaries",
  "voice_notes",
  "team_activity",
  "auth_events",
];

/**
 * Put the rows back with the server key. Existing rows with the same id are updated (safe to run twice).
 * `tables` maps table name → CSV text. Returns how many rows each table got.
 */
export async function restoreBackup(client, tables, log = () => {}) {
  const counts = {};
  const later = [];
  for (const table of RESTORE_ORDER) {
    const text = tables[table];
    if (text === undefined) continue;
    let rows = csvToRows(table, text);
    // team_members never includes passcode_hash (not exported), so restoring doesn't touch existing passcodes;
    // in a new project those people need a new passcode from Manage access.
    if (table === "tasks") {
      for (const r of rows) if (r.brief_item_id) later.push({ id: r.id, brief_item_id: r.brief_item_id });
      rows = rows.map((r) => ({ ...r, brief_item_id: null }));
    }
    if (table === "brief_items") rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))); // carried_from points back
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const { error } = await client.from(table).upsert(chunk, { onConflict: "id" });
      if (error) throw new Error(`${table}: ${error.message}`);
    }
    counts[table] = rows.length;
    log(`${table}: ${rows.length} row(s)`);
  }
  for (const l of later) {
    const { error } = await client.from("tasks").update({ brief_item_id: l.brief_item_id }).eq("id", l.id);
    if (error) throw new Error(`tasks links: ${error.message}`);
  }
  return counts;
}
