// Appearance: Automatic (follow the phone), Light or Night. Saved per device in localStorage; applied as
// html[data-theme] ("light" / "dark"), which app/theme.css reads. No server-only imports: safe in the browser.

export type Appearance = "auto" | "light" | "night";
export const APPEARANCE_KEY = "md-appearance";

export function themeAttr(a: Appearance): "light" | "dark" | null {
  return a === "light" ? "light" : a === "night" ? "dark" : null;
}

/** Runs in <head> before anything paints. */
export const APPEARANCE_SCRIPT = `try{var a=localStorage.getItem("${APPEARANCE_KEY}");if(a==="light")document.documentElement.dataset.theme="light";else if(a==="night")document.documentElement.dataset.theme="dark"}catch(e){}`;
