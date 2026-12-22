/*
 * MD Desk offline core. Plain JavaScript with no build step, so the same file runs in the app's pages (bundled)
 * and in the service worker (importScripts). It exposes self.MDOfflineCore.
 *
 * What it keeps on the phone, in IndexedDB (database "md-desk-offline"), for ONE person at a time:
 * - meta:   who it belongs to ("ea", "boss" or "co_ea:<id>"), the temporary-id map, timestamps;
 * - outbox: changes waiting to be sent, in the order they were made;
 * - pages:  the person's screens as last fetched from the server (for opening the app offline).
 * Never stored: passcodes, the sign-in token (an httpOnly cookie scripts can't read), other people's data.
 */
(function (g) {
  "use strict";
  var DB_NAME = "md-desk-offline";
  var DB_VERSION = 1;

  var S = {
    WAITING: "waiting", // queued, will be sent
    SENDING: "sending",
    DONE: "done", // the server confirmed it (✓)
    FAILED: "failed", // refused for good (⚠️ Not saved: Retry / Discard)
    CONFIRM: "confirm", // needs a yes/no first ("This reminder is 25 minutes late. Still send it?")
    CONFLICT: "conflict", // someone else changed the same thing ("Keep 2:45 pm / Use your 3:00 pm")
    GONE: "gone", // the item was deleted meanwhile (offer to re-create it)
  };
  /** Waits between tries after a failed send: 2 s, 5 s, 15 s, 30 s, 1 min, then every 2 min. */
  var BACKOFF = [2000, 5000, 15000, 30000, 60000, 120000];
  var TEMP = "tmp-";
  /** Keep at most this many saved screens (old past days are dropped first). */
  var MAX_PAGES = 90;
  /** Saved screens older than this are dropped (past days roll off). */
  var MAX_PAGE_AGE_MS = 31 * 24 * 3600 * 1000;

  function uuid() {
    if (g.crypto && g.crypto.randomUUID) return g.crypto.randomUUID();
    var b = new Uint8Array(16);
    g.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 0x100).toString(16).slice(1); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  function isTemp(v) { return typeof v === "string" && v.indexOf(TEMP) === 0; }
  function isQuota(e) {
    return !!e && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED" || /quota|storage.*full/i.test(String(e.message || "")));
  }

  // ─── IndexedDB ─────────────────────────────────────────────────────────

  function req(r) {
    return new Promise(function (resolve, reject) {
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  var dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    if (!g.indexedDB) return Promise.reject(new Error("No offline storage on this browser"));
    dbPromise = new Promise(function (resolve, reject) {
      var r = g.indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
        if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" });
        if (!db.objectStoreNames.contains("pages")) db.createObjectStore("pages", { keyPath: "url" });
      };
      r.onsuccess = function () {
        var db = r.result;
        // Another tab opening a newer version of the store: let it, and reopen next time.
        db.onversionchange = function () { db.close(); dbPromise = null; };
        resolve(db);
      };
      r.onerror = function () { dbPromise = null; reject(r.error); };
      r.onblocked = function () { /* an older tab is open; it closes itself (onversionchange) */ };
    });
    return dbPromise;
  }
  function tx(storeName, mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(storeName, mode);
        var out;
        Promise.resolve(fn(t.objectStore(storeName))).then(function (v) { out = v; }, reject);
        t.oncomplete = function () { resolve(out); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error("Storage write was cancelled")); };
      });
    });
  }

  /** The phone's offline store (IndexedDB). */
  function idbStore() {
    return {
      getMeta: function (key) { return tx("meta", "readonly", function (s) { return req(s.get(key)); }).then(function (r) { return r ? r.value : undefined; }); },
      setMeta: function (key, value) { return tx("meta", "readwrite", function (s) { return req(s.put({ key: key, value: value })); }); },
      listOutbox: function () {
        return tx("outbox", "readonly", function (s) { return req(s.getAll()); }).then(function (all) {
          return (all || []).sort(function (a, b) { return a.seq - b.seq; });
        });
      },
      putEntry: function (e) { return tx("outbox", "readwrite", function (s) { return req(s.put(e)); }); },
      deleteEntry: function (id) { return tx("outbox", "readwrite", function (s) { return req(s.delete(id)); }); },
      getPage: function (url) { return tx("pages", "readonly", function (s) { return req(s.get(url)); }); },
      putPage: function (p) { return tx("pages", "readwrite", function (s) { return req(s.put(p)); }); },
      deletePage: function (url) { return tx("pages", "readwrite", function (s) { return req(s.delete(url)); }); },
      /** url, fetchedAt, tier and size of every saved screen (not the pages themselves). */
      listPages: function () {
        return tx("pages", "readonly", function (s) {
          return new Promise(function (resolve, reject) {
            var out = [];
            var c = s.openCursor();
            c.onsuccess = function () {
              var cur = c.result;
              if (!cur) return resolve(out);
              var v = cur.value;
              out.push({ url: v.url, fetchedAt: v.fetchedAt, tier: v.tier, size: (v.html || "").length, assets: v.assets || [] });
              cur.continue();
            };
            c.onerror = function () { reject(c.error); };
          });
        });
      },
      /** Delete everything saved on this phone (sign-out, signed out by the lead EA, another person signing in). */
      wipe: function () {
        return openDb().then(function (db) {
          return new Promise(function (resolve, reject) {
            var t = db.transaction(["meta", "outbox", "pages"], "readwrite");
            t.objectStore("meta").clear();
            t.objectStore("outbox").clear();
            t.objectStore("pages").clear();
            t.oncomplete = function () { resolve(); };
            t.onerror = function () { reject(t.error); };
          });
        });
      },
    };
  }

  /** The same store in memory (for tests, and as a stand-in where IndexedDB isn't available). */
  function memoryStore() {
    var meta = new Map(), outbox = new Map(), pages = new Map();
    var clone = function (v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); };
    return {
      failWrites: null, // tests: set to an Error to simulate "storage full"
      getMeta: async function (k) { return clone(meta.get(k)); },
      setMeta: async function (k, v) { meta.set(k, clone(v)); },
      listOutbox: async function () { return Array.from(outbox.values()).map(clone).sort(function (a, b) { return a.seq - b.seq; }); },
      putEntry: async function (e) { if (this.failWrites) throw this.failWrites; outbox.set(e.id, clone(e)); },
      deleteEntry: async function (id) { outbox.delete(id); },
      getPage: async function (u) { return clone(pages.get(u)); },
      putPage: async function (p) { if (this.failWrites) throw this.failWrites; pages.set(p.url, clone(p)); },
      deletePage: async function (u) { pages.delete(u); },
      listPages: async function () {
        return Array.from(pages.values()).map(function (v) { return { url: v.url, fetchedAt: v.fetchedAt, tier: v.tier, size: (v.html || "").length, assets: v.assets || [] }; });
      },
      wipe: async function () { meta.clear(); outbox.clear(); pages.clear(); },
    };
  }

  // ─── Whose data this is ────────────────────────────────────────────────

  /**
   * Make the store belong to this person. If it held someone else's data (another person signed in on this
   * phone), all of it is deleted first: their saved screens AND their unsent changes. Returns true if it wiped.
   */
  async function adoptPerson(store, person) {
    if (!person) return false;
    var current = await store.getMeta("person");
    if (current === person) return false;
    var wiped = false;
    if (current) {
      await store.wipe();
      wiped = true;
    }
    await store.setMeta("person", person);
    return wiped;
  }

  // ─── Saved screens ─────────────────────────────────────────────────────

  /** Drop screens that are too old, then the oldest archive screens, until there are at most `max`. */
  async function prunePages(store, opts) {
    var max = (opts && opts.max) || MAX_PAGES;
    var now = (opts && opts.now) || Date.now();
    var list = await store.listPages();
    var removed = 0;
    for (var i = 0; i < list.length; i++) {
      if (now - list[i].fetchedAt > MAX_PAGE_AGE_MS) {
        await store.deletePage(list[i].url);
        removed++;
      }
    }
    list = (await store.listPages()).sort(function (a, b) {
      // archive before core, then oldest first
      if (a.tier !== b.tier) return a.tier === "archive" ? -1 : 1;
      return a.fetchedAt - b.fetchedAt;
    });
    var extra = list.length - max;
    for (var j = 0; j < extra; j++) {
      await store.deletePage(list[j].url);
      removed++;
    }
    return removed;
  }

  /** Save a screen; if the phone's storage is full, drop old screens and try once more (then give up quietly). */
  async function savePage(store, page) {
    try {
      await store.putPage(page);
      return true;
    } catch (e) {
      if (!isQuota(e)) throw e;
      await prunePages(store, { max: 20 });
      try {
        await store.putPage(page);
        return true;
      } catch (e2) {
        if (isQuota(e2)) return false;
        throw e2;
      }
    }
  }

  // ─── Outbox ────────────────────────────────────────────────────────────

  /** Replace temporary ids ("tmp-…") by real ones. Returns the fields and any temporary ids not yet known. */
  function replaceTemp(fields, idmap) {
    var out = {};
    var missing = [];
    Object.keys(fields || {}).forEach(function (k) {
      var v = fields[k];
      if (isTemp(v)) {
        if (idmap && idmap[v]) v = idmap[v];
        else missing.push(v);
      }
      out[k] = v;
    });
    return { fields: out, missing: missing };
  }

  function withLock(name, fn) {
    var locks = g.navigator && g.navigator.locks;
    if (locks && typeof locks.request === "function") return locks.request(name, fn);
    return fn();
  }

  /**
   * The outbox. Every change goes in here first (saved on the phone), then is sent to /api/sync, one at a time
   * and in the order it was made. options: { store, fetch, now, newId, onChange, lockName }.
   */
  function createOutbox(options) {
    var store = options.store;
    var doFetch = options.fetch || function (u, o) { return g.fetch(u, o); };
    var now = options.now || function () { return Date.now(); };
    var newId = options.newId || uuid;
    var onChange = options.onChange || function () {};
    var lockName = options.lockName || "md-desk-outbox";
    var endpoint = options.endpoint || "/api/sync";

    async function changed() {
      try { onChange(); } catch (e) { /* ignore */ }
    }

    /**
     * Queue a change. input: { op, fields, person, base?, label, target?, effect?, list?, preview?, makesItem?, silent?, offline? }.
     * makesItem: true for an add: it gets a temporary id that later changes can refer to.
     */
    async function enqueue(input) {
      var list = await store.listOutbox();
      var seq = list.reduce(function (m, e) { return Math.max(m, e.seq); }, 0) + 1;
      var id = input.id || newId();
      var entry = {
        id: id,
        seq: seq,
        person: input.person,
        op: input.op,
        fields: input.fields || {},
        base: input.base || null,
        made_at: new Date(now()).toISOString(),
        offline: !!input.offline,
        label: input.label || input.op,
        target: input.target || null,
        effect: input.effect || null,
        list: input.list || null,
        preview: input.preview || null,
        silent: !!input.silent,
        tempId: input.makesItem ? TEMP + id : null,
        state: S.WAITING,
        attempts: 0,
        next_at: 0,
        result: null,
      };
      await store.putEntry(entry); // throws QuotaExceededError if the phone is full (the caller says so)
      await changed();
      return entry;
    }

    async function post(entry, fields) {
      var body = {
        id: entry.id,
        op: entry.op,
        fields: fields,
        base: entry.base,
        made_at: entry.made_at,
        offline: entry.offline,
        person: entry.person,
        confirm_late: !!entry.confirm_late,
      };
      var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 20000) : null;
      try {
        var res = await doFetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          credentials: "same-origin",
          cache: "no-store",
          signal: ctl ? ctl.signal : undefined,
        });
        var json = null;
        try { json = await res.json(); } catch (e) { json = null; }
        return { status: res.status, body: json };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function backoff(entry) {
      var wait = BACKOFF[Math.min(entry.attempts, BACKOFF.length - 1)];
      entry.attempts++;
      entry.next_at = now() + wait;
      entry.state = S.WAITING;
      entry.offline = true; // it couldn't be sent when it was made: the server is told (e.g. "changed offline at 10:05 am")
      entry.last_error = "No connection";
    }

    /**
     * Send what's waiting, in order. Stops at the first sign of no connection (the rest wait their turn) or of a
     * signed-out phone. Returns { stop: "done" | "network" | "later" | "auth", wipe?, sent }.
     */
    function sync(ctx) {
      return withLock(lockName, function () { return syncLocked(ctx || {}); });
    }

    async function syncLocked(ctx) {
      var person = ctx.person;
      var sent = 0;
      var list = await store.listOutbox();
      var idmap = (await store.getMeta("idmap")) || {};
      var failedAdds = {};
      list.forEach(function (e) {
        if (e.tempId && e.state !== S.DONE && e.state !== S.WAITING && e.state !== S.SENDING) failedAdds[e.tempId] = true;
      });
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (e.state === S.SENDING) e.state = S.WAITING; // the app was closed in the middle of a send: send again (applied once)
        if (e.state !== S.WAITING) continue;
        if (person && e.person !== person) continue; // someone else's (shouldn't happen: the store is wiped when the person changes)
        if (e.next_at && e.next_at > now()) return { stop: "later", sent: sent, nextAt: e.next_at };
        var r = replaceTemp(e.fields, idmap);
        if (r.missing.length) {
          // It changes something created offline that isn't saved yet. Wait for it (or fail if that add failed).
          if (r.missing.some(function (t) { return failedAdds[t]; })) {
            e.state = S.FAILED;
            e.result = { error: "Not saved: the item it changes wasn't saved." };
            await store.putEntry(e);
            await changed();
          }
          continue;
        }
        e.state = S.SENDING;
        await store.putEntry(e);
        await changed();
        var res;
        try {
          res = await post(e, r.fields);
        } catch (err) {
          backoff(e);
          await store.putEntry(e);
          await changed();
          return { stop: "network", sent: sent, nextAt: e.next_at };
        }
        var b = res.body || {};
        if (res.status === 401) {
          e.state = S.WAITING;
          await store.putEntry(e);
          await changed();
          return { stop: "auth", wipe: !!b.wipe, sent: sent };
        }
        if (res.status === 409 && b.retry) {
          e.state = S.WAITING;
          e.next_at = now() + 2000;
          await store.putEntry(e);
          await changed();
          return { stop: "later", sent: sent, nextAt: e.next_at };
        }
        if (res.status >= 500 || res.status === 0 || res.status === 429) {
          backoff(e);
          e.last_error = b.error || "The server had a problem";
          await store.putEntry(e);
          await changed();
          return { stop: "network", sent: sent, nextAt: e.next_at };
        }
        if (res.status !== 200) {
          e.state = S.FAILED;
          e.result = { error: b.error || "The server couldn't accept this change." };
        } else {
          sent++;
          applyAnswer(e, b, idmap);
          if (e.tempId && b.outcome === "ok" && b.id) {
            idmap[e.tempId] = b.id;
            await store.setMeta("idmap", idmap);
          }
          if (e.tempId && e.state !== S.DONE) failedAdds[e.tempId] = true;
        }
        e.done_at = now();
        await store.putEntry(e);
        await changed();
        if (ctx.onAnswer) {
          try { ctx.onAnswer(e, b); } catch (x) { /* ignore */ }
        }
      }
      return { stop: "done", sent: sent };
    }

    function applyAnswer(e, b, idmap) {
      e.confirm_late = false;
      if (b.outcome === "ok") {
        e.state = S.DONE;
        e.result = { message: b.message || null, id: b.id || null, merged: !!b.merged };
        // An Undo token is handed to the waiting screen only (ctx.onAnswer), never kept on the phone.
        if (b.id && e.target && isTemp(e.target)) e.realTarget = b.id;
      } else if (b.outcome === "confirm") {
        e.state = S.CONFIRM;
        e.result = { message: b.message, minutesLate: b.minutesLate };
      } else if (b.outcome === "conflict") {
        e.state = S.CONFLICT;
        e.result = { conflict: b.conflict };
      } else if (b.outcome === "gone") {
        e.state = S.GONE;
        e.result = { message: b.message, recreate: b.recreate || null };
      } else {
        e.state = S.FAILED;
        e.result = { error: b.error || "Not saved." };
      }
      if (e.target && isTemp(e.target) && idmap[e.target]) e.realTarget = idmap[e.target];
    }

    async function find(id) {
      var list = await store.listOutbox();
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }

    /** ⚠️ Retry: send it again as a new change (the failed one was never applied). */
    async function retry(id) {
      var e = await find(id);
      if (!e || e.state !== S.FAILED) return null;
      await store.deleteEntry(id);
      e.id = newId();
      e.state = S.WAITING;
      e.attempts = 0;
      e.next_at = 0;
      e.result = null;
      await store.putEntry(e);
      await changed();
      return e;
    }

    /** ⚠️ Discard: drop it (and any later change to an item that only existed because of it). */
    async function discard(id) {
      var e = await find(id);
      if (!e) return;
      await store.deleteEntry(id);
      if (e.tempId) {
        var list = await store.listOutbox();
        for (var i = 0; i < list.length; i++) {
          var x = list[i];
          if (x.state === S.DONE) continue;
          var refers = Object.keys(x.fields || {}).some(function (k) { return x.fields[k] === e.tempId; });
          if (refers) await store.deleteEntry(x.id);
        }
      }
      await changed();
    }

    /** "Still send it?" Yes: send it with the person's answer. No: drop it. */
    async function confirm(id, yes) {
      var e = await find(id);
      if (!e || e.state !== S.CONFIRM) return;
      if (!yes) return discard(id);
      e.state = S.WAITING;
      e.confirm_late = true;
      e.next_at = 0;
      await store.putEntry(e);
      await changed();
    }

    /** A conflict: keep the other person's value (nothing to send), or queue "use mine". */
    async function resolve(id, useMine) {
      var e = await find(id);
      if (!e || e.state !== S.CONFLICT) return null;
      await store.deleteEntry(id);
      var created = null;
      var c = e.result && e.result.conflict;
      if (useMine && c && c.retry) {
        created = await enqueue({
          op: c.retry.op,
          fields: c.retry.fields,
          base: c.retry.base || null,
          person: e.person,
          label: e.label,
          target: e.realTarget || e.target,
          effect: e.effect,
        });
      } else await changed();
      return created;
    }

    /** Deleted on the server meanwhile: re-create it, or just drop the change. */
    async function recreate(id, yes) {
      var e = await find(id);
      if (!e || e.state !== S.GONE) return null;
      await store.deleteEntry(id);
      var r = e.result && e.result.recreate;
      if (yes && r) {
        return enqueue({ op: r.op, fields: r.fields, person: e.person, label: r.label, makesItem: true, list: null });
      }
      await changed();
      return null;
    }

    /** Forget confirmed changes once the screen shows the server's version (keeps the store small). */
    async function purgeDone(olderThanMs) {
      var list = await store.listOutbox();
      var t = now();
      var n = 0;
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (e.state === S.DONE && t - (e.done_at || 0) >= (olderThanMs || 0)) {
          await store.deleteEntry(e.id);
          n++;
        }
      }
      if (n) await changed();
      return n;
    }

    return {
      enqueue: enqueue,
      sync: sync,
      retry: retry,
      discard: discard,
      confirm: confirm,
      resolve: resolve,
      recreate: recreate,
      purgeDone: purgeDone,
      list: function () { return store.listOutbox(); },
      store: store,
    };
  }

  /** Changes still to be sent (not counting quiet ones like "seen"). */
  function waitingCount(list) {
    return list.filter(function (e) { return !e.silent && (e.state === S.WAITING || e.state === S.SENDING); }).length;
  }
  /** Changes that need the person: failed, needs a yes/no, a conflict, or deleted meanwhile. */
  function attentionCount(list) {
    return list.filter(function (e) { return e.state === S.FAILED || e.state === S.CONFIRM || e.state === S.CONFLICT || e.state === S.GONE; }).length;
  }

  g.MDOfflineCore = {
    DB_NAME: DB_NAME,
    STATES: S,
    BACKOFF: BACKOFF,
    TEMP: TEMP,
    MAX_PAGES: MAX_PAGES,
    uuid: uuid,
    isTemp: isTemp,
    isQuota: isQuota,
    openDb: openDb,
    idbStore: idbStore,
    memoryStore: memoryStore,
    adoptPerson: adoptPerson,
    prunePages: prunePages,
    savePage: savePage,
    replaceTemp: replaceTemp,
    createOutbox: createOutbox,
    waitingCount: waitingCount,
    attentionCount: attentionCount,
  };
})(typeof self !== "undefined" ? self : globalThis);
