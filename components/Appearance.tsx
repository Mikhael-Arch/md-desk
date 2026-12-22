"use client";
import { useEffect, useState } from "react";
import { APPEARANCE_KEY, themeAttr, type Appearance } from "@/lib/appearance";

const OPTIONS: { key: Appearance; label: string }[] = [
  { key: "auto", label: "Automatic" },
  { key: "light", label: "Light" },
  { key: "night", label: "Night" },
];

/** Appearance: Automatic (follows the phone's dark mode) / Light / Night. Saved on this phone only. */
export default function AppearancePicker() {
  const [value, setValue] = useState<Appearance>("auto");
  useEffect(() => {
    try {
      const v = localStorage.getItem(APPEARANCE_KEY);
      if (v === "light" || v === "night") setValue(v);
    } catch {
      /* private mode: Automatic */
    }
  }, []);

  function pick(a: Appearance) {
    setValue(a);
    try {
      if (a === "auto") localStorage.removeItem(APPEARANCE_KEY);
      else localStorage.setItem(APPEARANCE_KEY, a);
    } catch {
      /* not saved, but still applied for now */
    }
    const t = themeAttr(a);
    if (t) document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
  }

  return (
    <div className="appearance">
      <div className="segmented compact" role="radiogroup" aria-label="Appearance">
        {OPTIONS.map((o) => (
          <button key={o.key} type="button" role="radio" aria-checked={value === o.key} className={value === o.key ? "active" : ""} onClick={() => pick(o.key)}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="hint">Automatic follows your phone: Night when it&apos;s in dark mode. Saved on this phone only.</p>
    </div>
  );
}
