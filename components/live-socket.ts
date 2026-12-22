// A very small Supabase Realtime client (Phoenix protocol, JSON "1.0.0"), only for listening to one
// public broadcast channel. It replaces @supabase/supabase-js in the browser, which would add tens of
// kilobytes to the MD's screen for this one job. It only ever receives a signal ("something changed"): never data.

export type SocketStatus = "connecting" | "open" | "closed";

export type LiveSocket = { close: () => void };

const HEARTBEAT_MS = 25_000;

export function openLiveSocket(opts: {
  url: string; // https://<project>.supabase.co
  key: string; // publishable (anon) key
  channel: string;
  event: string;
  onSignal: () => void;
  onStatus?: (s: SocketStatus) => void;
}): LiveSocket {
  let ws: WebSocket | null = null;
  let ref = 0;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  let closed = false;
  const topic = `realtime:${opts.channel}`;

  const send = (msg: Record<string, unknown>) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ...msg, ref: String(++ref) }));
  };

  function connect() {
    if (closed) return;
    opts.onStatus?.("connecting");
    const base = opts.url.replace(/^http/, "ws").replace(/\/+$/, "");
    try {
      ws = new WebSocket(`${base}/realtime/v1/websocket?apikey=${encodeURIComponent(opts.key)}&vsn=1.0.0`);
    } catch {
      return scheduleRetry();
    }
    ws.onopen = () => {
      attempts = 0;
      const joinRef = String(++ref);
      ws!.send(
        JSON.stringify({
          topic,
          event: "phx_join",
          payload: {
            config: { broadcast: { ack: false, self: false }, presence: { key: "", enabled: false }, postgres_changes: [], private: false },
            access_token: opts.key,
          },
          ref: joinRef,
          join_ref: joinRef,
        })
      );
      heartbeat = setInterval(() => send({ topic: "phoenix", event: "heartbeat", payload: {} }), HEARTBEAT_MS);
    };
    ws.onmessage = (e) => {
      let msg: { topic?: string; event?: string; payload?: { status?: string; event?: string } };
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.topic !== topic) return;
      if (msg.event === "phx_reply" && msg.payload?.status === "ok") opts.onStatus?.("open");
      if (msg.event === "broadcast" && msg.payload?.event === opts.event) opts.onSignal();
      if (msg.event === "phx_error" || msg.event === "phx_close") ws?.close();
    };
    ws.onclose = () => {
      stopHeartbeat();
      opts.onStatus?.("closed");
      scheduleRetry();
    };
    ws.onerror = () => ws?.close();
  }

  function stopHeartbeat() {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  }

  function scheduleRetry() {
    if (closed) return;
    // 1 s, 2 s, 5 s, 10 s, then every 30 s. Screens still refresh every 60 s meanwhile.
    const wait = [1000, 2000, 5000, 10_000][attempts] ?? 30_000;
    attempts++;
    retry = setTimeout(connect, wait);
  }

  connect();
  return {
    close() {
      closed = true;
      if (retry) clearTimeout(retry);
      stopHeartbeat();
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    },
  };
}
