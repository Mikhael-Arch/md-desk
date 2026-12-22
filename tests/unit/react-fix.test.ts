// The React hydration fix (scripts/fix-react-hydration.mjs, run by "postinstall") is in the copy of React that
// Next.js serves to the browser. Without it, a screen whose code arrives late is redrawn (React error #418).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const files = [
  "node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js",
  "node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.development.js",
];

describe("React hydration replay fix", () => {
  for (const f of files) {
    it(`is applied in ${f.split("/").slice(-1)[0]}`, () => {
      const src = readFileSync(f, "utf8");
      const start = src.indexOf("function replaySuspendedUnitOfWork(");
      expect(start).toBeGreaterThan(0);
      const body = src.slice(start, start + 2500);
      expect(body.includes("md-desk: hydration replay fix") || body.includes("fiber === hydrationParentFiber")).toBe(true);
    });
  }
});
