// The phone side of working offline: the outbox (changes waiting to send), sending them when the connection
// is back, the "New version available" check, and noticing a phone that was signed out.
// Browser only. Screens read it through the hooks in lib/offline/hooks.ts.
import { core, type Entry, type EnqueueInput, type Outbox, type Store } from "./core";
import { BUILD_ID } from "../build-id";
import type { Mutation, SyncAnswer } from "../sync-types";

export type OfflineSnapshot = {
  ready: boolean;
  person: string | null;
  entries: Entry[];
  idmap: Record<string, string>;
  /** There is a connection to the server (the phone says it's online and the last check worked). */
  online: boolean;
  /** The sign-in ended (expired): changes stay on the phone and are sent after signing in again. */
  signedOut: boolean;
  /** A new version of the app is ready: "New version available: Refresh". */
  updateReady: boolean;
  /** When this screen last had fresh data from the server (ms). */
  lastFresh: number;
  /** IndexedDB works on this phone. */
  storageOk: boolean;
};

const EMPTY: OfflineSnapshot = {
  ready: false,
  person: null,
  entries: [],
  idmap: {},
  online: true,
  signedOut: false,
  updateReady: false,
  lastFresh: 0,
  storageOk: true,
};
let snap: OfflineSnapshot = EMPTY;
const listeners = new Set<() => void>();
function set(p: Partial<OfflineSnapshot>) {
  snap = { ...snap, ...p };
  listeners.forEach((l) => l());
}
export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const getSnapshot = () => snap;
export const getServerSnapshot = () => EMPTY;

let store: Store | null = null;
let outbox: Outbox | null = null;
let refresher: (() => void) | null = null;
let channel: BroadcastChannel | null = null;
let started = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let kickTimer: ReturnType<typeof setTimeout> | null = null;
let purgeTimer: ReturnType<typeof setTimeout> | null = null;

/** How the screen re-loads its data from the server (router.refresh), set by OfflineRoot. */
export function setRefresher(fn: (() => void) | null) {
  refresher = fn;
}

async function reload(broadcast: boolean) {
  if (!outbox || !store) return;
  const [entries, idmap] = await Promise.all([outbox.list(), store.getMeta<Record<string, string>>("idmap")]);
  set({ entries, idmap: idmap ?? {} });
  if (broadcast) channel?.postMessage("changed");
}

// ─── Start ──────────────────────────────────────────────────────────────

/**
 * Called once a signed-in screen is on the phone. Makes the phone's store belong to this person (another
 * person's saved data and changes are deleted), loads the outbox and starts sending.
 */
export async function startOffline(person: string, renderedAt: number) {
  if (typeof window === "undefined") return;
  set({ lastFresh: Math.max(snap.lastFresh, renderedAt), online: navigator.onLine !== false });
  if (started && snap.person === person) return;
  started = true;
  set({ person });
  try {
    store = core.idbStore();
    outbox = core.createOutbox({ store, onChange: () => void reload(true) });
    await core.adoptPerson(store, person);
    await store.setMeta("auth", null);
    await reload(false);
    set({ ready: true, storageOk: true });
  } catch {
    store = null;
    outbox = null;
    set({ ready: true, storageOk: false });
  }
  try {
    channel = new BroadcastChannel("md-desk-outbox");
    channel.onmessage = () => void reload(false);
  } catch {
    channel = null;
  }
  window.addEventListener("online", () => {
    set({ online: true });
    void probe().then(() => kick("online"));
  });
  window.addEventListener("offline", () => set({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") kick("foreground");
  });
  window.addEventListener("pageshow", () => kick("pageshow"));
  window.addEventListener("focus", () => kick("focus"));
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (ev) => onWorkerMessage(ev.data));
  }
  void ensureSW().then(() => warm(false));
  void requestPersist();
  // Changes confirmed earlier are no longer needed: the screen shows the server's version.
  void outbox?.purgeDone(5000);
  kick("start");
}

function onWorkerMessage(d: { type?: string; reason?: string } | null) {
  if (!d?.type) return;
  if (d.type === "md:outbox") void reload(false);
  if (d.type === "md:wiped") {
    if (d.reason === "revoked") void leave("revoked");
    else void reload(false);
  }
  if (d.type === "md:signed-out") set({ signedOut: true });
  if (d.type === "md:sw-activated" && refreshRequested) window.location.reload();
}

/** Ask the phone to keep the saved data (otherwise Safari may clear it after about 7 days unused). */
async function requestPersist() {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) await navigator.storage.persist?.();
  } catch {
    /* not supported */
  }
}

