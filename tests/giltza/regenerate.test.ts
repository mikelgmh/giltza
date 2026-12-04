import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;
process.env.ADMIN_ID = "999999";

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
  const { createSession } = await import("@/shared/auth");
  const { SESSION_SECRET, ADMIN_ID } = await import("@/env");
  const token = createSession(ADMIN_ID, SESSION_SECRET);
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

const noCookies: Cookies = { get: () => undefined };

async function regenPost(slug: string, cookies: Cookies) {
  const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/regenerate");
  const request = new Request(`http://localhost/api/giltza/guests/${slug}/regenerate`, { method: "POST" });
  const res = (await POST({ request, cookies, params: { slug } } as any)) as Response;
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, body: parsed };
}

describe("regenerateGuestSlug (db)", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
  });

  it("moves grants and bindings to a new slug; the old slug is gone", async () => {
    const guest = await db.createGuest({ name: "Regen Test" });
    const doorA = await db.createEntity("Regen Door A", "lock.regen_door_a", "lock", "open");
    const doorB = await db.createEntity("Regen Door B", "lock.regen_door_b", "lock", "open");
    await db.grantGuestEntity(guest.slug, doorA.id);
    await db.grantGuestEntity(guest.slug, doorB.id);
    await db.registerDevice(guest.slug, "regen-device-key-1");
    await db.logGuestAccess({ guestSlug: guest.slug, entityId: doorA.entity_id, success: true, ip: "10.0.0.9" });

    const rotated = await db.regenerateGuestSlug(guest.slug);
    expect(rotated).not.toBeNull();
    expect(rotated!.slug).not.toBe(guest.slug);
    expect(rotated!.name).toBe("Regen Test");
    expect(rotated!.updatedAt).toBeString();

    // Old slug no longer resolves…
    expect(await db.getGuestBySlug(guest.slug)).toBeNull();
    expect(await db.getGuestEntities(guest.slug)).toEqual([]);

    // …grants moved to the new one…
    const ents = await db.getGuestEntities(rotated!.slug);
    expect(ents.map((e) => e.id).sort()).toEqual([doorA.id, doorB.id].sort());

    // …but bindings are dropped on purpose: the browser key lives under the
    // old slug, so a moved binding could never match again. The new link
    // binds once on its first visit instead.
    expect(await db.countGuestDevices(rotated!.slug)).toBe(0);
    expect(await db.isDeviceRegistered(rotated!.slug, "regen-device-key-1")).toBe(false);
    expect(await db.countGuestDevices(guest.slug)).toBe(0);

    // The audit history stays on the old slug on purpose.
    const logs = await db.getRecentLogs(50);
    expect(logs.some((l) => l.guestSlug === guest.slug)).toBe(true);
    expect(logs.some((l) => l.guestSlug === rotated!.slug)).toBe(false);
  });

  it("returns null for an unknown slug", async () => {
    expect(await db.regenerateGuestSlug("no-existe-0000")).toBeNull();
  });

  it("mints unique slugs", async () => {
    const guest = await db.createGuest({ name: "Unique Regen" });
    const first = await db.regenerateGuestSlug(guest.slug);
    const second = await db.regenerateGuestSlug(first!.slug);
    expect(new Set([guest.slug, first!.slug, second!.slug]).size).toBe(3);
  });
});

describe("POST /api/giltza/guests/[slug]/regenerate", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;

  beforeAll(async () => {
    db = await import("@/db");
    cookies = await adminCookies();
  });

  it("rotates the link, keeps grants, drops bindings and returns the full guest", async () => {
    const guest = await db.createGuest({ name: "API Regen" });
    const door = await db.createEntity("API Regen Door", "lock.api_regen_door", "lock", "open");
    await db.grantGuestEntity(guest.slug, door.id);
    await db.registerDevice(guest.slug, "api-regen-key");

    const { status, body } = await regenPost(guest.slug, cookies);
    expect(status).toBe(200);
    expect(body.slug).not.toBe(guest.slug);
    expect(body.name).toBe("API Regen");
    expect(body.valid).toBe(true);
    expect(body.entities.map((e: any) => e.id)).toEqual([door.id]);
    expect(await db.getGuestBySlug(guest.slug)).toBeNull();
    // Fresh link = fresh first bind.
    expect(await db.countGuestDevices(body.slug)).toBe(0);
    expect(await db.isDeviceRegistered(body.slug, "api-regen-key")).toBe(false);
  });

  it("returns 404 for an unknown slug", async () => {
    const { status, body } = await regenPost("no-existe-0000", cookies);
    expect(status).toBe(404);
    expect(body.code).toBe("guest_not_found");
  });

  it("rejects unauthenticated requests with 403", async () => {
    const guest = await db.createGuest({ name: "API Regen Auth" });
    const { status } = await regenPost(guest.slug, noCookies);
    expect(status).toBe(403);
    // Not rotated.
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();
  });
});
