"use client";
import { useEffect, useRef } from "react";

/**
 * On the co-EA's phone: after they save something, check again 5 minutes later so the lead EA gets the
 * grouped notification even if they make no further changes (if the app is closed, the next page load
 * or the daily check sends it instead).
 */
export default function ActivityFlusher({ flush }: { flush: () => Promise<unknown> }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const onSaved = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        flush().catch(() => {});
      }, 5 * 60 * 1000 + 5000);
    };
    document.addEventListener("md:saved", onSaved);
    return () => {
      document.removeEventListener("md:saved", onSaved);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [flush]);
  return null;
}
