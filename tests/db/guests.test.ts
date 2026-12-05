import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (the connection is a process-wide
// singleton and the provider/URL are fixed by the first file that loads
// @/env). Like tests/db/index.test.ts, start from a clean file and release
// the connection at the end so later files can recreate it (closeDb avoids
// the EBUSY unlink on Windows when this file runs before index.test.ts).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  // Tolerant: a previous file in the same `bun test` process may still hold
  // the sqlite file open (WAL lock → EBUSY on Windows).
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

describe("guest crud", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should create a guest with a URL-safe slug", async () => {
    const guest = await db.createGuest({ name: "Tía María" });
    expect(guest.slug).toMatch(/^[a-z0-9-]+$/);
    expect(guest.slug.startsWith("tia-maria-")).toBe(true);
    // Readable prefix + 128 bits of CSPRNG entropy (32 lowercase hex chars).
    expect(guest.slug.length).toBe("tia-maria-".length + 32);
    expect(guest.name).toBe("Tía María");
    expect(guest.relation).toBe("Visita");
    expect(guest.expiresAt).toBeNull();
    expect(guest.expiresLabel).toBe("Permanente");
    expect(guest.schedule).toBeNull();
    expect(guest.active).toBe(1);
  });

  it("should normalize ñ and special chars in the slug", async () => {
    const guest = await db.createGuest({ name: "José Ñoño! ¿Qué tal?" });
    expect(guest.slug.startsWith("jose-nono-que-tal-")).toBe(true);
    expect(guest.slug).toMatch(/^[a-z0-9-]+$/);
  });

  it("should get a guest by slug and list guests", async () => {
    const created = await db.createGuest({ name: "List Test", relation: "Familia" });
    const found = await db.getGuestBySlug(created.slug);
    expect(found).not.toBeNull();
    expect(found!.slug).toBe(created.slug);
    expect(found!.relation).toBe("Familia");
    const all = await db.listGuests();
    expect(all.some((g) => g.slug === created.slug)).toBe(true);
  });

  it("should return null for an unknown slug", async () => {
    expect(await db.getGuestBySlug("no-existe-0000")).toBeNull();
  });

  it("should generate unique high-entropy slugs for the same name", async () => {
    const a = await db.createGuest({ name: "Duplicado" });
    const b = await db.createGuest({ name: "Duplicado" });
    expect(a.slug).not.toBe(b.slug);
    // 128 bits of entropy each: suffixes must differ in full.
    expect(a.slug.split("-").at(-1)).not.toBe(b.slug.split("-").at(-1));
    expect(a.slug.split("-").at(-1)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("should activate/deactivate and delete a guest", async () => {
    const guest = await db.createGuest({ name: "Toggle Test" });
    await db.setGuestActive(guest.slug, false);
    expect((await db.getGuestBySlug(guest.slug))!.active).toBe(0);
    await db.setGuestActive(guest.slug, true);
    expect((await db.getGuestBySlug(guest.slug))!.active).toBe(1);
    await db.deleteGuest(guest.slug);
    expect(await db.getGuestBySlug(guest.slug)).toBeNull();
  });
});

describe("guest entities", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should grant, list (with join) and revoke entities", async () => {
    const guest = await db.createGuest({ name: "Entity Test" });
    const ent = await db.createEntity("Guest Door", "lock.guest_door_a", "lock", "open");
    await db.grantGuestEntity(guest.slug, ent.id);
    await db.grantGuestEntity(guest.slug, ent.id); // idempotent
    const ents = await db.getGuestEntities(guest.slug);
    expect(ents.filter((e) => e.id === ent.id).length).toBe(1);
    expect(ents[0]).toMatchObject({
      id: ent.id,
      name: "Guest Door",
      entityId: "lock.guest_door_a",
      domain: "lock",
      service: "open",
    });
    await db.revokeGuestEntity(guest.slug, ent.id);
    const after = await db.getGuestEntities(guest.slug);
    expect(after.some((e) => e.id === ent.id)).toBe(false);
  });
});

describe("guest devices", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should register a device storing only the SHA-256 hash", async () => {
    const guest = await db.createGuest({ name: "Device Test" });
    const key = "device-key-abc-123";
    const stored = await db.registerDevice(guest.slug, key, "iPhone");
    const expectedHash = createHash("sha256").update(key).digest("hex");
    expect(stored.deviceHash).toBe(expectedHash);
    expect(stored.deviceHash).not.toContain(key);
    expect(stored.label).toBe("iPhone");
    expect(await db.isDeviceRegistered(guest.slug, key)).toBe(true);
    expect(await db.isDeviceRegistered(guest.slug, "wrong-key")).toBe(false);
  });

  it("should scope device registration per guest", async () => {
    const g1 = await db.createGuest({ name: "Device Scope A" });
    const g2 = await db.createGuest({ name: "Device Scope B" });
    await db.registerDevice(g1.slug, "shared-key");
    expect(await db.isDeviceRegistered(g1.slug, "shared-key")).toBe(true);
    expect(await db.isDeviceRegistered(g2.slug, "shared-key")).toBe(false);
  });

  it("should expose the hash helper matching SHA-256", async () => {
    const db2 = await import("@/db");
    expect(db2.hashDeviceKey("hola")).toBe(createHash("sha256").update("hola").digest("hex"));
  });
});

