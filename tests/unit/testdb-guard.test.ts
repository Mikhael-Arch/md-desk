// Two test runs at once used to break each other: the second deleted the first's postmaster.pid and
// force-dropped its database mid-test ("terminating connection due to administrator command").
// startTestDb now refuses instead (claimTestDb in tests/support/testdb.mjs).
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper without types
import { claimTestDb } from "../support/testdb.mjs";

const dirs: string[] = [];
function tempDir(pid?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-testdb-guard-"));
  dirs.push(dir);
  if (pid !== undefined) fs.writeFileSync(path.join(dir, "postmaster.pid"), `${pid}\n/some/dir\n`);
  return dir;
}
async function freePort() {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("a second test run cannot take over a database that is in use", () => {
  it("refuses when postmaster.pid belongs to a running process, and leaves it alone", async () => {
    const dir = tempDir(process.pid); // this process is certainly alive
    await expect(claimTestDb({ dir, ports: [await freePort()] })).rejects.toThrow(/Another test run is using/);
    expect(fs.existsSync(path.join(dir, "postmaster.pid"))).toBe(true);
  });

  it("removes a stale postmaster.pid left by a crash", async () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!; // has exited by now
    const dir = tempDir(gone);
    await claimTestDb({ dir, ports: [await freePort()] });
    expect(fs.existsSync(path.join(dir, "postmaster.pid"))).toBe(false);
  });

  it("refuses when a port is already in use", async () => {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const port = (s.address() as net.AddressInfo).port;
    try {
      await expect(claimTestDb({ dir: tempDir(), ports: [port] })).rejects.toThrow(`Port ${port} is already in use`);
    } finally {
      await new Promise((r) => s.close(r));
    }
  });
});
