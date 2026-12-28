import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
  } catch {}
});

// T10: one shared schedule validator at save (create core here; PUT and MCP
// in their own files) and fail-closed evaluation. Before T10 an unknown
// mode / malformed time / unparseable date silently granted permanent
// access; now those shapes are rejected at save and denied at evaluation.
describe("validateGuestSchedule + createGuestFromBody (T10)", () => {
  let db: typeof import("@/db");
  let createGuestFromBody: typeof import("@/shared/guest-api").createGuestFromBody;

  beforeAll(async () => {
    db = await import("@/db");
    createGuestFromBody = (await import("@/shared/guest-api")).createGuestFromBody;
  });

  const invalidSchedules: Array<[string, unknown]> = [
    ["unknown mode", { mode: "sometimes", startTime: "09:00", endTime: "18:00" }],
    ["missing mode", { startTime: "09:00", endTime: "18:00" }],
    ["non-string mode", { mode: 1, startTime: "09:00", endTime: "18:00" }],
    ["non-object schedule", "daily"],
    ["array schedule", [{ mode: "daily" }]],
    ["daily hour out of range", { mode: "daily", startTime: "25:00", endTime: "18:00" }],
    ["daily minute out of range", { mode: "daily", startTime: "09:60", endTime: "18:00" }],
    ["daily malformed endTime", { mode: "daily", startTime: "09:00", endTime: "6pm" }],
    ["daily numeric startTime", { mode: "daily", startTime: 900, endTime: "18:00" }],
    ["daily seconds out of range", { mode: "daily", startTime: "09:00:99", endTime: "18:00" }],
    ["daily missing endTime", { mode: "daily", startTime: "09:00" }],
    ["weekdays missing startTime", { mode: "weekdays", endTime: "18:00" }],
    ["custom missing times", { mode: "custom", days: [0] }],
    ["custom missing days", { mode: "custom", startTime: "09:00", endTime: "18:00" }],
    ["custom empty days", { mode: "custom", days: [], startTime: "09:00", endTime: "18:00" }],
    ["custom day above range", { mode: "custom", days: [7], startTime: "09:00", endTime: "18:00" }],
    ["custom day below range", { mode: "custom", days: [-1], startTime: "09:00", endTime: "18:00" }],
    ["custom fractional day", { mode: "custom", days: [1.5], startTime: "09:00", endTime: "18:00" }],
    ["custom string day", { mode: "custom", days: ["mon"], startTime: "09:00", endTime: "18:00" }],
    ["custom non-array days", { mode: "custom", days: "weekdays", startTime: "09:00", endTime: "18:00" }],
    ["once missing startDate", { mode: "once", startTime: "09:00", endTime: "18:00" }],
    ["once impossible month", { mode: "once", startDate: "2026-13-01", startTime: "09:00", endDate: "2026-13-02", endTime: "18:00" }],
    ["once impossible day", { mode: "once", startDate: "2026-02-30", startTime: "09:00", endDate: "2026-03-01", endTime: "18:00" }],
    ["once unparseable startDate", { mode: "once", startDate: "24/12/2026", startTime: "09:00", endTime: "18:00" }],
    ["once unparseable endDate", { mode: "once", startDate: "2026-12-24", startTime: "09:00", endDate: "tomorrow", endTime: "18:00" }],
    ["once end before start (same day)", { mode: "once", startDate: "2026-12-24", startTime: "18:00", endDate: "2026-12-24", endTime: "09:00" }],
    ["once end equals start", { mode: "once", startDate: "2026-12-24", startTime: "09:00", endDate: "2026-12-24", endTime: "09:00" }],
    ["once endDate before startDate", { mode: "once", startDate: "2026-12-24", startTime: "09:00", endDate: "2026-12-23", endTime: "18:00" }],
    ["daily present-but-malformed startDate", { mode: "daily", startDate: "garbage", startTime: "09:00", endTime: "18:00" }],
    ["once present-but-out-of-range days", { mode: "once", startDate: "2026-12-24", startTime: "09:00", endDate: "2026-12-24", endTime: "18:00", days: [9] }],
  ];

  it("rejects every invalid shape at save with 400 invalid_schedule", async () => {
    for (const [label, schedule] of invalidSchedules) {
      const checked = db.validateGuestSchedule(schedule);
      expect(checked.ok, label).toBe(false);

      const res = await createGuestFromBody({ name: `T10 invalid ${label}`, schedule });
      expect(res.ok, label).toBe(false);
      if (!res.ok) {
        expect(res.status, label).toBe(400);
        expect(res.code, label).toBe("invalid_schedule");
        expect(res.error, label).toContain("Invalid schedule");
      }
    }
  });

  const validSchedules: Array<[string, unknown]> = [
    ["null schedule", null],
    ["once full", { mode: "once", startDate: "2026-12-24", startTime: "09:00", endDate: "2026-12-24", endTime: "18:00" }],
    ["once startDate only (whole-day defaults)", { mode: "once", startDate: "2026-12-24" }],
    ["once dates without times (whole days)", { mode: "once", startDate: "2026-12-24", endDate: "2026-12-26" }],
    ["once with empty days array (legacy PUT shape)", { mode: "once", startDate: "2026-12-24", startTime: "09:00", endDate: "2026-12-24", endTime: "18:00", days: [] }],
    ["daily", { mode: "daily", startTime: "09:00", endTime: "18:00" }],
    ["daily overnight", { mode: "daily", startTime: "22:00", endTime: "06:00" }],
    ["weekdays without days (legacy)", { mode: "weekdays", startTime: "09:00", endTime: "18:00" }],
    ["custom unsorted days", { mode: "custom", days: [4, 0], startTime: "09:00", endTime: "18:00" }],
    ["legacy 1-digit hour", { mode: "daily", startTime: "9:00", endTime: "18:00" }],
    ["legacy HH:MM:SS", { mode: "daily", startTime: "09:00:00", endTime: "18:00:00" }],
    ["console recurring payload (dates + days present)", { mode: "daily", startDate: "2026-12-01", endDate: "2026-12-31", startTime: "09:00", endTime: "18:00", days: [0, 1, 2, 3, 4] }],
    ["null fields", { mode: "daily", startDate: null, endDate: null, startTime: "09:00", endTime: "18:00", days: null }],
  ];

  it("accepts valid and legacy-valid shapes at save and stores them unchanged", async () => {
    for (const [label, schedule] of validSchedules) {
      const checked = db.validateGuestSchedule(schedule);
      expect(checked.ok, label).toBe(true);

      const res = await createGuestFromBody({ name: `T10 valid ${label}`, schedule });
      expect(res.ok, label).toBe(true);
      if (res.ok) {
        expect(res.status, label).toBe(201);
        expect(res.body.schedule, label).toEqual(schedule ?? null);
      }
    }
  });
});

