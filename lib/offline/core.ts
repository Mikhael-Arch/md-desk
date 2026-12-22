// Typed access to the shared offline core (public/offline-core.js), which also runs inside the service worker.
import "../../public/offline-core.js";
import type { ConflictInfo, Mutation, SyncOp } from "../sync-types";

export type EntryState = "waiting" | "sending" | "done" | "failed" | "confirm" | "conflict" | "gone";

/** How a queued change shows on screen until the server confirms it. */
export type Effect = {
  /** A class added to the item (e.g. "is-done", "is-removing"). */
  cls?: string;
  /** A short line under the item: "Moving to 3:00 pm", "Reminder". */
  note?: string;
  /** New text for the item's fields while an edit waits ({ title, detail }). */
  fields?: Record<string, string>;
  /** For the MD's answer buttons. */
  answer?: { response: "approve" | "discuss" | "delegate"; delegateTo?: string | null; note?: string | null } | null;
};

export type Entry = {
  id: string;
  seq: number;
  person: string;
  op: SyncOp;
  fields: Record<string, string>;
  base: Mutation["base"];
  made_at: string;
  offline: boolean;
  label: string;
  target: string | null;
  realTarget?: string;
  effect: Effect | null;
  list: string | null;
  preview: { title: string; meta?: string } | null;
  silent: boolean;
  tempId: string | null;
  state: EntryState;
  attempts: number;
  next_at: number;
  done_at?: number;
  last_error?: string;
  confirm_late?: boolean;
  result: {
    message?: string | null;
    id?: string | null;
    merged?: boolean;
    error?: string;
    minutesLate?: number;
    conflict?: ConflictInfo;
    recreate?: { op: SyncOp; fields: Record<string, string>; label: string } | null;
  } | null;
};

export type EnqueueInput = {
  op: SyncOp;
  fields: Record<string, string>;
  person: string;
  base?: Mutation["base"];
  label?: string;
  target?: string | null;
  effect?: Effect | null;
  list?: string | null;
  preview?: { title: string; meta?: string } | null;
  makesItem?: boolean;
  silent?: boolean;
  offline?: boolean;
};

export type SyncStop = { stop: "done" | "network" | "later" | "auth"; wipe?: boolean; sent: number; nextAt?: number };

export type Store = {
  getMeta<T = unknown>(key: string): Promise<T | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
  listOutbox(): Promise<Entry[]>;
  putEntry(e: Entry): Promise<void>;
  deleteEntry(id: string): Promise<void>;
  getPage(url: string): Promise<{ url: string; html: string; fetchedAt: number; person: string; tier: string } | undefined>;
  listPages(): Promise<{ url: string; fetchedAt: number; tier: string; size: number }[]>;
  wipe(): Promise<void>;
  failWrites?: Error | null;
};

export type Outbox = {
  enqueue(input: EnqueueInput): Promise<Entry>;
  sync(ctx: { person: string; onAnswer?: (e: Entry, body: Record<string, unknown>) => void }): Promise<SyncStop>;
  retry(id: string): Promise<Entry | null>;
  discard(id: string): Promise<void>;
  confirm(id: string, yes: boolean): Promise<void>;
  resolve(id: string, useMine: boolean): Promise<Entry | null>;
  recreate(id: string, yes: boolean): Promise<Entry | null>;
  purgeDone(olderThanMs: number): Promise<number>;
  list(): Promise<Entry[]>;
};

type Core = {
  DB_NAME: string;
  STATES: Record<string, EntryState>;
  BACKOFF: number[];
  TEMP: string;
  uuid(): string;
  isTemp(v: unknown): v is string;
  isQuota(e: unknown): boolean;
  idbStore(): Store;
  memoryStore(): Store;
  adoptPerson(store: Store, person: string): Promise<boolean>;
  prunePages(store: Store, opts?: { max?: number; now?: number }): Promise<number>;
  replaceTemp(fields: Record<string, string>, idmap: Record<string, string>): { fields: Record<string, string>; missing: string[] };
  createOutbox(o: {
    store: Store;
    fetch?: (url: string, init: RequestInit) => Promise<{ status: number; json(): Promise<unknown> }>;
    now?: () => number;
    newId?: () => string;
    onChange?: () => void;
    lockName?: string;
    endpoint?: string;
  }): Outbox;
  waitingCount(list: Entry[]): number;
  attentionCount(list: Entry[]): number;
};

export const core = (globalThis as unknown as { MDOfflineCore: Core }).MDOfflineCore;