describe("guest access validity", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("permanent guest (no expiry, no schedule) is valid; inactive is not", async () => {
    const guest = await db.createGuest({ name: "Permanent Test" });
    expect(db.isGuestAccessValid(guest, new Date("2026-06-15T12:00:00"))).toBe(true);
    await db.setGuestActive(guest.slug, false);
    const off = (await db.getGuestBySlug(guest.slug))!;
    expect(db.isGuestAccessValid(off, new Date("2026-06-15T12:00:00"))).toBe(false);
  });

  it("should respect expires_at", async () => {
    const future = await db.createGuest({ name: "Future Test", expiresAt: "2030-01-01 00:00:00" });
    expect(db.isGuestAccessValid(future, new Date("2026-06-15T12:00:00"))).toBe(true);
    const past = await db.createGuest({ name: "Past Test", expiresAt: "2020-01-01 00:00:00" });
    expect(db.isGuestAccessValid(past, new Date("2026-06-15T12:00:00"))).toBe(false);
  });

  it("mode 'once' allows access only inside [start, end]", async () => {
    const guest = await db.createGuest({
      name: "Once Test",
      schedule: { mode: "once", startDate: "2026-12-07", startTime: "09:00", endDate: "2026-12-08", endTime: "18:00" },
    });
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T10:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-06T10:00:00"))).toBe(false);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-09T10:00:00"))).toBe(false);
  });

  it("mode 'daily' allows access only inside the time window", async () => {
    const guest = await db.createGuest({
      name: "Daily Test",
      schedule: { mode: "daily", startTime: "09:00", endTime: "18:00" },
    });
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T10:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T20:00:00"))).toBe(false);
  });

  it("mode 'weekdays' allows Mon–Fri within hours only", async () => {
    const guest = await db.createGuest({
      name: "Weekdays Test",
      schedule: { mode: "weekdays", startTime: "09:00", endTime: "18:00" },
    });
    // 2026-12-07 is a Monday, 2026-12-12 is a Saturday
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T10:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-12T10:00:00"))).toBe(false);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T20:00:00"))).toBe(false);
  });

  it("mode 'custom' checks days (0 = Monday) plus hours", async () => {
    const guest = await db.createGuest({
      name: "Custom Test",
      schedule: { mode: "custom", days: [0, 2], startTime: "09:00", endTime: "18:00" },
    });
    // Monday 2026-12-07 (day 0) → ok; Tuesday 2026-12-08 (day 1) → no
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T10:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-08T10:00:00"))).toBe(false);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-07T20:00:00"))).toBe(false);
    expect(db.isGuestAccessValid(guest, new Date("2026-12-09T10:00:00"))).toBe(true); // Wednesday = day 2
  });
});

describe("guest expiry preset", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should persist the expiry preset and return it on reads", async () => {
    const guest = await db.createGuest({
      name: "Preset Test",
      expiresAt: "2026-06-16 12:00:00",
      expiresLabel: "En 24 horas",
      expiryPreset: "24h",
    });
    expect(guest.expiryPreset).toBe("24h");
    const found = (await db.getGuestBySlug(guest.slug))!;
    expect(found.expiryPreset).toBe("24h");
    expect(found.expiresLabel).toBe("En 24 horas");
  });

  it("should default to null preset for legacy-style creates", async () => {
    const guest = await db.createGuest({ name: "Legacy Preset Test" });
    expect(guest.expiryPreset).toBeNull();
  });
});

describe("guest access log", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should log access with guest_slug", async () => {
    const guest = await db.createGuest({ name: "Log Test" });
    const ent = await db.createEntity("Guest Log Door", "lock.guest_log_door", "lock", "open");
    await db.logGuestAccess({ guestSlug: guest.slug, entityId: ent.entity_id, success: true, ip: "10.0.0.1" });
    const logs = await db.getRecentLogs(50);
    const match = logs.find((l) => l.guestSlug === guest.slug && l.entityId === ent.entity_id);
    expect(match).toBeDefined();
    expect(match!.success).toBe(1);
    expect(match!.ip).toBe("10.0.0.1");
  });
});
