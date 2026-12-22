// CSV for backups. Safe to import anywhere (no server code).

/** Values that a spreadsheet would run as a formula get a leading apostrophe (shown as text, not run). */
export const FORMULA_START = /^[\s']*[=+\-@]|^[\t\r]/;

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  const safe = FORMULA_START.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: Record<string, unknown>[], cols = rows.length ? Object.keys(rows[0]) : []): string {
  return "\uFEFF" + [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
}
