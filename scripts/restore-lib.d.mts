// Types for restore-lib.mjs (plain JavaScript so it runs with node directly).
export declare function parseCsv(text: string): string[][];
export declare function unescapeCell(v: string): string;
export declare function csvToRows(table: string, text: string): Record<string, unknown>[];
export declare const RESTORE_ORDER: string[];
export declare function restoreBackup(
  client: { from(table: string): unknown },
  tables: Record<string, string>,
  log?: (m: string) => void
): Promise<Record<string, number>>;
