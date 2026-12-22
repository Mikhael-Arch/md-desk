"use client";
import { useEffect, useState } from "react";
import { ensureSW } from "@/lib/offline/runtime";
import Icon from "./Icon";
import Banner from "./Banner";
import IconText from "./IconText";
import { APP_NAME } from "@/lib/brand";

const VAPID = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function sameKey(a: ArrayBuffer | null, b: Uint8Array) {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function save(sub: PushSubscription) {
  const res = await fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(sub),
  });
  if (!res.ok) throw new Error("Could not save this phone for notifications");
}

type State = "checking" | "off" | "on" | "unsupported" | "ios-install" | "denied" | "error";

/**
 * Shows a "Turn on notifications" button when needed.
 * With `detailed`, also shows the current status and a "Send a test notification" button (More tab).
 */
export default function PushSetup({ detailed = false }: { detailed?: boolean }) {
  const [state, setState] = useState<State>("checking");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const ua = navigator.userAgent;
    const isIOS = /iPhone|iPad|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true;

    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setState(isIOS && !standalone ? "ios-install" : "unsupported");
      return;
    }
    ensureSW()
      .then(async (found) => {
        const reg = found ?? (await navigator.serviceWorker.ready);
        let sub = await reg.pushManager.getSubscription();
        if (sub && VAPID && !sameKey(sub.options.applicationServerKey, urlBase64ToUint8Array(VAPID))) {
          // The notification keys were changed: drop the old subscription and make a new one.
          await sub.unsubscribe();
          sub =
            Notification.permission === "granted"
              ? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID) })
              : null;
        }
        if (sub) await save(sub); // re-save in case the database was reset or this phone signed in again
        if (Notification.permission === "denied") return setState("denied");
        setState(sub ? "on" : "off");
      })
      .catch((e) => {
        setMessage(String(e?.message || e));
        setState("error");
      });
  }, []);

  async function enable() {
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState("denied");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID),
      });
      await save(sub);
      setState("on");
    } catch (e) {
      setMessage(String((e as Error)?.message || e));
      setState("error");
    }
  }

  async function test() {
    setMessage("Sending…");
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return setState("off");
      const res = await fetch("/api/push/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      const r = await res.json();
      if (r.configured === false) setMessage("Notifications aren't set up on the server (VAPID keys missing in Vercel).");
      else if (r.sent > 0) setMessage("Sent. It should appear in a few seconds.");
      else if (r.found === 0) {
        await save(sub);
        setMessage("This phone wasn't saved. It's saved now, so tap the test again.");
      } else setMessage("The notification service refused it. Check the VAPID keys in Vercel, then redeploy.");
    } catch (e) {
      setMessage(String((e as Error)?.message || e));
    }
  }

  if (state === "checking") return null;
  if (state === "on")
    return detailed ? (
      <div className="stack">
        <p className="with-icon st-ok">
          <IconText icon="circleCheck">Notifications are on for this phone.</IconText>
        </p>
        <button className="btn ghost" onClick={test}>Send a test notification</button>
        {message && <p className="hint">{message}</p>}
      </div>
    ) : null;
  if (state === "ios-install")
    return (
      <Banner icon="bell">
        To get notifications on iPhone: tap <b>Share</b> › <b>Add to Home Screen</b>, then open {APP_NAME} from the new icon
        on your home screen. (Needs iOS 16.4 or newer.)
      </Banner>
    );
  if (state === "unsupported")
    return detailed ? <p className="hint">This browser can&apos;t receive notifications. Try Chrome on Android, or the home screen app on iPhone.</p> : null;
  if (state === "denied")
    return <Banner icon="alert" tone="warn">Notifications are blocked. Allow them for {APP_NAME} in your phone&apos;s Settings › Notifications.</Banner>;
  if (state === "error")
    return (
      <Banner icon="alert" tone="warn" as="div">
        <span>Notifications couldn&apos;t be turned on. {message}</span>
        <div className="row">
          <button className="btn small ghost" onClick={enable}>
            <Icon name="refresh" size="sm" />
            Try again
          </button>
        </div>
      </Banner>
    );
  return (
    <button className="btn wide notify-btn" onClick={enable}>
      <Icon name="bell" size="sm" />
      Turn on notifications
    </button>
  );
}
