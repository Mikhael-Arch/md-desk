"use client";
import { useEffect, useState } from "react";
import { core } from "@/lib/offline/core";
import Banner from "@/components/Banner";
import { APP_NAME } from "@/lib/brand";

/**
 * On the sign-in page:
 * - this phone was signed out by the lead EA: everything saved on it is deleted (screens and unsent changes);
 * - otherwise, if changes made on this phone are still waiting, say so: they are sent after the same person
 *   signs in again (if someone else signs in, they are deleted, since they aren't that person's changes).
 */
export default function OfflineNote({ revoked }: { revoked: boolean }) {
  const [waiting, setWaiting] = useState(0);
  const [wiped, setWiped] = useState(false);
  useEffect(() => {
    let stop = false;
    (async () => {
      const store = core.idbStore();
      let isRevoked = revoked;
      if (!isRevoked && navigator.onLine !== false) {
        try {
          const st = await (await fetch("/api/state", { cache: "no-store" })).json();
          isRevoked = !st.signedIn && !!st.revoked;
        } catch {
          /* offline */
        }
      }
      if (isRevoked) {
        await store.wipe().catch(() => {});
        navigator.serviceWorker?.ready.then((r) => r.active?.postMessage({ type: "WIPE" })).catch(() => {});
        if (!stop) setWiped(true);
        return;
      }
      const list = await store.listOutbox().catch(() => []);
      if (!stop) setWaiting(core.waitingCount(list));
    })();
    return () => {
      stop = true;
    };
  }, [revoked]);
  if (wiped)
    return (
      <Banner icon="alert" tone="warn" role="status">
        This phone was signed out by the lead EA. Everything {APP_NAME} had saved on it has been deleted.
      </Banner>
    );
  if (waiting > 0)
    return (
      <Banner icon="clock" role="status">
        {waiting} change{waiting === 1 ? "" : "s"} made on this phone {waiting === 1 ? "is" : "are"} waiting to be sent. Sign in again and{" "}
        {waiting === 1 ? "it will" : "they will"} be sent.
      </Banner>
    );
  return null;
}
