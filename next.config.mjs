import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Which build this is: the phone compares it with the server's to offer "New version available: Refresh",
// and the service worker names its caches with it. On Vercel it's the commit; otherwise a fresh value per build.
// Next.js loads this file more than once per build (in worker processes too): fix the value in the environment
// the first time, so every part of one build (server and phone) gets the same id.
if (!process.env.NEXT_PUBLIC_MD_BUILD) {
  process.env.NEXT_PUBLIC_MD_BUILD = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.MD_BUILD_ID || Date.now().toString(36)).slice(0, 12);
}
const BUILD = process.env.NEXT_PUBLIC_MD_BUILD;

/**
 * Security headers for every response. The Content-Security-Policy allows only this site, plus the Supabase
 * project (NEXT_PUBLIC_SUPABASE_URL) for live updates. Inline scripts are allowed because Next.js streams each
 * page with small inline scripts; React escapes all text, and no page puts user text into a script.
 * Development also allows eval and the reload socket that `next dev` needs.
 */
function securityHeaders() {
  const dev = process.env.NODE_ENV === "development";
  const connect = ["'self'"];
  try {
    const supabase = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
    connect.push(supabase.origin, supabase.origin.replace(/^http/, "ws"));
  } catch {
    // Live updates not set up: nothing else to allow.
  }
  if (dev) connect.push("ws:", "wss:");
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  return [
    { key: "Content-Security-Policy", value: csp },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), display-capture=(), accelerometer=(), gyroscope=(), magnetometer=()",
    },
  ];
}

/**
 * The fixes "postinstall" makes inside node_modules (scripts/fix-*.mjs). The build cache treats node_modules as
 * unchanged while package versions stay the same, so a cache from before a fix (on this laptop, or the one Vercel
 * keeps between deployments) would still ship the unfixed code. Changing a fix script starts a fresh cache.
 */
const ROOT = dirname(fileURLToPath(import.meta.url));
const PATCHES = createHash("sha256")
  .update(["scripts/fix-react-hydration.mjs", "scripts/fix-next-offline-refresh.mjs"].map((f) => readFileSync(join(ROOT, f), "utf8")).join("\0"))
  .digest("hex")
  .slice(0, 12);

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: { NEXT_PUBLIC_MD_BUILD: BUILD },
  // Browser tests build into their own folder so they never touch your normal build.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Pin the project folder (a stray package-lock.json in the home folder confuses Next.js otherwise).
  outputFileTracingRoot: dirname(fileURLToPath(import.meta.url)),
  poweredByHeader: false,
  webpack(config) {
    if (config.cache && typeof config.cache === "object") config.cache.version = `${config.cache.version || ""}|md-patches:${PATCHES}`;
    return config;
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders() },
      {
        // The service worker must never be cached, or phone updates get stuck.
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
    ];
  },
};
export default nextConfig;