// ─── Sending ────────────────────────────────────────────────────────────

/** Send what's waiting, soon (several reasons in a row become one send). */
export function kick(_reason?: string) {
  if (kickTimer) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    void runSync();
  }, 30);
}

/** Changes whose answer is worth showing even when they were sent in the background. */
const TELL_LATER = new Set(["sendBrief", "pingMd", "mdMoveItem", "eaMoveItem", "gotIt", "respond", "scheduleBrief"]);

type Waiter = (r: { entry: Entry; body: Record<string, unknown> } | null) => void;
const waiters = new Map<string, Waiter>();
let running = false;
let again = false;

async function runSync() {
  if (!outbox || !snap.person || snap.signedOut) return;
  if (navigator.onLine === false) {
    releaseWaiters();
    return;
  }
  if (running) {
    again = true;
    return;
  }
  running = true;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  try {
    const r = await outbox.sync({
      person: snap.person,
      onAnswer: (entry, body) => {
        const w = waiters.get(entry.id);
        if (w) {
          waiters.delete(entry.id);
          w({ entry, body });
        } else if (entry.state === "done" && typeof body.message === "string" && body.message && (TELL_LATER.has(entry.op) || body.merged)) {
          // Sent in the background (it was made offline): say what happened, e.g. "…It went out late, after 9:30 am".
          window.dispatchEvent(new CustomEvent("md:toast", { detail: { text: `${entry.label}: ${body.message}`, long: true } }));
        }
      },
    });
    if (r.sent > 0) afterSent();
    if (r.stop === "auth") {
      releaseWaiters();
      if (r.wipe) await leave("revoked");
      else {
        await store?.setMeta("auth", "signed_out");
        set({ signedOut: true });
      }
    } else if (r.stop === "network" || r.stop === "later") {
      if (r.stop === "network") set({ online: false });
      releaseWaiters();
      const wait = Math.max(500, (r.nextAt ?? Date.now() + 5000) - Date.now());
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void probe().then(() => kick("retry"));
      }, wait);
    } else {
      set({ online: true });
    }
  } catch {
    releaseWaiters();
  } finally {
    running = false;
    if (again) {
      again = false;
      kick("again");
    }
  }
}

/** Anyone waiting for an answer that won't come now (no connection): "saved on this phone". */
function releaseWaiters() {
  for (const [id, w] of waiters) {
    waiters.delete(id);
    w(null);
  }
}

function afterSent() {
  set({ lastFresh: Date.now(), online: true });
  refresher?.();
  saveScreenSoon(0);
  warm(false);
  if (purgeTimer) clearTimeout(purgeTimer);
  // Keep the ✓ on screen for a few seconds, then forget confirmed changes.
  purgeTimer = setTimeout(() => void outbox?.purgeDone(5000), 6000);
}

// ─── Making a change ────────────────────────────────────────────────────

export type SubmitResult =
  | { kind: "done"; message?: string; undo?: { token: string; label: string }; id?: string; merged?: boolean }
  | { kind: "failed"; error: string }
  /** Saved on the phone; it will be sent when the connection is back. */
  | { kind: "queued"; entry: Entry | null }
  /** Sent, but it needs the person: a conflict, "still send it?", or deleted meanwhile (shown in the outbox banner). */
  | { kind: "attention"; entry: Entry };

const OFFLINE_TEXT = "Saved on this phone. It will be sent when you're back online.";
export const queuedText = (op: string) =>
  op === "sendBrief" || op === "pingMd" || op === "saveSummary" ? "Will send when you're back online." : OFFLINE_TEXT;

/**
 * Every change goes through here: saved in the outbox first (so it survives closing the app), shown at once,
 * then sent. Online, it waits up to `waitMs` for the server's answer; offline it returns "queued" straight away.
 */
