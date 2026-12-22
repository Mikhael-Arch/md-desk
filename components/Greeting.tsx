"use client";
import { useEffect, useState } from "react";
import { greeting, msUntilNextPart } from "@/lib/greeting";

/**
 * "Good morning, Sir" by the PHONE's own clock (right when they travel). The server doesn't know the phone's time,
 * so the first paint shows the same words invisibly (no jump, no wrong greeting), and the real one appears as soon
 * as the page runs. It changes by itself at 12:00, 16:00 and midnight if the screen stays open.
 */
export default function Greeting({ name }: { name?: string | null }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const now = new Date();
      setText(greeting(now.getHours(), name));
      clearTimeout(timer);
      timer = setTimeout(update, msUntilNextPart(now) + 500);
    };
    update();
    // Phones pause timers in the background: check again whenever the app comes back.
    const onShow = () => document.visibilityState === "visible" && update();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [name]);
  if (text === null)
    return (
      <span className="greeting pending" aria-hidden="true">
        {greeting(9, name)}
      </span>
    );
  return <span className="greeting">{text}</span>;
}
