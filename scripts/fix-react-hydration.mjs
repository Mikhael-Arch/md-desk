// Runs after `npm install` / `npm ci` (package.json "postinstall").
//
// Backports a React fix that this version of Next.js doesn't ship yet. While React hydrates the server's HTML, an
// element such as <main> can wait for a piece of client code that hasn't arrived yet (more likely when the
// service worker serves it). React then retries ("replays") that element, but without moving its place in the
// server's HTML back, so the retry doesn't match: React error #418, and the whole screen is redrawn.
// Newer React (shipped with Next.js 16) moves the place back first; this adds the same lines.
//
// Safe to run again. Files that already have the fix are left alone. When Next.js is upgraded to a version
// that includes it, this script reports "already fixed" and can be deleted along with the postinstall line.
import fs from "node:fs";
import path from "node:path";

const roots = ["node_modules/next/dist/compiled/react-dom", "node_modules/next/dist/compiled/react-dom-experimental", "node_modules/react-dom"];
const MARK = "/* md-desk: hydration replay fix */";
let patched = 0;
let already = 0;
const missed = [];

for (const root of roots) {
  const dir = path.join(root, "cjs");
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".js")) continue;
    const file = path.join(dir, name);
    const src = fs.readFileSync(file, "utf8");
    const start = src.indexOf("function replaySuspendedUnitOfWork(");
    if (start < 0) continue;
    const body = src.slice(start, start + 2500);
    if (body.includes(MARK) || /fiber === hydrationParentFiber/.test(body)) {
      already++;
      continue;
    }
    const m = /case 5:\s*resetHooksOnUnwind\((\w+)\);/.exec(body);
    if (!m || !src.includes("function popToNextHostParent(")) {
      missed.push(file);
      continue;
    }
    const v = m[1];
    const fix =
      ` ${MARK} if (${v} === hydrationParentFiber) { if (isHydrating) { popToNextHostParent(${v});` +
      ` if (${v}.tag === 5 && ${v}.stateNode != null) nextHydratableInstance = ${v}.stateNode; }` +
      ` else { popToNextHostParent(${v}); isHydrating = true; } }`;
    const at = start + m.index + m[0].length;
    fs.writeFileSync(file, src.slice(0, at) + fix + src.slice(at));
    patched++;
  }
}

if (missed.length) console.warn(`fix-react-hydration: couldn't find the place to fix in:\n  ${missed.join("\n  ")}`);
console.log(`fix-react-hydration: ${patched} file(s) fixed, ${already} already fixed.`);
