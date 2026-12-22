// The look: every tap target is at least 44×44, and (with SCREENS=1) screenshots of every screen
// in light and night, at 390×844 and 360×800, and at 200% text, saved in test-results/screens/ (README pictures: DOCS_SCREENS=1, into docs/screenshots/).
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, resetDb, newPhone, signIn, otherPhone, PASS } from "./fixtures";
import { seed, EA_SCREENS, MD_SCREENS } from "./screens";

test.beforeEach(resetDb);

/** Every control a finger is meant to hit (inline text links inside sentences are exempt, as WCAG 2.5.8 allows). */
async function smallTargets(p: Page) {
  return p.evaluate(() => {
    const sel = [
      "button",
      "a.btn",
      "summary",
      "select",
      "input:not([type=hidden]):not([type=checkbox]):not([type=radio])",
      "[role=tab]",
      "[role=radio]",
      ".bottomnav a",
      ".row-link",
      ".appbar-back",
      "label.check",
    ].join(",");
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      let w = r.width;
      let h = r.height;
      // The 36px header + button has an invisible 44px tap area around it.
      const after = getComputedStyle(el, "::after");
      if (after.content !== "none" && after.position === "absolute") {
        const grow = -parseFloat(after.top) * 2;
        if (grow > 0) {
          w += grow;
          h += grow;
        }
      }
      if (w < 43.5 || h < 43.5) out.push(`${(el.innerText || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 40)} (${Math.round(w)}×${Math.round(h)})`);
    }
    return out;
  });
}

test("every tap target is at least 44×44 on every screen", async ({ page, browser }, info) => {
  const { today, y, meeting } = await seed();
  await signIn(page, PASS.ea);
  for (const [name, url] of EA_SCREENS(y)) {
    await page.goto(url);
    expect(await smallTargets(page), name).toEqual([]);
  }
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  for (const [name, url] of MD_SCREENS(y, today, meeting)) {
    await md.goto(url);
    expect(await smallTargets(md), name).toEqual([]);
  }
  // The bottom sheets.
  await md.goto("/boss");
  await md.getByRole("button", { name: "Delegate" }).first().click();
  expect(await smallTargets(md), "Delegate sheet").toEqual([]);
  await page.goto("/ea");
  await page.getByRole("button", { name: "Quick add" }).click();
  expect(await smallTargets(page), "Quick add sheet").toEqual([]);
});

const OUT = path.join(process.cwd(), "test-results", "screens");
const VARIANTS = [
  { tag: "light-390x844", scheme: "light", width: 390, height: 844, big: false },
  { tag: "night-390x844", scheme: "dark", width: 390, height: 844, big: false },
  { tag: "light-360x800", scheme: "light", width: 360, height: 800, big: false },
  { tag: "night-360x800", scheme: "dark", width: 360, height: 800, big: false },
  { tag: "light-390x844-text200", scheme: "light", width: 390, height: 844, big: true },
  { tag: "night-390x844-text200", scheme: "dark", width: 390, height: 844, big: true },
] as const;

test("screenshots of every screen (SCREENS=1)", async ({ page, browser }, info) => {
  test.skip(!process.env.SCREENS || info.project.name !== "iphone", "Run with SCREENS=1 (iPhone project only)");
  test.setTimeout(600_000);
  fs.mkdirSync(OUT, { recursive: true });
  const { today, y, meeting } = await seed();
  await signIn(page, PASS.ea);
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  const login = await (await newPhone(browser, info.project.use)).newPage();

  // Whole screens are taken full length with the tab bar moved to the end (a fixed bar would land mid-page);
  // sheets are taken as the phone shows them.
  async function shoot(p: Page, name: string, v: (typeof VARIANTS)[number], sheet = false) {
    if (v.big) await p.addStyleTag({ content: "html { font-size: 200% !important; }" });
    if (!sheet) await p.addStyleTag({ content: ".bottomnav, .offline-stack { position: static !important; }" });
    await p.waitForTimeout(250); // let motion settle
    await p.screenshot({ path: path.join(OUT, `${name}-${v.tag}.png`), fullPage: !sheet, animations: "disabled" });
  }

  for (const v of VARIANTS) {
    for (const p of [page, md, login]) {
      await p.setViewportSize({ width: v.width, height: v.height });
      await p.emulateMedia({ colorScheme: v.scheme, reducedMotion: "reduce" });
    }
    await login.goto("/login");
    await shoot(login, "signin", v);
    for (const [name, url] of EA_SCREENS(y)) {
      await page.goto(url);
      await shoot(page, name, v);
    }
    for (const [name, url] of MD_SCREENS(y, today, meeting)) {
      await md.goto(url);
      await shoot(md, name, v);
    }
    // Sheets and dialogs.
    await page.goto("/ea");
    await page.getByRole("button", { name: "Quick add" }).click();
    await shoot(page, "sheet-quick-add", v, true);
    await page.goto("/ea");
    await page.getByRole("button", { name: "Remind MD" }).first().click();
    await shoot(page, "sheet-remind-md", v, true);
    await page.goto("/ea");
    await page.getByRole("button", { name: "Change time" }).first().click();
    await shoot(page, "sheet-change-time-ea", v, true);
    await md.goto(`/boss/item/meeting/${meeting}`);
    await md.getByRole("button", { name: "Change time" }).first().click();
    await shoot(md, "sheet-change-time-md", v, true);
    await md.goto("/boss");
    await md.getByRole("button", { name: "Delegate" }).first().click();
    await shoot(md, "sheet-delegate", v, true);
    await md.goto("/boss");
    await md.getByRole("button", { name: "Discuss" }).first().click();
    await shoot(md, "sheet-discuss", v, true);
  }
  expect(fs.readdirSync(OUT).filter((f) => f.endsWith(".png")).length).toBeGreaterThan(100);
});

test("README screenshots (DOCS_SCREENS=1), sample data only", async ({ page, browser }, info) => {
  test.skip(!process.env.DOCS_SCREENS || info.project.name !== "iphone", "Run with DOCS_SCREENS=1 (iPhone project only)");
  const out = path.join(process.cwd(), "docs", "screenshots");
  fs.mkdirSync(out, { recursive: true });
  const { y, today } = await seed();
  await signIn(page, PASS.ea);
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  for (const p of [page, md]) await p.clock.setFixedTime(new Date(`${today}T07:40:00Z`)); // the phone's clock: morning
  const shots: [Page, string, string][] = [
    [md, "md-today", "/boss"],
    [md, "md-past-day", `/boss/past/${y}`],
    [page, "ea-today", "/ea"],
    [page, "ea-followups", "/ea/followups"],
  ];
  for (const scheme of ["light", "dark"] as const) {
    for (const [p, name, url] of shots) {
      await p.setViewportSize({ width: 390, height: 844 });
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await p.goto(url);
      await p.waitForTimeout(300);
      // The test browser can't get notifications; a real installed app doesn't show this warning.
      await p.evaluate(() => document.querySelectorAll(".banner").forEach((b) => /Notifications are blocked/.test(b.textContent ?? "") && b.remove()));
      await p.screenshot({ path: path.join(out, `${name}-${scheme === "dark" ? "night" : "light"}.png`), animations: "disabled" });
    }
  }
});
