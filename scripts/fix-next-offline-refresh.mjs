// Runs after `npm install` / `npm ci` (package.json "postinstall").
//
// The app refreshes the screen in the background (router.refresh(): after a change is saved, on a live update).
// If the phone loses its connection while such a refresh is on its way, Next.js gives up on it and reloads the
// whole page ("Failed to fetch RSC payload … Falling back to browser navigation"). Offline, that reload opens the
// saved copy of the screen, and a tap made in that moment is lost (the MD taps Approve and nothing happens).
// This makes a background refresh that couldn't reach the server keep the screen as it is; the next refresh
// (live updates, the 60-second check, coming back online) brings it up to date.
// Only refreshes change: moving to another screen with no connection still opens its saved copy, and an answer
// that isn't page data (signed out, a new version of the app) still reloads the page as before.
//
// Safe to run again. Files that already have the fix are left alone. If Next.js changes these files, this
// script says so (and tests/unit/next-fix.test.ts fails): check whether the newer Next.js still needs it.
import fs from "node:fs";

const MARK = "/* md-desk: offline refresh fix */";
const DIRS = ["node_modules/next/dist/client/components/router-reducer", "node_modules/next/dist/esm/client/components/router-reducer"];
const EDITS = [
  {
    file: "fetch-server-response.js",
    // The fetch failed (no connection, or the answer broke off): say so, next to the URL Next.js falls back to.
    find: "flightData: url.toString(),",
    put: `flightData: url.toString(), ${MARK} mdFetchFailed: true,`,
  },
  {
    file: "reducers/refresh-reducer.js",
    find: "let { flightData, canonicalUrl: canonicalUrlOverride } = param;",
    put: `let { flightData, canonicalUrl: canonicalUrlOverride } = param; ${MARK} if (param.mdFetchFailed) return state;`,
  },
];

let patched = 0;
let already = 0;
const missed = [];
for (const dir of DIRS) {
  for (const e of EDITS) {
    const file = `${dir}/${e.file}`;
    if (!fs.existsSync(file)) {
      missed.push(file);
      continue;
    }
    const src = fs.readFileSync(file, "utf8");
    if (src.includes(MARK)) {
      already++;
      continue;
    }
    if (src.split(e.find).length !== 2) {
      missed.push(file);
      continue;
    }
    fs.writeFileSync(file, src.replace(e.find, e.put));
    patched++;
  }
}

if (missed.length) console.warn(`fix-next-offline-refresh: couldn't find the place to fix in:\n  ${missed.join("\n  ")}`);
console.log(`fix-next-offline-refresh: ${patched} file(s) fixed, ${already} already fixed.`);