describe("isGuestAccessValid / deriveGuestAccessStatus fail closed (T10)", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  const at = (iso: string) => new Date(iso); // local wall time, like existing tests
  const guest = (schedule: unknown) => ({ active: 1, expiresAt: null, schedule } as any);

  it("denies unknown mode, malformed times/dates and bad days instead of granting permanent access", () => {
    const bad: Array<[string, unknown]> = [
      ["unknown mode", { mode: "sometimes", startTime: "00:00", endTime: "23:59" }],
      ["empty object", {}],
      ["daily malformed time", { mode: "daily", startTime: "25:00", endTime: "18:00" }],
      ["daily missing endTime", { mode: "daily", startTime: "09:00" }],
      ["weekdays missing startTime", { mode: "weekdays", endTime: "18:00" }],
      ["custom day out of range", { mode: "custom", days: [7], startTime: "00:00", endTime: "23:59" }],
      ["custom empty days", { mode: "custom", days: [], startTime: "00:00", endTime: "23:59" }],
      ["once unparseable date", { mode: "once", startDate: "not-a-date", startTime: "00:00", endTime: "23:59" }],
      ["once impossible date", { mode: "once", startDate: "2026-02-30", startTime: "09:00", endTime: "18:00" }],
      ["once end <= start", { mode: "once", startDate: "2026-12-24", startTime: "18:00", endDate: "2026-12-24", endTime: "09:00" }],
      ["corrupt JSON string", "{not json"],
      ["JSON primitive string", '"daily"'],
      ["non-object raw schedule", 42],
      ["array schedule", [{ mode: "daily", startTime: "00:00", endTime: "23:59" }]],
    ];
    for (const [label, schedule] of bad) {
      expect(db.isGuestAccessValid(guest(schedule), at("2026-12-24T12:00:00")), label).toBe(false);
      expect(db.deriveGuestAccessStatus(guest(schedule), at("2026-12-24T12:00:00")), label).toBe("fuera_de_horario");
    }
  });

  it("keeps valid schedules evaluating exactly as before (incl. legacy shapes and overnight)", () => {
    const noon = at("2026-12-24T12:00:00");
    // No schedule (permanent) and the legacy falsy raw shapes stay valid.
    expect(db.isGuestAccessValid(guest(null), noon)).toBe(true);
    expect(db.isGuestAccessValid(guest(""), noon)).toBe(true);
    // JSON-string form (GuestLike string path) still parses when valid.
    expect(db.isGuestAccessValid(guest(JSON.stringify({ mode: "daily", startTime: "09:00", endTime: "18:00" })), noon)).toBe(true);
    // Once defaults: whole-day single date, endDate defaults to startDate.
    expect(db.isGuestAccessValid(guest({ mode: "once", startDate: "2026-12-24" }), at("2026-12-24T00:30:00"))).toBe(true);
    expect(db.isGuestAccessValid(guest({ mode: "once", startDate: "2026-12-24" }), at("2026-12-24T23:30:00"))).toBe(true);
    expect(db.isGuestAccessValid(guest({ mode: "once", startDate: "2026-12-24" }), at("2026-12-25T00:30:00"))).toBe(false);
    // Legacy 1-digit hour parses in the once builder too.
    expect(db.isGuestAccessValid(guest({ mode: "once", startDate: "2026-12-24", startTime: "9:00", endDate: "2026-12-24", endTime: "18:00" }), noon)).toBe(true);
    // Overnight recurring window.
    const overnight = guest({ mode: "daily", startTime: "22:00", endTime: "06:00" });
    expect(db.isGuestAccessValid(overnight, at("2026-12-24T23:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(overnight, at("2026-12-24T05:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(overnight, at("2026-12-24T12:00:00"))).toBe(false);
  });

  it("denies already-stored malformed schedules loaded from the DB until fixed", async () => {
    const bogus = await db.createGuest({ name: "T10 stored bogus", schedule: { mode: "sometimes" } as any });
    const storedBogus = (await db.getGuestBySlug(bogus.slug))!;
    expect(db.isGuestAccessValid(storedBogus, at("2026-12-24T12:00:00"))).toBe(false);
    expect(db.deriveGuestAccessStatus(storedBogus, at("2026-12-24T12:00:00"))).toBe("fuera_de_horario");

    // Stored as a JSON string primitive: rowToGuest must not collapse it to
    // "no schedule" — the sentinel keeps evaluation fail-closed.
    const primitive = await db.createGuest({ name: "T10 stored primitive", schedule: "daily" as any });
    const storedPrimitive = (await db.getGuestBySlug(primitive.slug))!;
    expect(storedPrimitive.schedule).toEqual({ mode: "__invalid__" });
    expect(db.isGuestAccessValid(storedPrimitive, at("2026-12-24T12:00:00"))).toBe(false);
  });
});
