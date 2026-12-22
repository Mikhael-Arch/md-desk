"use client";
import { useEffect, useRef } from "react";

/**
 * A fold-out section (like <details>) that closes itself after a form inside it has saved successfully,
 * so the screen tidies up after "Save" (and stays open, showing the problem, if saving failed).
 */
export default function Disclosure({
  summary,
  children,
  className = "edit",
  summaryClassName,
  defaultOpen = false,
}: {
  summary: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  summaryClassName?: string;
  defaultOpen?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const close = () => setTimeout(() => (el.open = false), 50);
    el.addEventListener("md:saved", close);
    return () => el.removeEventListener("md:saved", close);
  }, []);
  return (
    <details ref={ref} className={className} open={defaultOpen || undefined}>
      <summary className={summaryClassName}>{summary}</summary>
      {children}
    </details>
  );
}
