// The look ("Midnight and brass"): colour contrast, tokens only, no emoji.
// Reads the CSS and source files; no database needed.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
const themeCss = read("app/theme.css");
const globalsCss = read("app/globals.css");

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The custom properties declared inside the block that starts at `selector`. */
function block(css: string, selector: string): Record<string, string> {
  const src = stripComments(css);
  const start = src.indexOf(selector);
  if (start < 0) throw new Error(`No ${selector} block`);
  const open = src.indexOf("{", start + selector.length - 1);
  let depth = 0;
  let end = open;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  const body = src.slice(open + 1, end);
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const light = block(themeCss, ":root {");
const nightAuto = block(themeCss, ':root:not([data-theme="light"])');
const nightManual = block(themeCss, ':root[data-theme="dark"]');
const night = { ...light, ...nightAuto };

type RGB = [number, number, number];
function resolve(tokens: Record<string, string>, value: string, depth = 0): RGB {
  if (depth > 10) throw new Error(`Loop resolving ${value}`);
  const v = value.trim();
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) {
    if (!tokens[ref[1]]) throw new Error(`Unknown token ${ref[1]}`);
    return resolve(tokens, tokens[ref[1]], depth + 1);
  }
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as RGB;
  throw new Error(`Not a solid colour: ${value}`);
}
/** color-mix(in srgb, a p%, b): the same sum the browser does. */
const mix = (a: RGB, b: RGB, p: number): RGB => a.map((x, i) => x * p + b[i] * (1 - p)) as RGB;
function lum([r, g, b]: RGB) {
  const c = [r, g, b].map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a: RGB, b: RGB) {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

// [text, background, minimum]. A background may be a 12% (or other) tint: ["mix", colour, percent, base].
type Bg = string | ["mix", string, number, string];
const T = (t: string) => `var(${t})`;
const PAIRS: [string, Bg, number][] = [
  ["--text", "--bg", 4.5],
  ["--text", "--surface", 4.5],
  ["--text-2", "--bg", 4.5],
  ["--text-2", "--surface", 4.5],
  ["--text-3", "--bg", 4.5],
  ["--text-3", "--surface", 4.5], // inactive tab labels
  ["--brass-text", "--bg", 4.5],
  ["--brass-text", "--surface", 4.5],
  ["--tab-active", "--surface", 4.5],
  ["--on-navy", "--header-bg", 4.5],
  ["--on-navy-2", "--header-bg", 4.5], // header date
  ["--brass-soft", "--header-bg", 4.5], // header summary line
  ["--on-navy-2", ["mix", "--on-navy", 12, "--header-bg"], 4.5], // segmented control in the header
  ["--brass-soft", ["mix", "--brass-soft", 16, "--header-bg"], 4.5], // pill in the header
  ["--primary-text", "--primary-bg", 4.5],
  ["--primary-text", "--primary-bg-pressed", 4.5],
  ["--toast-text", "--toast-bg", 4.5],
  ["--segment-on-text", "--segment-on", 4.5],
  ["--text-2", "--segment-track", 4.5],
  ["--text", ["mix", "--brass", 14, "--surface"], 4.5], // MD pill
  ["--text", ["mix", "--brass", 10, "--surface"], 4.5], // picked sentence
  ["--brass", "--surface", 3], // focus ring, picked borders (not text)
];
for (const c of ["--ok", "--discuss", "--delegate", "--danger"]) {
  PAIRS.push([c, "--surface", 4.5], [c, "--bg", 4.5], [c, ["mix", c, 12, "--surface"], 4.5]);
}
PAIRS.push(["--text-2", ["mix", "--text-2", 12, "--surface"], 4.5]);

describe("colour contrast (WCAG AA)", () => {
  for (const [mode, tokens] of [
    ["light", light],
    ["night", night],
  ] as const) {
    for (const [fg, bg, min] of PAIRS) {
      const name = typeof bg === "string" ? bg : `${bg[1]} ${bg[2]}% on ${bg[3]}`;
      it(`${mode}: ${fg} on ${name} ≥ ${min}`, () => {
        const back = typeof bg === "string" ? resolve(tokens, T(bg)) : mix(resolve(tokens, T(bg[1])), resolve(tokens, T(bg[3])), bg[2] / 100);
        const r = ratio(resolve(tokens, T(fg)), back);
        expect(r, `${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(min);
      });
    }
  }
});

describe("tokens", () => {
  it("the automatic night block and the manual Night block are identical", () => {
    expect(nightManual).toEqual(nightAuto);
  });

  it("only two font weights (400 and 600)", () => {
    expect(light["--fw-regular"]).toBe("400");
    expect(light["--fw-semibold"]).toBe("600");
    const weights = [...stripComments(globalsCss).matchAll(/font-weight\s*:\s*([^;}]+)/g)].map((m) => m[1].trim());
    for (const w of weights) expect(["var(--fw-regular)", "var(--fw-semibold)", "inherit"]).toContain(w);
  });

  it("globals.css uses tokens only: no colour, px, rem, em or vh values", () => {
    // Media query conditions can't use custom properties, so they are the one place a size is written out.
    const css = stripComments(globalsCss).replace(/@media[^{]*\{/g, "@media {");
    const colours = css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(white|black|red|green|blue|gray|grey)\b(?![\w-])/gi) ?? [];
    expect(colours).toEqual([]);
    const sizes = css.match(/(?<![\w-])-?\d*\.?\d+(px|rem|em|vh|vw)\b/g) ?? [];
    expect(sizes).toEqual([]);
  });

  it("the offline page uses the same colour values as app/theme.css", () => {
    const html = read("public/offline.html");
    const offLight = block(html, ":root {");
    const offNight = block(html, ':root[data-theme="dark"]');
    for (const [k, v] of Object.entries(offLight)) expect(`${k}: ${v}`).toBe(`${k}: ${resolveHex(light, k)}`);
    for (const [k, v] of Object.entries(offNight)) expect(`${k}: ${v}`).toBe(`${k}: ${resolveHex(night, k)}`);
  });
});

function resolveHex(tokens: Record<string, string>, name: string) {
  return "#" + resolve(tokens, T(name)).map((x) => x.toString(16).padStart(2, "0").toUpperCase()).join("");
}

// Every screen and component file (not tests).
function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(join(root, dir))) {
    const p = join(dir, f);
    if (statSync(join(root, p)).isDirectory()) files(p, out);
    else if (/\.(tsx|ts)$/.test(f)) out.push(p);
  }
  return out;
}
const SOURCES = [...files("app"), ...files("components"), ...files("lib")];
const stripJsComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("source files", () => {
  it("no colours in inline styles or class-free colour attributes", () => {
    const bad: string[] = [];
    for (const f of SOURCES.filter((x) => x.endsWith(".tsx"))) {
      const src = stripJsComments(read(f));
      for (const m of src.matchAll(/style=\{\{([^}]*)\}\}/g)) {
        if (/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|color\s*:|background\s*:/i.test(m[1])) bad.push(`${f}: ${m[0]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("no emoji or tick glyphs in anything people read (icons are SVG)", () => {
    const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2713}\u{2717}\u{FF0B}]/u;
    const bad: string[] = [];
    for (const f of SOURCES) {
      const lines = stripJsComments(read(f)).split("\n");
      lines.forEach((line, i) => {
        if (EMOJI.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('"Sir" always has a capital S in what the MD reads', () => {
    const bad: string[] = [];
    for (const f of SOURCES) {
      stripJsComments(read(f))
        .split("\n")
        .forEach((line, i) => {
          if (/[,.] sir\b|\bsir[.,"`]/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
