// Security checks for a public codebase: required secrets, peppered passcodes, rate limits,
// row-level security on every table, and no database messages in answers to the browser.
import { readFileSync } from "fs";
import { beforeEach, describe, expect, it } from "vitest";
import { scrypt, randomBytes } from "crypto";
import { currentDevice, expectRedirect, fd, one, resetDb, setHeaders, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import { setBossPasscode } from "@/app/ea/access/actions";
import { POST as voiceNote } from "@/app/api/voice-notes/route";
import { GET as calendarFeed } from "@/app/api/calendar/[file]/route";
import { checkEnvAtStartup, emergencyPasscode, envNotes, envProblems } from "@/lib/env";
import { hashPasscode, matchesEnvPasscode, needsRehash, verifyPasscode } from "@/lib/passcode";
import { LIMITS, withinLimit } from "@/lib/rate-limit";

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

const GOOD = {
  NODE_ENV: "production",
  SUPABASE_URL: "https://abcdefgh.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-key-for-tests",
  AUTH_SECRET: "a".repeat(64),
  CRON_SECRET: "b".repeat(64),
  INBOX_API_KEY: "c".repeat(64),
  REALTIME_CHANNEL_SECRET: "d".repeat(64),
} as NodeJS.ProcessEnv;

describe("required secrets", () => {
  it("a complete, real-looking setup passes", () => {
    expect(envProblems(GOOD)).toEqual([]);
    expect(() => checkEnvAtStartup(GOOD)).not.toThrow();
  });

  it("refuses missing, placeholder and short secrets in production, without showing their values", () => {
    for (const k of ["AUTH_SECRET", "CRON_SECRET", "INBOX_API_KEY", "REALTIME_CHANNEL_SECRET"]) {
      for (const bad of [undefined, "", "replace-with-a-long-random-string", "generate-with: openssl rand -hex 32", "x".repeat(31)]) {
        const env = { ...GOOD, [k]: bad };
        const problems = envProblems(env);
        expect(problems.join(" "), `${k}=${bad}`).toContain(k);
        expect(() => checkEnvAtStartup(env)).toThrow(k);
        if (bad) expect(problems.join(" ")).not.toContain(bad);
      }
    }
    expect(envProblems({ ...GOOD, SUPABASE_URL: "https://YOUR-PROJECT.supabase.co" }).join(" ")).toContain("SUPABASE_URL");
    expect(envProblems({ ...GOOD, REALTIME_CHANNEL_SECRET: "has spaces ".repeat(5) }).join(" ")).toContain("REALTIME_CHANNEL_SECRET");
  });

  it("the emergency passcode is optional: a short one is ignored with a note, never a refusal to start", () => {
    expect(envProblems(GOOD)).toEqual([]);
    expect(envNotes(GOOD)).toEqual([]);
    // The new name needs 16+ characters.
    expect(envProblems({ ...GOOD, EA_EMERGENCY_PASSCODE: "only-15-chars-x" })).toEqual([]);
    expect(envNotes({ ...GOOD, EA_EMERGENCY_PASSCODE: "only-15-chars-x" }).join(" ")).toContain("EA_EMERGENCY_PASSCODE is ignored");
    expect(emergencyPasscode({ ...GOOD, EA_EMERGENCY_PASSCODE: "only-15-chars-x" })).toBeNull();
    expect(emergencyPasscode({ ...GOOD, EA_EMERGENCY_PASSCODE: "sixteen-chars-ok" })).toBe("sixteen-chars-ok");
    expect(emergencyPasscode({ ...GOOD, EA_EMERGENCY_PASSCODE: "replace-with-something-long" })).toBeNull();
    // The old name keeps its old rule (10+), so existing sites keep working, with a "please rename" note.
    expect(emergencyPasscode({ ...GOOD, EA_PASSCODE: "ten-chars!" })).toBe("ten-chars!");
    expect(envNotes({ ...GOOD, EA_PASSCODE: "ten-chars!" }).join(" ")).toContain("rename EA_PASSCODE to EA_EMERGENCY_PASSCODE");
    expect(envProblems({ ...GOOD, EA_PASSCODE: "short-9ch" })).toEqual([]);
    expect(envNotes({ ...GOOD, EA_PASSCODE: "short-9ch" }).join(" ")).toContain("EA_PASSCODE is ignored");
    // Both set: the new name wins.
    expect(emergencyPasscode({ ...GOOD, EA_PASSCODE: "old-passcode-1", EA_EMERGENCY_PASSCODE: "the-new-one-16-chars" })).toBe("the-new-one-16-chars");
    // Notes never contain the values.
    expect(envNotes({ ...GOOD, EA_PASSCODE: "secret-old-value" }).join(" ")).not.toContain("secret-old-value");
    // The MD's starting passcode (older sites) is still checked as before.
    expect(envProblems({ ...GOOD, BOSS_PASSCODE: "" })).toEqual([]);
    expect(envProblems({ ...GOOD, BOSS_PASSCODE: "short" }).join(" ")).toContain("BOSS_PASSCODE");
  });

  it("development only warns", () => {
    expect(() => checkEnvAtStartup({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).not.toThrow();
  });

  it("a short or placeholder emergency passcode never signs anyone in", () => {
    const saved = { old: process.env.EA_PASSCODE, neu: process.env.EA_EMERGENCY_PASSCODE };
    try {
      for (const v of ["short", "change-me-ea-passcode", "   "]) {
        process.env.EA_PASSCODE = v;
        expect(matchesEnvPasscode(v, "EA_EMERGENCY")).toBe(false);
      }
      process.env.EA_PASSCODE = "Mango River 42";
      expect(matchesEnvPasscode("mango-river-42", "EA_EMERGENCY")).toBe(true);
      delete process.env.EA_PASSCODE;
      for (const v of ["fifteen-chars-x", "replace-with-your-emergency-passcode"]) {
        process.env.EA_EMERGENCY_PASSCODE = v;
        expect(matchesEnvPasscode(v, "EA_EMERGENCY")).toBe(false);
      }
      process.env.EA_EMERGENCY_PASSCODE = "Lantern Harbour Mango 7";
      expect(matchesEnvPasscode("lantern-harbour-mango-7", "EA_EMERGENCY")).toBe(true);
    } finally {
      if (saved.old === undefined) delete process.env.EA_PASSCODE;
      else process.env.EA_PASSCODE = saved.old;
      if (saved.neu === undefined) delete process.env.EA_EMERGENCY_PASSCODE;
      else process.env.EA_EMERGENCY_PASSCODE = saved.neu;
    }
  });

  it("there is no default secret or passcode anywhere in the app code", () => {
    const files = ["lib/env.ts", "lib/passcode.ts", "lib/access.ts", "lib/cron-auth.ts", "lib/live.ts", "app/api/voice-notes/route.ts"];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/process\.env\.[A-Z_]+\s*(\|\||\?\?)\s*(["'`])[^"'`]/); // e.g. process.env.X || "default" (an empty "" is fine)
    }
  });
});

describe("passcodes", () => {
  beforeEach(resetDb);

  it("are hashed with AUTH_SECRET mixed in: the same passcode under a different AUTH_SECRET doesn't match", async () => {
    const hash = await hashPasscode("Blue Harbour 77");
    expect(hash.startsWith("scrypt-p1$")).toBe(true);
    expect(await verifyPasscode("blue-harbour-77", hash)).toBe(true);
    expect(await verifyPasscode("blue-harbour-78", hash)).toBe(false);
    const saved = process.env.AUTH_SECRET;
    try {
      process.env.AUTH_SECRET = "another-auth-secret-0123456789abcdef";
      expect(await verifyPasscode("blue-harbour-77", hash)).toBe(false);
      process.env.AUTH_SECRET = "too-short";
      await expect(hashPasscode("blue-harbour-77")).rejects.toThrow(/AUTH_SECRET/);
    } finally {
      process.env.AUTH_SECRET = saved;
    }
  });

  it("an older unpeppered hash still works once, then is saved again in the new format", async () => {
    const salt = randomBytes(16);
    const key: Buffer = await new Promise((res, rej) => scrypt("old-md-code", salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));
    const legacy = ["scrypt", 16384, 8, 1, salt.toString("base64"), key.toString("base64")].join("$");
    expect(needsRehash(legacy)).toBe(true);
    await sql(`insert into app_passcodes (role, hash) values ('boss', $1)`, [legacy]);
    await signIn("Old MD Code");
    const row = await one<{ hash: string }>(`select hash from app_passcodes where role = 'boss'`);
    expect(row!.hash.startsWith("scrypt-p1$")).toBe(true);
    await signIn("old-md-code"); // and the upgraded one works
    expect(await verifyPasscode("old-md-code", row!.hash)).toBe(true);
  });

  it("new passcodes set in Manage access use the peppered format", async () => {
    await signIn("master-ea-pass");
    const r = await setBossPasscode(null, fd({ passcode: "green-river-2027" }));
    expect(r).toMatchObject({ ok: true });
    const row = await one<{ hash: string }>(`select hash from app_passcodes where role = 'boss'`);
    expect(row!.hash.startsWith("scrypt-p1$")).toBe(true);
    expect(JSON.stringify(await sql(`select * from auth_events`))).not.toContain("master-ea-pass");
  });
});

describe("rate limits", () => {
  beforeEach(resetDb);

  it("count per key and window, and store only a hash of the key", async () => {
    const l = { bucket: "test", limit: 3, windowSeconds: 600 };
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await withinLimit(l, "10.9.9.9"));
    expect(results).toEqual([true, true, true, false, false]);
    expect(await withinLimit(l, "10.9.9.8")).toBe(true); // another address has its own count
    const rows = await sql<{ key_hash: string }>(`select key_hash from rate_limits`);
    expect(JSON.stringify(rows)).not.toContain("10.9.9");
  });

  it("sign-in: too many attempts from one address are refused even with the right passcode", async () => {
    setHeaders({ "x-forwarded-for": "10.7.7.7" });
    for (let i = 0; i < LIMITS.signin.limit; i++) await withinLimit(LIMITS.signin, "10.7.7.7");
    useDevice(undefined);
    await expectRedirect(login(fd({ passcode: "master-ea-pass" })), /\/login\?locked=/);
    expect(currentDevice()).toBeUndefined();
  });

  it("voice-note inbox: refused with 429 before the key is even checked", async () => {
    setHeaders({ "x-forwarded-for": "10.6.6.6" });
    for (let i = 0; i < LIMITS.inbox.limit; i++) await withinLimit(LIMITS.inbox, "10.6.6.6");
    const res = await voiceNote(
      new Request("http://x/api/voice-notes", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.INBOX_API_KEY}`, "x-forwarded-for": "10.6.6.6" },
        body: JSON.stringify({ transcript: "hello" }),
      })
    );
    expect(res.status).toBe(429);
    expect((await one<{ n: number }>(`select count(*)::int as n from voice_notes`))!.n).toBe(0);
  });

  it("calendar feed: guessing links from one address is cut off", async () => {
    const get = () =>
      calendarFeed(new Request("http://x/api/calendar/abc.ics", { headers: { "x-forwarded-for": "10.5.5.5" } }), {
        params: Promise.resolve({ file: "A".repeat(43) + ".ics" }),
      });
    expect((await get()).status).toBe(404);
    for (let i = 0; i < LIMITS.calendar.limit; i++) await withinLimit(LIMITS.calendar, "10.5.5.5");
    expect((await get()).status).toBe(429);
  });
});

describe("database", () => {
  it("every table has row-level security on, with no policies (only the server's service key can read or write)", async () => {
    const off = await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' and not rowsecurity`);
    expect(off.map((t) => t.tablename)).toEqual([]);
    const policies = await sql(`select policyname, tablename from pg_policies where schemaname = 'public'`);
    expect(policies).toEqual([]);
  });

  it("schema.sql grants every table to service_role and never to anon", () => {
    const schema = readFileSync("supabase/schema.sql", "utf8");
    expect(schema).not.toMatch(/grant[^;]*\bto\s+(anon|authenticated|public)\b/i);
  });
});

describe("answers to the browser", () => {
  it("API routes and access actions never send the database's own error text", () => {
    const files = ["app/api/push/subscribe/route.ts", "app/api/export/route.ts", "app/ea/access/actions.ts", "app/api/voice-notes/route.ts"];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/(json\(|new Response\(|message:)[^\n]*error\.message/);
    }
  });
});
