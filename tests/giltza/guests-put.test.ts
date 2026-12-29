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

type Cookies = { get: (name: string) => { value: string } | undefined };

async function adminCookies(): Promise<Cookies> {
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

async function putGuest(slug: string, body: unknown, cookies: Cookies) {
  const { PUT } = await import("@/web/pages/api/giltza/guests/[slug]");
  const request = new Request(`http://localhost/api/giltza/guests/${slug}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = (await PUT({ request, cookies, params: { slug } } as any)) as Response;
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, body: parsed };
}

describe("PUT /api/giltza/guests/[slug]", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;

  beforeAll(async () => {
    db = await import("@/db");
    cookies = await adminCookies();
  });

  it("updates name, relation and entities", async () => {
    const guest = await db.createGuest({ name: "Original", relation: "Visita" });
    const doorA = await db.createEntity("Door A", "lock.put_door_a", "lock", "open");
    const doorB = await db.createEntity("Door B", "lock.put_door_b", "lock", "open");
    await db.grantGuestEntity(guest.slug, doorA.id);

    const { status, body } = await putGuest(
      guest.slug,
      { name: "Actualizado", relation: "Familia", entityIds: [doorA.id, doorB.id] },
      cookies,
    );
    expect(status).toBe(200);
    expect(body.name).toBe("Actualizado");
    expect(body.relation).toBe("Familia");
    expect(body.entities.map((e: any) => e.id).sort()).toEqual([doorA.id, doorB.id].sort());
    expect(body.valid).toBe(true);

    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.name).toBe("Actualizado");
    expect(stored.relation).toBe("Familia");
  });

  it("recalculates expires_at when the preset changes", async () => {
    const guest = await db.createGuest({ name: "Preset Change" });
    expect(guest.expiresAt).toBeNull();

    const to24h = await putGuest(guest.slug, { expiryPreset: "24h" }, cookies);
    expect(to24h.status).toBe(200);
    expect(to24h.body.expiryPreset).toBe("24h");
    expect(to24h.body.expiresAt).toBeString();
    expect(to24h.body.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    const back = await putGuest(guest.slug, { expiryPreset: "permanent" }, cookies);
    expect(back.status).toBe(200);
    expect(back.body.expiryPreset).toBe("permanent");
    expect(back.body.expiresAt).toBeNull();
  });

  it("stores the schedule only with the custom preset", async () => {
    const guest = await db.createGuest({ name: "Schedule Change" });
    const schedule = { mode: "once", startDate: "2030-12-24", startTime: "09:00", endDate: "2030-12-24", endTime: "18:00", days: [] as number[] };

    const custom = await putGuest(
      guest.slug,
      { expiryPreset: "custom", expiresAt: "2030-12-24 18:00:00", schedule },
      cookies,
    );
    expect(custom.status).toBe(200);
    expect(custom.body.expiryPreset).toBe("custom");
    expect(custom.body.expiresAt).toBe("2030-12-24 18:00:00");
    expect(custom.body.schedule).toMatchObject({ mode: "once" });

    const plain = await putGuest(guest.slug, { expiryPreset: "24h" }, cookies);
    expect(plain.status).toBe(200);
    expect(plain.body.schedule).toBeNull();
  });

  it("rejects invalid schedules with 400 invalid_schedule and stores nothing (T10)", async () => {
    const guest = await db.createGuest({ name: "Schedule Invalid" });
    const good = { mode: "daily", startTime: "09:00", endTime: "18:00" };
    const ok = await putGuest(guest.slug, { expiryPreset: "custom", expiresAt: "2030-12-24 18:00:00", schedule: good }, cookies);
    expect(ok.status).toBe(200);
    expect(ok.body.schedule).toMatchObject({ mode: "daily" });

    const invalid: Array<[string, unknown]> = [
      ["unknown mode", { mode: "sometimes", startTime: "09:00", endTime: "18:00" }],
      ["malformed time", { mode: "daily", startTime: "25:00", endTime: "18:00" }],
      ["missing endTime", { mode: "daily", startTime: "09:00" }],
      ["once end <= start", { mode: "once", startDate: "2030-12-24", startTime: "18:00", endDate: "2030-12-24", endTime: "09:00" }],
      ["once unparseable date", { mode: "once", startDate: "2026-02-30", startTime: "09:00", endTime: "18:00" }],
      ["custom day out of range", { mode: "custom", days: [7], startTime: "09:00", endTime: "18:00" }],
      ["custom empty days", { mode: "custom", days: [], startTime: "09:00", endTime: "18:00" }],
      ["non-object schedule", "daily"],
    ];
    for (const [label, schedule] of invalid) {
      const { status, body } = await putGuest(guest.slug, { schedule }, cookies);
      expect(status, label).toBe(400);
      expect(body.code, label).toBe("invalid_schedule");
      expect(body.error, label).toContain("Invalid schedule");
      // The previously stored valid schedule is untouched by the rejection.
      expect((await db.getGuestBySlug(guest.slug))!.schedule, label).toMatchObject({ mode: "daily" });
    }
  });

  it("accepts an overnight recurring schedule via PUT (T10)", async () => {
    const guest = await db.createGuest({ name: "Schedule Overnight" });
    const schedule = { mode: "daily", startTime: "22:00", endTime: "06:00" };
    const { status, body } = await putGuest(
      guest.slug,
      { expiryPreset: "custom", expiresAt: "2030-12-24 06:00:00", schedule },
      cookies,
    );
    expect(status).toBe(200);
    expect(body.schedule).toMatchObject({ mode: "daily", startTime: "22:00", endTime: "06:00" });
  });

  it("round-trips approvalNotifyServices (plural list, legacy singular, clearing)", async () => {
    const guest = await db.createGuest({ name: "Approval Notify", requireApproval: true });

    // Plural list wins and is deduped/normalized.
    const plural = await putGuest(
      guest.slug,
      {
        requireApproval: true,
        approvalNotifyServices: ["Notify/MOBILE_APP_Phone", "notify/mobile_app_tablet", "notify/mobile_app_phone"],
      },
      cookies,
    );
    expect(plural.status).toBe(200);
    expect(plural.body.approvalNotifyServices).toEqual(["notify/mobile_app_phone", "notify/mobile_app_tablet"]);
    expect(plural.body.approvalNotifyService).toBe("notify/mobile_app_phone");
    expect((await db.getGuestBySlug(guest.slug))!.approvalNotifyServices).toEqual([
      "notify/mobile_app_phone",
      "notify/mobile_app_tablet",
    ]);

    // Legacy singular string still works and reads back as a one-element list.
    const legacy = await putGuest(guest.slug, { approvalNotifyService: "notify/mobile_app_phone" }, cookies);
    expect(legacy.status).toBe(200);
    expect(legacy.body.approvalNotifyServices).toEqual(["notify/mobile_app_phone"]);

    // Empty list clears the per-access choice (global default fallback).
    const cleared = await putGuest(guest.slug, { approvalNotifyServices: [] }, cookies);
    expect(cleared.status).toBe(200);
    expect(cleared.body.approvalNotifyServices).toEqual([]);
    expect(cleared.body.approvalNotifyService).toBeNull();
    expect(cleared.body.requireApproval).toBe(true);

    // Turning approval off clears the whole list even with a list in the same PUT.
    await putGuest(guest.slug, { approvalNotifyServices: ["notify/mobile_app_phone"] }, cookies);
    const off = await putGuest(
      guest.slug,
      { requireApproval: false, approvalNotifyServices: ["notify/mobile_app_phone"] },
      cookies,
    );
    expect(off.status).toBe(200);
    expect(off.body.approvalNotifyServices).toEqual([]);
    expect((await db.getGuestBySlug(guest.slug))!.approvalNotifyServices).toEqual([]);
  });

  it("rejects invalid approval notify targets with 400 and stores nothing", async () => {
    const guest = await db.createGuest({ name: "Approval Invalid", requireApproval: true });
    await putGuest(guest.slug, { approvalNotifyServices: ["notify/mobile_app_phone"] }, cookies);

    const badInputs: Array<[string, unknown]> = [
      ["malformed entry", { approvalNotifyServices: ["mobile_app_phone"] }],
      ["empty entry", { approvalNotifyServices: ["notify/mobile_app_tablet", ""] }],
      ["non-string entry", { approvalNotifyServices: [42] }],
      [
        "over the cap of 10",
        { approvalNotifyServices: Array.from({ length: 11 }, (_, i) => `notify/mobile_app_${i}`) },
      ],
      ["legacy malformed", { approvalNotifyService: "no-slash-here" }],
    ];
    for (const [label, body] of badInputs) {
      const { status, body: resp } = await putGuest(guest.slug, body, cookies);
      expect(status, label).toBe(400);
      expect(resp.code, label).toBe("invalid_body");
      expect((await db.getGuestBySlug(guest.slug))!.approvalNotifyServices, label).toEqual(["notify/mobile_app_phone"]);
    }
  });

  it("returns 404 for an unknown slug", async () => {
    const { status, body } = await putGuest("no-existe-0000", { name: "Nadie" }, cookies);
    expect(status).toBe(404);
    expect(body.code).toBe("guest_not_found");
  });

  it("returns 400 for an invalid body", async () => {
    const guest = await db.createGuest({ name: "Invalid Body" });
    for (const bad of [{}, { name: "   " }, { expiryPreset: "forever" }, { entityIds: ["x"] }, { active: "yes" }]) {
      const { status, body } = await putGuest(guest.slug, bad, cookies);
      expect(status).toBe(400);
      expect(body.code).toBe("invalid_body");
    }
  });

  it("keeps the edited guest valid per isGuestAccessValid", async () => {
    const guest = await db.createGuest({
      name: "Still Valid",
      expiresAt: "2030-01-01 00:00:00",
      expiresLabel: "En 24 horas",
      expiryPreset: "24h",
    });
    const { status, body } = await putGuest(guest.slug, { name: "Still Valid Edited" }, cookies);
    expect(status).toBe(200);
    expect(body.valid).toBe(true);
    expect(db.isGuestAccessValid(body, new Date("2026-06-15T12:00:00"))).toBe(true);
    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(db.isGuestAccessValid(stored, new Date("2026-06-15T12:00:00"))).toBe(true);
  });
});
