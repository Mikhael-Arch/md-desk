// Which build of MD Desk this is (set in next.config.mjs). The phone compares it with the server's to offer
// "New version available: Refresh", and the service worker uses it to name its caches.
export const BUILD_ID = process.env.NEXT_PUBLIC_MD_BUILD || "dev";
