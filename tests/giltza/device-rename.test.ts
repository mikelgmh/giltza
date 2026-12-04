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

async function putDevice(id: number | string, body: unknown, cookies: Cookies) {
  const { PUT } = await import("@/web/pages/api/giltza/devices/[id]");
  const request = new Request(`http://localhost/api/giltza/devices/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = (await PUT({ request, cookies, params: { id: String(id) } } as any)) as Response;
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, body: parsed };
}

describe("PUT /api/giltza/devices/[id] (rename)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;

  beforeAll(async () => {
    db = await import("@/db");
    cookies = await adminCookies();
  });

  it("renames the device (display name only) and persists it", async () => {
    const device = await db.createEntity("Old Name", "lock.rename_me", "lock", "open");
    const { status, body } = await putDevice(device.id, { name: "Puerta principal" }, cookies);
    expect(status).toBe(200);
    expect(body.name).toBe("Puerta principal");
    expect(body.entity_id).toBe("lock.rename_me");

    const stored = await db.getEntity(device.id);
    expect(stored!.name).toBe("Puerta principal");
    // The Home Assistant entity_id is untouched.
    expect(stored!.entity_id).toBe("lock.rename_me");
  });

  it("trims the new name", async () => {
    const device = await db.createEntity("Trim Me", "lock.trim_me", "lock", "open");
    const { status, body } = await putDevice(device.id, { name: "  Recibidor  " }, cookies);
    expect(status).toBe(200);
    expect(body.name).toBe("Recibidor");
  });

  it("returns 404 for an unknown device", async () => {
    const { status, body } = await putDevice(987654321, { name: "Nadie" }, cookies);
    expect(status).toBe(404);
    expect(body.code).toBe("not_found");
  });

  it("returns 400 for a missing or empty name", async () => {
    const device = await db.createEntity("Bad Rename", "lock.bad_rename", "lock", "open");
    for (const bad of [{}, { name: "" }, { name: "   " }, { name: 123 }]) {
      const { status, body } = await putDevice(device.id, bad, cookies);
      expect(status).toBe(400);
      expect(body.code).toBe("invalid_body");
    }
    // Untouched.
    expect((await db.getEntity(device.id))!.name).toBe("Bad Rename");
  });

  it("rejects unauthenticated requests with 403", async () => {
    const device = await db.createEntity("Auth Rename", "lock.auth_rename", "lock", "open");
    const { status } = await putDevice(device.id, { name: "Hacked" }, noCookies);
    expect(status).toBe(403);
    expect((await db.getEntity(device.id))!.name).toBe("Auth Rename");
  });
});