export async function submitChange(input: Omit<EnqueueInput, "person">, waitMs = 12_000): Promise<SubmitResult> {
  const person = snap.person;
  if (!person) return { kind: "failed", error: "Please reload the page and try again." };
  if (!outbox) return direct(input, person);
  let entry: Entry;
  try {
    entry = await outbox.enqueue({ ...input, person, offline: navigator.onLine === false });
  } catch (e) {
    if (core.isQuota(e)) {
      if (navigator.onLine !== false) return direct(input, person);
      return {
        kind: "failed",
        error: "Your phone is out of storage space, so this change couldn't be kept for later. Free up some space, or try again when you're online.",
      };
    }
    return direct(input, person);
  }
  registerBackgroundSync();
  if (input.silent) {
    kick("silent");
    return { kind: "queued", entry };
  }
  if (navigator.onLine === false || snap.signedOut) return { kind: "queued", entry };
  const answer = await new Promise<{ entry: Entry; body: Record<string, unknown> } | null>((resolve) => {
    const t = setTimeout(() => {
      waiters.delete(entry.id);
      resolve(null);
    }, waitMs);
    waiters.set(entry.id, (r) => {
      clearTimeout(t);
      resolve(r);
    });
    kick("submit");
  });
  if (!answer) return { kind: "queued", entry };
  const { entry: done, body } = answer;
  if (done.state === "done") {
    return { kind: "done", message: (body.message as string) || undefined, undo: body.undo as { token: string; label: string } | undefined, id: (body.id as string) || undefined, merged: !!body.merged };
  }
  if (done.state === "failed") {
    // The person is still looking at the form: it shows the reason (with their text kept), so the outbox doesn't.
    await outbox.discard(done.id);
    return { kind: "failed", error: done.result?.error ?? "Not saved." };
  }
  return { kind: "attention", entry: done };
}

