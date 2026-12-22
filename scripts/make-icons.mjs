// Draws the app icons (navy square, brass "MD") with the Playwright browser used by the tests.
// Run: node scripts/make-icons.mjs   (writes into public/)
// Colours are the --navy and --brass tokens in app/theme.css.
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const NAVY = "#0E1A33";
const BRASS = "#B8892B";
const OUT = join(process.cwd(), "public");

/** `scale` = how much of the square the letters may use (maskable icons keep to the middle 80%). */
function svg(size, { scale = 1, mono = false } = {}) {
  const fs = Math.round(size * 0.4 * scale);
  const rule = Math.max(1, Math.round(size * 0.028 * scale));
  const ruleW = Math.round(size * 0.3 * scale);
  const textY = Math.round(size * 0.5 + fs * 0.3 - size * 0.035 * scale);
  const ruleY = Math.round(textY + size * 0.09 * scale);
  const bg = mono ? "" : `<rect width="${size}" height="${size}" fill="${NAVY}"/>`;
  const fg = mono ? "#FFFFFF" : BRASS;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    ${bg}
    <text x="50%" y="${textY}" text-anchor="middle" fill="${fg}"
      font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Helvetica, Arial, sans-serif"
      font-weight="600" font-size="${fs}" letter-spacing="${(fs * 0.02).toFixed(1)}">MD</text>
    <rect x="${(size - ruleW) / 2}" y="${ruleY}" width="${ruleW}" height="${rule}" rx="${rule / 2}" fill="${fg}"/>
  </svg>`;
}

const ICONS = [
  { file: "apple-touch-icon.png", size: 180 },
  { file: "icon-192.png", size: 192 },
  { file: "icon-512.png", size: 512 },
  { file: "icon-maskable-512.png", size: 512, scale: 0.78 },
  { file: "badge-96.png", size: 96, mono: true }, // Android notification badge: only the shape is used
  { file: "favicon-32.png", size: 32, scale: 1.1 },
];

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const pngs = {};
for (const icon of ICONS) {
  await page.setViewportSize({ width: icon.size, height: icon.size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg(icon.size, icon)}</body></html>`);
  const png = await page.locator("svg").screenshot({ omitBackground: true });
  pngs[icon.file] = png;
  if (icon.file !== "favicon-32.png") writeFileSync(join(OUT, icon.file), png);
}
await browser.close();

// favicon.ico holding one 32×32 PNG (allowed by the ICO format, read by every current browser).
const png = pngs["favicon-32.png"];
const header = Buffer.alloc(22);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(1, 4); // one image
header.writeUInt8(32, 6); // width
header.writeUInt8(32, 7); // height
header.writeUInt8(0, 8); // no palette
header.writeUInt8(0, 9);
header.writeUInt16LE(1, 10); // colour planes
header.writeUInt16LE(32, 12); // bits per pixel
header.writeUInt32LE(png.length, 14);
header.writeUInt32LE(22, 18); // image starts after this header
writeFileSync(join(OUT, "favicon.ico"), Buffer.concat([header, png]));
console.log("Icons written to public/:", [...ICONS.map((i) => i.file).filter((f) => f !== "favicon-32.png"), "favicon.ico"].join(", "));
