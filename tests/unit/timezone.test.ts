// The office's time zone (NEXT_PUBLIC_TIME_ZONE): local wall times ⇄ real moments, in zones with and without
// daylight saving, half-hour offsets and the far side of the date line; and the database's "is that time past?" check.
import { beforeEach, describe, expect, it } from "vitest";
import { makeTask, one, resetDb } from "../support/helpers";
import { DEFAULT_TIME_ZONE, localMidnightUtc, localMoment, localParts, resolveTimeZone, todayLocal, zoneOffsetMs } from "@/lib/dates";

const iso = (d: Date) => d.toISOString();

describe("time zone setting", () => {
  it("defaults to Africa/Lagos and accepts IANA names", () => {
    expect(DEFAULT_TIME_ZONE).toBe("Africa/Lagos");
    expect(resolveTimeZone(undefined)).toBe("Africa/Lagos");
    expect(resolveTimeZone("  ")).toBe("Africa/Lagos");
    expect(resolveTimeZone("Europe/London")).toBe("Europe/London");
  });
  it("refuses a name that isn't a time zone, with a clear message", () => {
    expect(() => resolveTimeZone("Lagos time")).toThrow(/NEXT_PUBLIC_TIME_ZONE "Lagos time" is not a time zone name/);
  });
});

describe("fixed-offset zones", () => {
  it("Lagos (UTC+1 all year)", () => {
    const z = "Africa/Lagos";
    expect(iso(localMoment("2027-07-01", "09:30", z))).toBe("2027-07-01T08:30:00.000Z");
    expect(iso(localMoment("2027-01-01", "00:00", z))).toBe("2026-12-31T23:00:00.000Z");
    expect(localParts(new Date("2026-12-31T23:30:00Z"), z)).toEqual({ date: "2027-01-01", time: "00:30" });
    expect(todayLocal(new Date("2026-12-31T23:30:00Z"), z)).toBe("2027-01-01");
    expect(localMidnightUtc("2027-01-01", z)).toBe("2026-12-31T23:00:00.000Z");
  });
  it("Kolkata (UTC+5:30)", () => {
    const z = "Asia/Kolkata";
    expect(iso(localMoment("2027-05-10", "10:00", z))).toBe("2027-05-10T04:30:00.000Z");
    expect(localParts(new Date("2027-05-10T18:45:00Z"), z)).toEqual({ date: "2027-05-11", time: "00:15" });
  });
  it("Auckland is already tomorrow (UTC+13 in December)", () => {
    const z = "Pacific/Auckland";
    expect(todayLocal(new Date("2026-12-21T12:00:00Z"), z)).toBe("2026-12-22");
    expect(localMidnightUtc("2026-12-22", z)).toBe("2026-12-21T11:00:00.000Z");
  });
});

describe("daylight saving", () => {
  it("London: winter UTC+0, summer UTC+1", () => {
    const z = "Europe/London";
    expect(iso(localMoment("2027-01-15", "09:00", z))).toBe("2027-01-15T09:00:00.000Z");
    expect(iso(localMoment("2027-07-15", "09:00", z))).toBe("2027-07-15T08:00:00.000Z");
    expect(zoneOffsetMs(new Date("2027-07-15T12:00:00Z"), z)).toBe(3600_000);
  });

  it("New York, clocks go forward (14 Mar 2027, 02:00 → 03:00): the skipped time moves forward by the gap", () => {
    const z = "America/New_York";
    expect(iso(localMoment("2027-03-14", "01:30", z))).toBe("2027-03-14T06:30:00.000Z"); // EST, UTC-5
    expect(iso(localMoment("2027-03-14", "02:30", z))).toBe("2027-03-14T07:30:00.000Z"); // doesn't exist: shown as 03:30
    expect(localParts(localMoment("2027-03-14", "02:30", z), z).time).toBe("03:30");
    expect(iso(localMoment("2027-03-14", "03:30", z))).toBe("2027-03-14T07:30:00.000Z"); // EDT, UTC-4
    // A day with only 23 hours still starts at local midnight.
    expect(localMidnightUtc("2027-03-14", z)).toBe("2027-03-14T05:00:00.000Z");
    expect(localMidnightUtc("2027-03-15", z)).toBe("2027-03-15T04:00:00.000Z");
  });

  it("New York, clocks go back (7 Nov 2027, 02:00 → 01:00): a time that happens twice is the first one", () => {
    const z = "America/New_York";
    expect(iso(localMoment("2027-11-07", "01:30", z))).toBe("2027-11-07T05:30:00.000Z"); // first 01:30 (EDT)
    expect(localParts(new Date("2027-11-07T06:30:00Z"), z)).toEqual({ date: "2027-11-07", time: "01:30" }); // second 01:30 (EST)
    expect(iso(localMoment("2027-11-07", "09:00", z))).toBe("2027-11-07T14:00:00.000Z");
  });

  it("round trip: every half hour across a whole year in London stays the same local time (outside the gap)", () => {
    const z = "Europe/London";
    for (let t = Date.parse("2027-01-01T00:00:00Z"); t < Date.parse("2028-01-01T00:00:00Z"); t += 30 * 60_000) {
      const p = localParts(new Date(t), z);
      const back = localMoment(p.date, p.time, z);
      expect(localParts(back, z)).toEqual(p);
    }
  });
});

describe("the database uses the office's time zone", () => {
  beforeEach(resetDb);
  // 14 Mar 2027 13:00 UTC = 09:00 in New York (daylight saving has just started) = 14:00 in Lagos.
  const now = "2027-03-14T13:00:00Z";
  async function move(zone: string, toTime: string) {
    const id = await makeTask({ title: "Supplier review", due_date: "2027-03-14", due_time: "16:00" });
    const r = await one<{ r: { ok: boolean; error?: string } }>(
      `select md_move_item('followup', $1, '2027-03-14', $2::time, null, 'ea', null, null, $3::timestamptz, '2027-03-14', $4) as r`,
      [id, toTime, now, zone]
    );
    return r!.r;
  }
  it("10:00 is still ahead in New York, so the move is allowed", async () => {
    expect(await move("America/New_York", "10:00")).toMatchObject({ ok: true });
  });
  it("10:00 has already passed in Lagos, so the same move is refused", async () => {
    expect(await move("Africa/Lagos", "10:00")).toMatchObject({ ok: false, error: "in_past" });
  });
  it("08:30 has passed in New York", async () => {
    expect(await move("America/New_York", "08:30")).toMatchObject({ ok: false, error: "in_past" });
  });
});
