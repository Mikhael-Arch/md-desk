// Icon-plus-text rows (banners, notices, empty states, the offline bar, Help, EA screens) must read as a normal
// paragraph on a narrow phone: no word squeezed to one character per line. And the last thing on every screen
// must scroll clear of the bottom tab bar.
import type { Page } from "@playwright/test";
import { test, expect, resetDb, newPhone, signIn, otherPhone, PASS } from "./fixtures";
import { seed, EA_SCREENS, MD_SCREENS } from "./screens";

test.beforeEach(resetDb);

const WIDTHS = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
];

/**
 * Every row that holds an icon (an svg.icon as a direct child of a flex or grid box). Each text inside it is
 * measured character by character: text over two or more lines with at most two characters on any line is squeezed.
 */
async function squeezed(p: Page) {
  return p.evaluate(() => {
    const out: string[] = [];
    const rows = new Set<HTMLElement>();
    for (const svg of document.querySelectorAll("svg.icon")) {
      const row = svg.parentElement;
      if (row && /flex|grid/.test(getComputedStyle(row).display) && row.getClientRects().length) rows.add(row);
    }
    for (const row of rows) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        const text = n.data;
        if (text.trim().length < 2 || n.parentElement?.closest("svg")) continue;
        const perLine = new Map<number, number>();
        const range = document.createRange();
        for (let i = 0; i < text.length; i++) {
          if (/\s/.test(text[i])) continue;
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getClientRects()[0];
          if (!r || !r.width) continue;
          const top = Math.round(r.top);
          perLine.set(top, (perLine.get(top) ?? 0) + 1);
        }
        if (perLine.size >= 2 && Math.max(...perLine.values()) <= 2) {
          out.push(`"${text.trim().slice(0, 30)}" in "${row.innerText.replace(/\s+/g, " ").trim().slice(0, 60)}"`);
        }
      }
    }
    return out;
  });
}

/** After scrolling to the very end, the last thing on the page must sit above the tab bar. */
async function hiddenByTabBar(p: Page) {
  return p.evaluate(async () => {
    const nav = document.querySelector(".bottomnav");
    const main = document.querySelector("main");
    if (!nav || !main) return null;
    // Parts of the page arrive after load (notifications, calendar link): scroll to the end until the height holds still.
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let h = -1;
    for (let i = 0; i < 20 && h !== document.documentElement.scrollHeight; i++) {
      h = document.documentElement.scrollHeight;
      window.scrollTo(0, h);
      await wait(150);
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    // The last thing in the page's flow (fixed bars, toasts and sheets float, so they don't count).
    const inFlow = [...document.body.querySelectorAll<HTMLElement>("main *")].filter((el) => {
      const r = el.getBoundingClientRect();
      if (!r.height || !el.innerText?.trim()) return false;
      for (let e: HTMLElement | null = el; e; e = e.parentElement) if (/fixed|sticky/.test(getComputedStyle(e).position)) return false;
      return true;
    });
    const last = inFlow.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
    if (!last) return null;
    const lastBottom = last.getBoundingClientRect().bottom;
    const navTop = nav.getBoundingClientRect().top;
    return lastBottom > navTop + 0.5 ? `${(last as HTMLElement).innerText.trim().slice(0, 40)} ends at ${Math.round(lastBottom)}, tab bar starts at ${Math.round(navTop)}` : null;
  });
}

async function checkAll(p: Page, screens: string[][], label: string) {
  for (const size of WIDTHS) {
    await p.setViewportSize(size);
    for (const [name, url] of screens) {
      await p.goto(url);
      expect.soft(await squeezed(p), `${label} ${name} at ${size.width}px`).toEqual([]);
      expect.soft(await hiddenByTabBar(p), `${label} ${name} at ${size.width}px: last item under the tab bar`).toBeNull();
    }
  }
}

test("icon rows wrap as paragraphs and nothing hides under the tab bar, with a full day", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const { today, y, meeting } = await seed();
  await signIn(page, PASS.ea);
  await checkAll(page, EA_SCREENS(y), "EA");
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await checkAll(md, MD_SCREENS(y, today, meeting), "MD");
});

test("icon rows wrap as paragraphs on empty screens", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const { todayLocal, addDays } = await import("./fixtures");
  const today = todayLocal();
  const y = addDays(today, -1);
  await signIn(page, PASS.ea);
  await checkAll(page, EA_SCREENS(y), "EA (empty)");
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await checkAll(md, MD_SCREENS(y, today, "00000000-0000-0000-0000-000000000000").filter(([n]) => n !== "md-item"), "MD (empty)");
});

test("the iPhone notifications hint and the offline bar wrap as paragraphs", async ({ browser }, info) => {
  await seed();
  // An iPhone in Safari (not yet added to the Home Screen) has no web push: the app shows the Add to Home Screen hint.
  const ctx = await newPhone(browser, {
    ...info.project.use,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  });
  await ctx.addInitScript(() => {
    delete (window as unknown as { PushManager?: unknown }).PushManager;
  });
  const md = await ctx.newPage();
  await signIn(md, PASS.boss);
  for (const size of WIDTHS) {
    await md.setViewportSize(size);
    await md.goto("/boss");
    await expect(md.getByText("Add to Home Screen")).toBeVisible();
    expect(await squeezed(md), `iPhone hint at ${size.width}px`).toEqual([]);
    const share = md.locator("b", { hasText: "Share" });
    const box = await share.boundingBox();
    // "Share" stays on one line: one line of text is far shorter than it is wide.
    expect(box!.height, `"Share" at ${size.width}px`).toBeLessThan(box!.width);
    // And the hint reads as one paragraph: "Share", "›" and "Add to Home Screen" are not each put on a line of their own.
    const lines = await md.locator(".banner", { hasText: "Add to Home Screen" }).evaluate((el) => {
      const tops = new Set<number>();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) if (r.width) tops.add(Math.round(r.top));
      }
      return tops.size;
    });
    expect(lines, `lines in the iPhone hint at ${size.width}px`).toBeLessThanOrEqual(5);

    await ctx.setOffline(true);
    await md.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(md.getByTestId("offline-bar")).toBeVisible();
    expect(await squeezed(md), `offline bar at ${size.width}px`).toEqual([]);
    await ctx.setOffline(false);
    await md.evaluate(() => window.dispatchEvent(new Event("online")));
  }
  await ctx.close();
});