/** No outbox on this phone (private browsing, storage blocked): send straight away, online only. */
async function direct(input: Omit<EnqueueInput, "person">, person: string): Promise<SubmitResult> {
  const m: Mutation = { id: core.uuid(), op: input.op, fields: input.fields, base: input.base ?? null, made_at: new Date().toISOString(), person };
  try {
    const res = await fetch("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(m), cache: "no-store" });
    const b = (await res.json().catch(() => ({}))) as SyncAnswer & { error?: string; signedOut?: boolean };
    if (res.status === 401) return { kind: "failed", error: "Please sign in again." };
    if (res.status !== 200) return { kind: "failed", error: b.error ?? "This didn't save. Please try again." };
    if (b.outcome === "ok") {
      refresher?.();
      return { kind: "done", message: b.message, undo: b.undo, id: b.id };
    }
    if (b.outcome === "failed") return { kind: "failed", error: b.error };
    if (b.outcome === "confirm" || b.outcome === "conflict" || b.outcome === "gone") {
      refresher?.();
      return { kind: "failed", error: b.outcome === "conflict" ? b.conflict.message : b.message };
    }
    return { kind: "failed", error: "This didn't save. Please try again." };
  } catch {
    return {
      kind: "failed",
      error: "You're offline, and this phone can't keep changes for later (private browsing or storage turned off). Please try again when you have signal.",
    };
  }
}

function registerBackgroundSync() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.ready
    .then((reg) => (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync?.register("md-outbox"))
    .catch(() => {});
}

// ─── Actions from the outbox list and banners ───────────────────────────

async function act(fn: (o: Outbox) => Promise<unknown>) {
  if (!outbox) return;
  await fn(outbox);
  await reload(true);
  kick("act");
}
export const retryEntry = (id: string) => act((o) => o.retry(id));
export const discardEntry = (id: string) => act((o) => o.discard(id));
export const confirmEntry = (id: string, yes: boolean) => act((o) => o.confirm(id, yes));
export const resolveEntry = (id: string, useMine: boolean) => act((o) => o.resolve(id, useMine));
export const recreateEntry = (id: string, yes: boolean) => act((o) => o.recreate(id, yes));
export const unsentCount = () => snap.entries.filter((e) => !e.silent && e.state !== "done").length;

// ─── Connection, sign-in and version checks ─────────────────────────────

let lastProbeOk = 0;
/**
 * A tiny check with the server. Returns true if it answered and this phone is still signed in.
 * Also notices a new version, and a phone that was signed out (by the lead EA: wipe; expired: ask to sign in).
 */
export async function probe(force = false): Promise<boolean> {
  if (navigator.onLine === false) {
    set({ online: false });
    return false;
  }
  if (!force && Date.now() - lastProbeOk < 10_000) return true;
  try {
    const res = await fetch("/api/state", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    const st = (await res.json()) as { build?: string; signedIn: boolean; revoked?: boolean; person?: string };
    set({ online: true });
    if (st.build && st.build !== BUILD_ID) void ensureSW(st.build, true);
    if (!st.signedIn) {
      if (st.revoked) await leave("revoked");
      else {
        await store?.setMeta("auth", "signed_out");
        set({ signedOut: true });
      }
      return false;
    }
    lastProbeOk = Date.now();
    if (snap.signedOut) {
      set({ signedOut: false });
      kick("signed-in");
    }
    return true;
  } catch {
    set({ online: false });
    return false;
  }
}

/**
 * Re-load the screen's data, only if the server can be reached (otherwise the saved screen stays as it is;
 * a failed re-load would make the app reload the whole page). Also saves the fresh screen for offline use.
 */
export async function safeRefresh(refresh: () => void): Promise<boolean> {
  if (!(await probe())) return false;
  refresh();
  set({ lastFresh: Date.now() });
  saveScreenSoon(0);
  return true;
}

/** Set once the page is on its way to the sign-in screen, so it goes there only once. */
let leaving = false;

/**
 * This phone was signed out from Manage access: delete everything it saved (and its unsent changes).
 * Several checks can notice at the same moment (the sync, the server check, the service worker): only the first
 * one moves to the sign-in screen, because each later move would cancel the one already under way.
 */
async function leave(reason: "revoked" | "signout") {
  try {
    await store?.wipe();
  } catch {
    /* ignore */
  }
  postToWorker({ type: "WIPE" });
  set({ entries: [], idmap: {} });
  if (reason === "revoked" && !leaving && !window.location.pathname.startsWith("/login")) {
    leaving = true;
    window.location.href = "/login?revoked=1";
  }
}

/** Sign out: the caller has already asked about unsent changes. Deletes everything saved on this phone. */
export async function wipeForSignOut() {
  try {
    await (store ?? core.idbStore()).wipe();
  } catch {
    /* ignore */
  }
  postToWorker({ type: "WIPE" });
  set({ entries: [], idmap: {} });
}

// ─── Service worker: install, updates, saving screens ────────────────────

const versionOf = (url?: string | null) => {
  if (!url) return null;
  try {
    return new URL(url).searchParams.get("v");
  } catch {
    return null;
  }
};
let refreshRequested = false;

/**
 * Install the service worker for this build, or (when the server has a newer build) the new one, which waits
 * until the person taps Refresh. Never goes back to an older version.
 */
export async function ensureSW(build: string = BUILD_ID, newer = false): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    if (newer) set({ updateReady: true });
    return null;
  }
  try {
    let reg = (await navigator.serviceWorker.getRegistration("/")) ?? null;
    const versions = [reg?.active, reg?.waiting, reg?.installing].map((w) => versionOf(w?.scriptURL));
    if (!reg || (!reg.active && !reg.waiting && !reg.installing)) {
      reg = await navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(build)}`, { updateViaCache: "none" });
    } else if (newer && !versions.includes(build)) {
      reg = await navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(build)}`, { updateViaCache: "none" });
    } else if (!versions[0]) {
      // Installed before offline support (no version): move to this build's worker.
      reg = await navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(build)}`, { updateViaCache: "none" });
    }
    watchForUpdate(reg, newer);
    return reg;
  } catch {
    if (newer) set({ updateReady: true });
    return null;
  }
}

function watchForUpdate(reg: ServiceWorkerRegistration, newer: boolean) {
  const check = () => {
    if (reg.waiting && navigator.serviceWorker.controller) set({ updateReady: true });
  };
  check();
  reg.addEventListener("updatefound", () => {
    const w = reg.installing;
    w?.addEventListener("statechange", () => {
      check();
      // No worker was in charge yet (first install): it takes over by itself.
      if (w.state === "activated" && newer) set({ updateReady: true });
    });
  });
  if (newer && !reg.installing && !reg.waiting) set({ updateReady: true });
}

/** "Refresh": switch to the new version (its worker takes over) and reload. */
export async function applyUpdate() {
  refreshRequested = true;
  const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/") : null;
  if (reg?.waiting) {
    reg.waiting.postMessage({ type: "SKIP_WAITING" });
    navigator.serviceWorker.addEventListener("controllerchange", () => window.location.reload());
    setTimeout(() => window.location.reload(), 3000);
  } else window.location.reload();
}

function postToWorker(msg: Record<string, unknown>) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage(msg)).catch(() => {});
}

/** Save every screen this person may need offline (the worker decides how often). */
export function warm(force: boolean) {
  if (navigator.onLine === false) return;
  postToWorker({ type: "WARM", force });
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** Save the screen on show now (after a live update, or after moving to another screen in the app). */
export function saveScreenSoon(delayMs: number, maxAgeMs = 0) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (navigator.onLine === false) return;
    postToWorker({ type: "SAVE_PAGE", url: window.location.pathname + window.location.search, maxAgeMs });
  }, Math.max(delayMs, 800));
}

/** For tests and the More tab: send now. */
export function syncNow() {
  kick("manual");
}
