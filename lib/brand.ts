// Names that each office sets for its own copy (environment variables, read at build time, safe in the browser).
//   NEXT_PUBLIC_APP_NAME    what the app is called on screens, the home screen icon and calendars (default "MD Desk")
//   NEXT_PUBLIC_ORG_NAME    older sites only: the organisation's name (new sites choose it on the setup screen)
//   NEXT_PUBLIC_MD_ADDRESS  older sites only: how to address the MD (new sites choose Sir, Ma or a name at setup)
// The values chosen on the setup screen win: see getBrand() in lib/brand-server.ts.

const clean = (v: string | undefined, max: number) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const APP_NAME = clean(process.env.NEXT_PUBLIC_APP_NAME, 40) || "MD Desk";
export const ORG_NAME = clean(process.env.NEXT_PUBLIC_ORG_NAME, 60) || null;
export const MD_ADDRESS = clean(process.env.NEXT_PUBLIC_MD_ADDRESS, 40) || "Sir";

/** The name calendar apps show for the subscribed calendar: "MD Desk", or "Northwind Foods · MD Desk". */
export const CALENDAR_TITLE = ORG_NAME ? `${ORG_NAME} · ${APP_NAME}` : APP_NAME;
