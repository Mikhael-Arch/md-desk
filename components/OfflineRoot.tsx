"use client";
import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useOffline } from "@/lib/offline/hooks";
import { applyUpdate, saveScreenSoon, setRefresher, startOffline } from "@/lib/offline/runtime";
import { savedLabel } from "@/lib/offline/when";
import OutboxBar from "./OutboxBar";
import IconText from "./IconText";

/**
 * Makes a signed-in screen work offline (see lib/offline/runtime.ts and public/sw.js):
 * - marks the page as this person's (data-md-person), so the service worker saves it for them only;
 * - starts the outbox, which sends changes made on this phone (now, or when the connection is back);
 * - shows "Offline: last updated 10:42am", the changes waiting to send, and "New version available: Refresh".
 */
export default function OfflineRoot({ person, renderedAt, big = false }: { person: string; renderedAt: string; big?: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const search = useSearchParams();
  const s = useOffline();
  const first = useRef(true);

  useEffect(() => {
    setRefresher(() => router.refresh());
    void startOffline(person, Date.parse(renderedAt) || Date.now());
    return () => setRefresher(null);
  }, [person, renderedAt, router]);

  // Moving to another screen inside the app: keep the phone's copy of it up to date (at most once a minute).
  const where = `${path}?${search?.toString() ?? ""}`;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (navigator.onLine !== false) saveScreenSoon(2500, 60_000);
  }, [where]);

  return (
    <>
      <div hidden data-md-person={person} />
      {!s.online && (
        <div className="offline-bar" role="status" data-testid="offline-bar">
          <IconText icon="wifiOff">Offline: last updated {savedLabel(s.lastFresh || Date.parse(renderedAt) || Date.now())}</IconText>
        </div>
      )}
      {s.updateReady && (
        <div className="update-bar" role="status" data-testid="update-bar">
          <IconText icon="refresh">
            New version available:{" "}
            <button type="button" className="linkbtn" onClick={() => void applyUpdate()}>
              Refresh
            </button>
          </IconText>
        </div>
      )}
      <OutboxBar big={big} />
    </>
  );
}
