"use client";
import { useEffect, useState } from "react";
import ActionForm from "./ActionForm";
import ConfirmButton from "./ConfirmButton";
import type { ActionResult } from "@/lib/action-result";
import Icon from "./Icon";

/**
 * The signed-in person's own calendar link, fetched when shown (it contains a private key, so it is never
 * written into the page, and never saved on the phone for offline use).
 */
export function MyCalendarLink({ reset, ...props }: { label?: string; big?: boolean; reset?: () => Promise<ActionResult> }) {
  const [urls, setUrls] = useState<{ webcal: string; https: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let stop = false;
    const load = () =>
      fetch("/api/calendar/mine", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((u) => {
          if (stop) return;
          setUrls(u);
          setFailed(false);
        })
        .catch(() => !stop && setFailed(true));
    load();
    window.addEventListener("online", load);
    return () => {
      stop = true;
      window.removeEventListener("online", load);
    };
  }, [tick]);
  if (!urls) return <p className="hint">{failed ? "Your calendar link is available when you're online." : "Loading your calendar link…"}</p>;
  return (
    <>
      <CalendarLink webcal={urls.webcal} https={urls.https} {...props} />
      {reset && (
        <ActionForm action={reset} onSuccess={() => setTick((n) => n + 1)}>
          <ConfirmButton message="Make a new link? The old one stops working, and you will need to add the new one." className="btn quiet small danger-text">
            Reset my calendar link
          </ConfirmButton>
        </ActionForm>
      )}
    </>
  );
}

/**
 * "Add to my calendar": opens the phone's calendar app to subscribe (webcal://), with Copy as a fallback
 * (and, for the EA setting up the MD's phone, Send via WhatsApp).
 */
export default function CalendarLink({
  webcal,
  https,
  label = "Add to my calendar",
  whatsappText,
  big = true,
}: {
  webcal: string;
  https: string;
  label?: string;
  whatsappText?: string;
  big?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(https);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      window.prompt("Copy this calendar link:", https);
    }
  }
  return (
    <div className="stack cal-link">
      <a className={`btn wide ${big ? "big" : ""}`} href={webcal}>
        <Icon name="calendarPlus" size="sm" />
        {label}
      </a>
      <div className="row">
        <button type="button" className="btn ghost" onClick={copy}>
          <Icon name={copied ? "check" : "copy"} size="sm" />
          {copied ? "Copied" : "Copy link"}
        </button>
        {whatsappText && (
          <a
            className="btn ghost"
            href={`https://wa.me/?text=${encodeURIComponent(`${whatsappText}\n\n${https}`)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="whatsapp" size="sm" />
            Send via WhatsApp
          </a>
        )}
      </div>
    </div>
  );
}
