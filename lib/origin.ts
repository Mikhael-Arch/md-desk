import "server-only";
import { headers } from "next/headers";

/** This site's address as the phone sees it, e.g. https://your-app.vercel.app (for links put in calendars and messages). */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = (h.get("x-forwarded-host") || h.get("host") || "localhost:3000").split(",")[0].trim();
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  const proto = (h.get("x-forwarded-proto") || (local ? "http" : "https")).split(",")[0].trim();
  return `${proto}://${host}`;
}
