// TEST ONLY. The tests' clock: no test depends on the real date or time of day, or on the machine's time zone.
// Unit tests stand still at TEST_START, or at the moment a test picks (setup.ts, at() in helpers.ts).
// Browser tests start at TEST_START and run on from there, so that waiting, polling and timers behave as usual.

/** Tuesday 22 December 2026, 10:00 in Lagos: a working morning, far from midnight. */
export const TEST_START = "2026-12-22T09:00:00.000Z";

/** Browser tests: how far their clock is from the real one. Set once per run by playwright.config.ts. */
export const clockShiftMs = () => Number(process.env.MD_TEST_CLOCK_SHIFT_MS || 0);

/**
 * JavaScript that moves "now" in the place it runs (the app server, a page or its service worker).
 * Dates made from a value are untouched. A page whose clock a test already controls (page.clock) is left alone.
 */
export const clockScript = (shiftMs) => `(() => {
  const Real = Date;
  if (!/\\[native code\\]/.test(Function.prototype.toString.call(Real))) return;
  const now = () => Real.now() + ${Number(shiftMs)};
  globalThis.Date = new Proxy(Real, {
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
    apply: () => new Real(now()).toString(),
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget === globalThis.Date ? target : newTarget),
  });
})();
`;
