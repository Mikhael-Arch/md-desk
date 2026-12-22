"use client";
import { useEffect, useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import Icon from "./Icon";

/** A message that reports a problem (shown with the alert icon instead of the check). */
const PROBLEM = /^(Not |Couldn|Can.t|Cannot|Nothing was|Sorry)/;

type Toast = { text: string; undo?: { token: string; label: string }; long?: boolean };

/** Short messages at the bottom of the screen ("Saved", "Deleted · Undo"). Listens for toast() calls. */
export default function Toaster({ undoAction }: { undoAction?: (token: string) => Promise<ActionResult> }) {
  const [t, setT] = useState<Toast | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const on = (e: Event) => {
      const detail = (e as CustomEvent<Toast>).detail;
      setT(detail);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setT(null), detail.undo || detail.long ? 10000 : 2500);
    };
    window.addEventListener("md:toast", on);
    return () => window.removeEventListener("md:toast", on);
  }, []);

  if (!t) return null;
  return (
    <div className="toast" role="status" aria-live="polite">
      <Icon name={PROBLEM.test(t.text) ? "alert" : t.undo ? "check" : t.text.endsWith("…") ? "clock" : "check"} size="sm" />
      <span>{t.text}</span>
      {t.undo && undoAction && (
        <button
          className="toast-undo"
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await undoAction(t.undo!.token);
              setT({ text: r.ok ? r.message || "Restored" : r.error });
            } catch {
              setT({ text: "Couldn't undo (connection problem). Please try again." });
            } finally {
              setBusy(false);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => setT(null), 3500);
            }
          }}
        >
          {busy ? "…" : t.undo.label}
        </button>
      )}
    </div>
  );
}
