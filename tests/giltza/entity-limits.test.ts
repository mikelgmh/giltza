import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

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

describe("entity use limits", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("validates entityLimits (integer >= 1 or null)", async () => {
    expect(db.validateEntityLimits(undefined).ok).toBe(true);
    expect(db.validateEntityLimits({ "3": 2, "4": null }).ok).toBe(true);
    expect(db.validateEntityLimits({ "3": 0 }).ok).toBe(false);
    expect(db.validateEntityLimits({ "3": -1 }).ok).toBe(false);
    expect(db.validateEntityLimits({ "3": 1.5 }).ok).toBe(false);
    expect(db.validateEntityLimits({ "3": "2" }).ok).toBe(false);
    expect(db.validateEntityLimits({ abc: 2 }).ok).toBe(false);
    expect(db.validateEntityLimits([1, 2]).ok).toBe(false);
  });

  it("stores maxUses/uses and exposes remaining", async () => {
    const guest = await db.createGuest({ name: "Limits Guest" });
    const door = await db.createEntity("Door L", "lock.limits_door", "lock", "open");
    await db.setGuestEntities(guest.slug, [{ entityId: door.id, maxUses: 2 }]);

    let grants = await db.getGuestEntities(guest.slug);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.maxUses).toBe(2);
    expect(grants[0]!.uses).toBe(0);
    expect(grants[0]!.remaining).toBe(2);
    expect(db.isGrantExhausted({ maxUses: 2, uses: 0 })).toBe(false);

    await db.incrementGuestEntityUses(guest.slug, door.id);
    await db.incrementGuestEntityUses(guest.slug, door.id);
    grants = await db.getGuestEntities(guest.slug);
    expect(grants[0]!.uses).toBe(2);
    expect(grants[0]!.remaining).toBe(0);
    expect(db.isGrantExhausted({ maxUses: 2, uses: 2 })).toBe(true);
    expect(db.isGrantExhausted({ maxUses: null, uses: 99 })).toBe(false);
  });

  it("preserves uses on edit, resets only removed grants", async () => {    const guest = await db.createGuest({ name: "Preserve Uses" });
    const doorA = await db.createEntity("Door PA", "lock.preserve_a", "lock", "open");
    const doorB = await db.createEntity("Door PB", "lock.preserve_b", "lock", "open");
    await db.setGuestEntities(guest.slug, [
      { entityId: doorA.id, maxUses: 5 },
      { entityId: doorB.id, maxUses: null },
    ]);
    await db.incrementGuestEntityUses(guest.slug, doorA.id);

    // Edit keeping A (new limit) — uses must survive.
    await db.setGuestEntities(guest.slug, [
      { entityId: doorA.id, maxUses: 10 },
    ]);
    let grants = await db.getGuestEntities(guest.slug);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.id).toBe(doorA.id);
    expect(grants[0]!.uses).toBe(1);
    expect(grants[0]!.maxUses).toBe(10);
    expect(grants[0]!.remaining).toBe(9);

    // Re-granting a removed entity starts from 0.
    await db.setGuestEntities(guest.slug, [{ entityId: doorB.id, maxUses: null }]);
    grants = await db.getGuestEntities(guest.slug);
    expect(grants[0]!.uses).toBe(0);
  });

  it("consumeGuestEntityUse is atomic: capped at max, missing/exhausted reported (M10)", async () => {
    const guest = await db.createGuest({ name: "Consume Guest" });
    const door = await db.createEntity("Door C", "lock.consume_door", "lock", "open");
    await db.setGuestEntities(guest.slug, [{ entityId: door.id, maxUses: 1 }]);

    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("ok");
    // Limit reached: further consumes report exhausted and never overshoot.
    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("exhausted");
    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("exhausted");
    const grants = await db.getGuestEntities(guest.slug);
    expect(grants[0]!.uses).toBe(1);

    expect(await db.consumeGuestEntityUse(guest.slug, 999999)).toBe("missing");
  });
});
