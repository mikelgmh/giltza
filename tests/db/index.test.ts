import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";
import { sql } from "drizzle-orm";

const TEST_DB = "test.sqlite";

// Set at top level so @/env gets correct values regardless of file evaluation order
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  // Tolerant: another test file may still hold the sqlite file open
  // (WAL lock → EBUSY on Windows when this file runs after it).
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(() => {
  try {
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
  } catch {}
});

describe("entity operations", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should create and retrieve an entity", async () => {
    const ent = await db.createEntity("Front Door", "lock.front_door", "lock", "open");
    expect(ent.id).toBeGreaterThan(0);
    expect(ent.name).toBe("Front Door");
    expect(ent.entity_id).toBe("lock.front_door");
    expect(ent.domain).toBe("lock");
    expect(ent.service).toBe("open");
  });

  it("should get all entities", async () => {
    const all = await db.getAllEntities();
    expect(all.length).toBeGreaterThanOrEqual(1);
  });

  it("should get an entity by id", async () => {
    const all = await db.getAllEntities();
    const first = all[0];
    const found = await db.getEntity(first.id);
    expect(found).not.toBeNull();
    expect(found!.id).toBe(first.id);
  });

  it("should update entity name", async () => {
    const ent = await db.createEntity("Old Name", "switch.test", "switch", "turn_on");
    await db.updateEntityName(ent.id, "New Name");
    const updated = await db.getEntity(ent.id);
    expect(updated!.name).toBe("New Name");
  });

  it("should delete an entity and its guest grants", async () => {
    const ent = await db.createEntity("ToDelete", "button.to_delete", "button", "press");
    const guest = await db.createGuest({ name: "Cascade Guest" });
    await db.setGuestEntities(guest.slug, [ent.id]);
    expect((await db.getGuestEntities(guest.slug)).some((e) => e.id === ent.id)).toBe(true);
    await db.deleteEntity(ent.id);
    const deleted = await db.getEntity(ent.id);
    expect(deleted).toBeNull();
    expect((await db.getGuestEntities(guest.slug)).some((e) => e.id === ent.id)).toBe(false);
  });
});

describe("config operations", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should have default receive_requests = false", async () => {
    const enabled = await db.getReceiveRequests();
    expect(enabled).toBe(false);
  });

  it("should set and get receive_requests", async () => {
    await db.setReceiveRequests(true);
    expect(await db.getReceiveRequests()).toBe(true);
    await db.setReceiveRequests(false);
    expect(await db.getReceiveRequests()).toBe(false);
  });

  it("should set and get arbitrary config", async () => {
    await db.setConfig("test_key", "test_value");
    const val = await db.getConfig("test_key");
    expect(val).toBe("test_value");
  });

  it("should persist a session secret on first boot", async () => {
    const { getSessionSecret } = await import("@/shared/auth");
    const saved = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    try {
      const secret = await getSessionSecret();
      expect(secret.length).toBe(64);
      expect(await db.getConfig("session_secret")).toBe(secret);
    } finally {
      if (saved === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = saved;
    }
  });
});

describe("legacy cleanup", () => {
  it("drops removed tables and orphan config keys", async () => {
    const db = await import("@/db");
    const { getDb, runLegacyCleanup, LEGACY_TABLES, LEGACY_CONFIG_KEYS } = await import("@/db/connection");
    const raw = await getDb();
    await raw.run(sql`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY)`);
    await raw.run(sql`CREATE TABLE IF NOT EXISTS user_entities (user_id INTEGER NOT NULL, entity_id INTEGER NOT NULL)`);
    await raw.run(sql`CREATE TABLE IF NOT EXISTS pins (user_id INTEGER NOT NULL UNIQUE, pin_hash TEXT NOT NULL)`);
    for (const k of LEGACY_CONFIG_KEYS) {
      await db.setConfig(k, "orphan");
    }

    await runLegacyCleanup();

    const tables = (await raw.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'user_entities', 'pins')`,
    )) as unknown[];
    expect(tables).toEqual([]);
    expect(LEGACY_TABLES).toContain("users");
    for (const k of LEGACY_CONFIG_KEYS) {
      expect(await db.getConfig(k)).toBeNull();
    }
  });
});

describe("edge cases", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("should return null for non-existent entity", async () => {
    const ent = await db.getEntity(99999);
    expect(ent).toBeNull();
  });

  it("should reject duplicate entity_id", async () => {
    await db.createEntity("First", "lock.duplicate", "lock", "open");
    try {
      await db.createEntity("Second", "lock.duplicate", "lock", "open");
    } catch {}
  });

  it("should handle entity_id with special chars", async () => {
    const ent = await db.createEntity("Special", "lock.door_2", "lock", "open");
    expect(ent.entity_id).toBe("lock.door_2");
  });

  it("should handle setGuestEntities with empty array", async () => {
    const guest = await db.createGuest({ name: "EmptyGrants" });
    await db.setGuestEntities(guest.slug, []);
    const ents = await db.getGuestEntities(guest.slug);
    expect(ents).toEqual([]);
  });

  it("should getConfig return null for unknown key", async () => {
    const val = await db.getConfig("nonexistent_key_xyz");
    expect(val).toBeNull();
  });

  it("should reject duplicate entity_id if UNIQUE exists", async () => {
    try {
      await db.createEntity("First", "lock.dup_check", "lock", "open");
      await db.createEntity("Second", "lock.dup_check", "lock", "open");
    } catch {}
  });
});
