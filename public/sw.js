// MD Desk service worker.
// - Opens the app without internet: each screen the signed-in person may see is saved on the phone when it is
//   fetched (IndexedDB, see offline-core.js), and served from there when there is no connection.
// - Keeps the app's own files (scripts, styles, fonts, icons) in versioned caches.
// - Sends queued changes in the background where the phone supports it (Background Sync; not on iPhone).
// - Shows push notifications and opens the app when one is tapped.
// It is registered as /sw.js?v=<build>; a new build is a new worker, which waits until the person taps Refresh.
importScripts("/offline-core.js");
const core = self.MDOfflineCore;

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const SHELL = `md-shell-${VERSION}`;
const STATIC = "md-static"; // /_next/static/* files have unique names, so one shared cache, tidied after updates
const SHELL_FILES = ["/offline.html", "/offline-core.js", "/manifest.json", "/icon-192.png", "/icon-512.png", "/badge-96.png"];
// Never saved on the phone: sign-in, Manage access, Backup, System status, and every API answer.
const NEVER = [/^\/login/, /^\/logout/, /^\/ea\/access/, /^\/ea\/backup/, /^\/ea\/status/, /^\/api\//, /^\/sw\.js/];
// With a weak signal, wait this long for the server before showing the saved screen.
const NAV_TIMEOUT_MS = 3500;
const CORE_EVERY_MS = 10 * 60 * 1000;
const ARCHIVE_EVERY_MS = 20 * 3600 * 1000;

const store = core.idbStore();

async function tell(msg) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const c of all) c.postMessage(msg);
}

// ─── Install / activate / update ──────────────────────────────────────────

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // The offline page and the offline code must be saved; an icon that fails to download (weak network) mustn't
      // stop the install, or offline use would wait until the next time the app is opened.
      await cache.addAll(["/offline.html", "/offline-core.js"].map((u) => new Request(u, { cache: "reload" })));
      await Promise.all(
        SHELL_FILES.filter((u) => u !== "/offline.html" && u !== "/offline-core.js").map((u) =>
          cache.add(new Request(u, { cache: "reload" })).catch(() => {})
        )
      );
      // The very first install takes over at once. An update waits until the person taps "Refresh", so a
      // screen is never switched to a new version half-way through.
      // (A worker from before offline support, with no version in its address, is replaced straight away too.)
      const active = self.registration.active;
      if (!active || !new URL(active.scriptURL).searchParams.get("v")) await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== SHELL && name !== STATIC) await caches.delete(name);
      }
      await self.clients.claim();
      await tell({ type: "md:sw-activated", version: VERSION });
    })()
  );
});

self.addEventListener("message", (event) => {
  const d = event.data || {};
  if (d.type === "SKIP_WAITING") self.skipWaiting();
  else if (d.type === "WARM") event.waitUntil(warm(!!d.force).catch(() => {}));
  else if (d.type === "SAVE_PAGE" && typeof d.url === "string") event.waitUntil(refreshPage(d.url, Number(d.maxAgeMs) || 0).catch(() => {}));
  else if (d.type === "SYNC") event.waitUntil(runSync().catch(() => {}));
  else if (d.type === "WIPE") event.waitUntil(store.wipe().catch(() => {}));
});

// ─── Requests ────────────────────────────────────────────────────────────

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/_next/static/")) return event.respondWith(cacheFirst(req, STATIC));
  if (SHELL_FILES.includes(url.pathname)) return event.respondWith(cacheFirst(req, SHELL, true));
  if (req.mode !== "navigate") return; // API calls, page data for in-app navigation: straight to the network
  if (NEVER.some((r) => r.test(url.pathname))) return event.respondWith(networkOrOffline(req));
  event.respondWith(navigate(event, url));
});

async function cacheFirst(req, cacheName, refresh) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req, { ignoreSearch: cacheName === SHELL });
  if (hit) {
    if (refresh) fetch(req).then((r) => r.ok && cache.put(req, r)).catch(() => {});
    return hit;
  }
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone()).catch(() => {});
  return res;
}

async function offlinePage() {
  const hit = await caches.match("/offline.html", { ignoreSearch: true });
  return hit || new Response("<h1>Available when you're online</h1>", { headers: { "content-type": "text/html; charset=utf-8" } });
}

async function networkOrOffline(req) {
  try {
    return await fetch(req);
  } catch {
    return offlinePage();
  }
}

