"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { openLiveSocket, type LiveSocket } from "./live-socket";
import { markLiveRefresh } from "./LiveItem";
import { safeRefresh } from "@/lib/offline/runtime";

export type LiveConfig = { url: string; key: string; channel: string } | null;

/** Refresh every this often while the screen is open and visible, in case a live signal was missed. */
export const POLL_MS = 60_000;

/**
 * Keeps an open screen up to date:
 * - listens for "something changed" signals (Supabase Realtime Broadcast, no data in them) and re-fetches the
 *   page through our own server (normal sign-in and permission checks);
 * - also refreshes when the app comes back to the front, when the phone reconnects, and every 60 seconds;
 * - pauses completely while the app is in the background (no connection, no timers);
 * - only refreshes when the server can be reached, so an offline screen keeps showing what was saved
 *   (the "Offline: last updated …" bar is shown by OfflineRoot).
 * Where to listen is asked for at run time (/api/live-config), so saved offline copies of pages don't contain it.
 */
export default function LiveSync() {
  const router = useRouter();
  const [config, setConfig] = useState<LiveConfig>(null);
  const socket = useRef<LiveSocket | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRefresh = useRef(0);
  // Primitive values, so a refreshed page (which passes a new config object) doesn't reconnect.
  const url = config?.url ?? "";
  const key = config?.key ?? "";
  const channel = config?.channel ?? "";

  useEffect(() => {
    const root = document.documentElement;
    const refresh = (why: string) => {
      if (document.visibilityState !== "visible") return;
      if (debounce.current) clearTimeout(debounce.current);
      // Several changes in a row (e.g. a re-send) become one refresh.
      debounce.current = setTimeout(() => {
        lastRefresh.current = Date.now();
        root.dataset.liveRefreshes = String(Number(root.dataset.liveRefreshes || 0) + 1);
        root.dataset.liveLast = why;
        markLiveRefresh();
        void safeRefresh(() => router.refresh());
      }, 250);
    };

    const startSocket = () => {
      if (!url || !key || !channel || socket.current) return;
      socket.current = openLiveSocket({
        url,
        key,
        channel,
        event: "changed",
        onSignal: () => refresh("signal"),
        onStatus: (s) => {
          root.dataset.live = s;
        },
      });
    };
    const stopSocket = () => {
      socket.current?.close();
      socket.current = null;
      root.dataset.live = "paused";
    };
    const startPoll = () => {
      if (poll.current) return;
      poll.current = setInterval(() => refresh("poll"), POLL_MS);
    };
    const stopPoll = () => {
      if (poll.current) clearInterval(poll.current);
      poll.current = null;
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        startSocket();
        startPoll();
        if (Date.now() - lastRefresh.current > 2000) refresh("foreground");
      } else {
        stopSocket();
        stopPoll();
      }
    };
    const onOnline = () => refresh("online");
    // For browser tests and the "Run check" tools: a signal from inside the page.
    const onTestSignal = () => refresh("signal");

    if (document.visibilityState === "visible") {
      startSocket();
      startPoll();
    }
    lastRefresh.current = Date.now();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("md:live-signal", onTestSignal);
    return () => {
      stopSocket();
      stopPoll();
      if (debounce.current) clearTimeout(debounce.current);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("md:live-signal", onTestSignal);
    };
  }, [url, key, channel, router]);

  // Where to listen for signals: asked once per screen load, when online (never written into the page).
  useEffect(() => {
    let stop = false;
    let loaded = false;
    const load = () =>
      fetch("/api/live-config", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => {
          if (stop || !b) return;
          loaded = true;
          setConfig(b.config ?? null);
        })
        .catch(() => {});
    if (navigator.onLine !== false) load();
    const onOnline = () => !loaded && load();
    window.addEventListener("online", onOnline);
    return () => {
      stop = true;
      window.removeEventListener("online", onOnline);
    };
  }, []);

  return null;
}
