import { APP_NAME } from "@/lib/brand";

// The web app manifest (home screen name and icons), at /manifest.json. Built here so the name follows
// NEXT_PUBLIC_APP_NAME; the service worker keeps a copy for offline use.
export const dynamic = "force-static";

export function GET() {
  const manifest = {
    id: "/",
    name: APP_NAME,
    short_name: APP_NAME.length > 12 ? APP_NAME.slice(0, 12).trim() : APP_NAME,
    description: "Daily plan, decisions and follow-ups",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#F2F3F6",
    theme_color: "#0E1A33",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest, null, 2), {
    headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}
