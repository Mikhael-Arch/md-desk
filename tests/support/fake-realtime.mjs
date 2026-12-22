// TEST ONLY. A small stand-in for Supabase Realtime Broadcast, attached to the fake Supabase server:
// - POST /realtime/v1/api/broadcast (server key only), as the app's server sends signals;
// - a WebSocket at /realtime/v1/websocket (publishable "anon" key only), speaking the Phoenix JSON protocol
//   ("1.0.0") that phones use: phx_join, heartbeat, and "broadcast" messages to the joined topic.
// Everything sent is recorded (GET /__test/realtime) so tests can check no data ever goes through it.
import crypto from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(text) {
  const data = Buffer.from(text, "utf8");
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : null;
  if (!head) throw new Error("message too big for the test stand-in");
  return Buffer.concat([head, data]);
}

/** Read complete client frames (always masked) from a buffer. Returns [messages, rest]. */
function readFrames(buf) {
  const out = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const op = buf[off] & 0x0f;
    let len = buf[off + 1] & 0x7f;
    let p = off + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      len = Number(buf.readBigUInt64BE(p));
      p += 8;
    }
    if (buf.length - p < 4 + len) break;
    const mask = buf.subarray(p, p + 4);
    const data = Buffer.from(buf.subarray(p + 4, p + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    out.push({ op, text: data.toString("utf8") });
    off = p + 4 + len;
  }
  return [out, buf.subarray(off)];
}

export function attachFakeRealtime(server, { serviceKey, anonKey }) {
  const clients = new Set(); // { socket, topics: Set }
  const log = { broadcasts: [], joins: [], connections: 0, rejected: 0 };

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname !== "/realtime/v1/websocket" || url.searchParams.get("apikey") !== anonKey) {
      log.rejected++;
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const client = { socket, topics: new Set() };
    clients.add(client);
    log.connections++;
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      const [msgs, rest] = readFrames(Buffer.concat([pending, chunk]));
      pending = rest;
      for (const m of msgs) {
        if (m.op === 8) return socket.end();
        if (m.op !== 1) continue;
        let msg;
        try {
          msg = JSON.parse(m.text);
        } catch {
          continue;
        }
        if (msg.event === "phx_join") {
          client.topics.add(msg.topic);
          log.joins.push({ topic: msg.topic, config: msg.payload?.config });
        }
        if (msg.event === "phx_join" || msg.event === "heartbeat") {
          socket.write(frame(JSON.stringify({ topic: msg.topic, event: "phx_reply", payload: { status: "ok", response: {} }, ref: msg.ref })));
        }
      }
    });
    const drop = () => clients.delete(client);
    socket.on("close", drop);
    socket.on("error", drop);
  });

  /** Returns true if it handled the request. */
  async function handle(req, res, readBody) {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/__test/realtime") {
      if (req.method === "DELETE") {
        log.broadcasts.length = 0;
        log.joins.length = 0;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ...log, open: clients.size }));
      return true;
    }
    if (url.pathname === "/__test/realtime/drop") {
      for (const c of clients) c.socket.destroy(); // like a weak network dropping the connection
      res.writeHead(200);
      res.end("{}");
      return true;
    }
    if (url.pathname !== "/realtime/v1/api/broadcast") return false;
    const key = String(req.headers.apikey || "");
    if (req.method !== "POST" || key !== serviceKey) {
      res.writeHead(401);
      res.end("{}");
      return true;
    }
    const body = (await readBody(req)) ?? {};
    for (const m of body.messages ?? []) {
      log.broadcasts.push(m);
      const out = frame(JSON.stringify({ topic: `realtime:${m.topic}`, event: "broadcast", payload: { type: "broadcast", event: m.event, payload: m.payload }, ref: null }));
      for (const c of clients) if (c.topics.has(`realtime:${m.topic}`)) c.socket.write(out);
    }
    res.writeHead(202, { "Content-Type": "application/json" });
    res.end("{}");
    return true;
  }
  return { handle, log };
}
