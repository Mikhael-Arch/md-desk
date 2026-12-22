"use client";
import { useEffect } from "react";
import AppHeader from "./AppHeader";
import Icon from "./Icon";
import { APP_NAME } from "@/lib/brand";

/** "Couldn't load this page" with Retry. Reports the problem (no secrets) for System status; never shows the raw error. */
export default function ErrorScreen({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: error.message, digest: error.digest, path: window.location.pathname }),
    }).catch(() => {});
  }, [error]);
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return (
    <main>
      <AppHeader title={offline ? "No connection" : "Couldn't load this page"} summary={APP_NAME} />
      <div className="stack">
        <p>
          {offline
            ? "This phone seems to be offline. Check your signal or Wi-Fi, then try again."
            : "It's usually a weak connection or the server waking up. Please try again."}
        </p>
        <button className="btn wide big" type="button" onClick={() => reset()}>
          <Icon name="refresh" size="sm" />
          Retry
        </button>
        <button className="btn quiet wide" type="button" onClick={() => window.location.reload()}>
          Reload the page
        </button>
        {error.digest && <p className="hint">Reference: {error.digest}</p>}
      </div>
    </main>
  );
}
