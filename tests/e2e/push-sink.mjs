// TEST ONLY. A stand-in for the phone push services (Apple / Google), so browser tests can check that a
// notification really left the app. It accepts web-push requests over HTTPS with a throw-away certificate
// made on the spot, and lists what it received on a plain-HTTP side door for the tests.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const SINK = { httpsPort: 54395, queryPort: 54396 };

export function startPushSink(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  const r = spawnSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=IP:127.0.0.1", "-addext", "basicConstraints=critical,CA:TRUE"],
    { stdio: "ignore" }
  );
  if (r.status !== 0) throw new Error("Couldn't make the test push certificate (is openssl installed?)");

  const received = [];
  const sink = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    let size = 0;
    req.on("data", (c) => (size += c.length));
    req.on("end", () => {
      received.push({ path: req.url, ttl: req.headers.ttl, encoding: req.headers["content-encoding"], size, at: new Date().toISOString() });
      res.writeHead(201).end();
    });
  });
  const query = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/reset") received.length = 0;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(received));
  });
  sink.listen(SINK.httpsPort, "127.0.0.1");
  query.listen(SINK.queryPort, "127.0.0.1");
  return {
    caFile: cert,
    endpoint: (name) => `https://127.0.0.1:${SINK.httpsPort}/push/${name}`,
    stop: () => {
      sink.close();
      query.close();
    },
  };
}