const keyOf = (url) => url.pathname + url.search;

/** The person's saved copy of a screen, or null. "/" opens their main screen. */
async function savedScreen(key) {
  const person = await store.getMeta("person").catch(() => null);
  if (!person) return null;
  if (key === "/" || key === "") key = person === "boss" ? "/boss" : "/ea";
  const page = await store.getPage(key).catch(() => null);
  if (!page || page.person !== person) return null;
  return new Response(page.html, {
    headers: { "content-type": "text/html; charset=utf-8", "x-md-saved-at": String(page.fetchedAt), "cache-control": "no-store" },
  });
}

/**
 * Screens: from the server when there's a connection (and saved for later); the saved copy when there isn't,
 * or when the server takes more than a few seconds (weak signal); "Available when you're online" otherwise.
 */
async function navigate(event, url) {
  const key = keyOf(url);
  if (self.navigator && self.navigator.onLine === false) {
    const saved = await savedScreen(key);
    if (saved) return saved;
  }
  const net = fetch(event.request).then(async (res) => {
    if (res.type === "opaqueredirect") event.waitUntil(checkSignedOut());
    else if (res.status === 200) event.waitUntil(saveScreen(key, res.clone(), null).catch(() => {}));
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(() => resolve("timeout"), NAV_TIMEOUT_MS));
  try {
    const first = await Promise.race([net, timeout]);
    if (first === "timeout") {
      const saved = await savedScreen(key);
      if (saved) {
        event.waitUntil(net.catch(() => {})); // let it finish and save the fresh copy
        return saved;
      }
      return await net;
    }
    if (first.status >= 500) return (await savedScreen(key)) || first;
    return first;
  } catch {
    return (await savedScreen(key)) || offlinePage();
  }
}

/** The static files a saved screen needs (scripts, styles), so it can run offline. */
function assetsIn(html) {
  const found = new Set();
  for (const m of html.matchAll(/\/_next\/static\/[^"'\s\\)<>]+/g)) found.add(m[0]);
  for (const m of html.matchAll(/["'\s(]static\/(?:chunks|css|media)\/[^"'\s\\)<>]+/g)) found.add(`/_next/${m[0].slice(1)}`);
  return [...found];
}

async function cacheAssets(urls) {
  const cache = await caches.open(STATIC);
  const css = [];
  for (const u of urls) {
    if (await cache.match(u)) continue;
    try {
      const res = await fetch(u, { credentials: "same-origin" });
      if (!res.ok) continue;
      if (u.endsWith(".css")) css.push(await res.clone().text());
      await cache.put(u, res);
    } catch {
      return; // offline: try again next time
    }
  }
  // Fonts and images the styles use.
  const more = new Set();
  for (const text of css) for (const m of text.matchAll(/url\((["']?)(\/_next\/static\/[^"')]+)\1\)/g)) more.add(m[2]);
  for (const u of more) {
    if (await cache.match(u)) continue;
    try {
      const res = await fetch(u);
      if (res.ok) await cache.put(u, res);
    } catch {
      return;
    }
  }
}

/** Save a screen the server sent, if it belongs to a signed-in person (pages say whose they are). */
async function saveScreen(key, res, tier) {
  if (NEVER.some((r) => r.test(key.split("?")[0]))) return;
  if (res.redirected || !(res.headers.get("content-type") || "").includes("text/html")) return;
  const html = await res.text();
  const m = html.match(/data-md-person="([^"]+)"/);
  if (!m || /data-md-nosave="1"/.test(html)) return;
  const person = m[1];
  if (await core.adoptPerson(store, person)) await tell({ type: "md:wiped", reason: "person" });
  const assets = assetsIn(html);
  const prev = await store.getPage(key).catch(() => null);
  await core.savePage(store, { url: key, html, fetchedAt: Date.now(), tier: tier || (prev && prev.tier) || "core", person, build: VERSION, assets });
  await cacheAssets(assets);
}

async function refreshPage(key, maxAgeMs) {
  if (NEVER.some((r) => r.test(key.split("?")[0]))) return;
  if (maxAgeMs) {
    const prev = await store.getPage(key).catch(() => null);
    if (prev && Date.now() - prev.fetchedAt < maxAgeMs) return; // saved a moment ago
  }
  const res = await fetch(key, { credentials: "same-origin", cache: "no-store" });
  if (res.status === 200) await saveScreen(key, res, null);
}

/** A screen sent the phone to sign-in: if the lead EA signed this phone out, wipe what it saved. */
async function checkSignedOut() {
  try {
    const st = await (await fetch("/api/state", { credentials: "same-origin", cache: "no-store" })).json();
    if (!st.signedIn && st.revoked) {
      await store.wipe();
      await tell({ type: "md:wiped", reason: "revoked" });
    }
  } catch {
    /* offline */
  }
}

let warming = null;
/** Fetch and save every screen this person may need offline (the list comes from the server). */
function warm(force) {
  if (!warming) warming = doWarm(force).finally(() => (warming = null));
  return warming;
}
async function doWarm(force) {
  const res = await fetch("/api/offline/manifest", { credentials: "same-origin", cache: "no-store" });
  if (res.status === 401) return checkSignedOut();
  if (!res.ok) return;
  const man = await res.json();
  if (await core.adoptPerson(store, man.person)) await tell({ type: "md:wiped", reason: "person" });
  const now = Date.now();
  const lastCore = (await store.getMeta("warm_core")) || 0;
  const lastArchive = (await store.getMeta("warm_archive")) || 0;
  const doCore = force || now - lastCore > CORE_EVERY_MS || (await store.getMeta("warm_build")) !== VERSION;
  const doArchive = force || now - lastArchive > ARCHIVE_EVERY_MS || (await store.getMeta("warm_build")) !== VERSION;
  for (const tier of ["core", "archive"]) {
    if ((tier === "core" && !doCore) || (tier === "archive" && !doArchive)) continue;
    for (const e of man.urls.filter((u) => u.tier === tier)) {
      let r;
      try {
        r = await fetch(e.url, { credentials: "same-origin", cache: "no-store" });
      } catch {
        return; // connection lost: carry on next time
      }
      if (r.status === 200) await saveScreen(e.url, r, tier).catch(() => {});
      else if (r.type === "opaqueredirect" || r.redirected) {
        // e.g. signed out meanwhile
      }
    }
    await store.setMeta(tier === "core" ? "warm_core" : "warm_archive", Date.now());
  }
  await store.setMeta("warm_build", VERSION);
  await core.prunePages(store);
  await pruneStatic();
  await tell({ type: "md:warmed" });
}

/** After an update: drop old script files that no saved screen needs any more. */
async function pruneStatic() {
  if ((await store.getMeta("static_pruned")) === VERSION) return;
  const keep = new Set();
  for (const p of await store.listPages()) for (const a of p.assets || []) keep.add(a);
  if (keep.size === 0) return;
  const cache = await caches.open(STATIC);
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    // Fonts and images are small and shared; only scripts and styles are tidied.
    if (/\/_next\/static\/(chunks|css)\//.test(path) && !keep.has(path)) await cache.delete(req);
  }
  await store.setMeta("static_pruned", VERSION);
}

// ─── Background Sync (Android Chrome; iPhone doesn't have it, so the app sends whenever it's open) ───

async function runSync() {
  const person = await store.getMeta("person");
  if (!person) return;
  const outbox = core.createOutbox({ store, onChange: () => tell({ type: "md:outbox" }) });
  const r = await outbox.sync({ person });
  if (r.stop === "auth") {
    if (r.wipe) {
      await store.wipe();
      await tell({ type: "md:wiped", reason: "revoked" });
    } else {
      await store.setMeta("auth", "signed_out");
      await tell({ type: "md:signed-out" });
    }
  }
  if (r.stop === "network") throw new Error("offline"); // Background Sync tries again later
}

self.addEventListener("sync", (event) => {
  if (event.tag === "md-outbox") event.waitUntil(runSync());
});

// ─── Push notifications ───────────────────────────────────────────────────

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "MD Desk", {
      body: data.body || "",
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      tag: data.tag || undefined,
      // Pings and reminders buzz again even if an older one for the same item is still showing.
      renotify: !!(data.tag && data.renotify),
      data: { url: data.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Re-use an open MD Desk window if there is one, instead of opening another.
      for (const c of all) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          await c.focus();
          if ("navigate" in c) {
            try {
              await c.navigate(url);
            } catch {
              /* ignore */
            }
          }
          return;
        }
      }
      await self.clients.openWindow(url);
    })()
  );
});
