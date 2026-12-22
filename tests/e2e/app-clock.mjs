// TEST ONLY. Loaded into the app server before Next.js starts (NODE_OPTIONS=--import, see appClock() below), so the
// app runs on the browser tests' clock (tests/support/clock.mjs). A page gets the same clock from fixtures.ts, but
// Playwright can't add a script to a service worker: this puts it at the top of /sw.js on its way out.
import http from "node:http";
import { pathToFileURL } from "node:url";
import { clockScript, clockShiftMs } from "../support/clock.mjs";

/** The environment that starts an app server on the tests' clock. */
export const appClock = () => ({
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(import.meta.filename)}`.trim(),
  MD_TEST_APP_CLOCK: "1",
  MD_TEST_CLOCK_SHIFT_MS: String(clockShiftMs()),
});

if (process.env.MD_TEST_APP_CLOCK === "1") {
  const script = clockScript(clockShiftMs());
  (0, eval)(script);

  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, res, ...rest) {
    if (event === "request" && req.method === "GET" && req.url.split("?")[0] === "/sw.js") {
      for (const h of ["accept-encoding", "if-none-match", "if-modified-since", "range"]) delete req.headers[h];
      const { setHeader, write, end } = res;
      let started = false;
      const first = (send) =>
        function (chunk, ...args) {
          if (!started && chunk && typeof chunk !== "function" && res.statusCode === 200) {
            started = true;
            write.call(res, script);
          }
          return send.call(res, chunk, ...args);
        };
      res.setHeader = (name, value) => (/^content-length$/i.test(name) ? res : setHeader.call(res, name, value));
      res.write = first(write);
      res.end = first(end);
    }
    return emit.call(this, event, req, res, ...rest);
  };
}
