// The Next.js offline refresh fix (scripts/fix-next-offline-refresh.mjs, run by "postinstall"). Without it, losing
// the connection during a background refresh reloads the whole page and a tap made then is lost
// (tests/e2e/offline.spec.ts, "losing the connection while the screen refreshes…").
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const MARK = "md-desk: offline refresh fix";
const files: [string, RegExp][] = [];
for (const dir of ["node_modules/next/dist/client/components/router-reducer", "node_modules/next/dist/esm/client/components/router-reducer"]) {
  files.push([`${dir}/fetch-server-response.js`, /flightData: url\.toString\(\), \/\* md-desk: offline refresh fix \*\/ mdFetchFailed: true,/]);
  files.push([`${dir}/reducers/refresh-reducer.js`, /\/\* md-desk: offline refresh fix \*\/ if \(param\.mdFetchFailed\) return state;/]);
}

describe("Next.js offline refresh fix", () => {
  for (const [f, re] of files) {
    it(`is applied in ${f.replace("node_modules/next/dist/", "")}`, () => {
      const src = readFileSync(f, "utf8");
      expect(src).toContain(MARK);
      expect(src).toMatch(re);
    });
  }
});
