import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  type Guest,
  type Entity,
} from "@/db";

// G07 contract: GET /api/giltza/guests/[slug]/access must expose `domain` and
// `service` per entity (additive fields) without breaking the existing shape.
// No real Home Assistant: global fetch is stubbed to throw/count, and the DB
// ha_url is pinned empty so no HA call can be attempted at all.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const realFetch = globalThis.fetch;
const fetchedUrls: string[] = [];

beforeAll(async () => {
  await setConfig("ha_url", "");
  await setConfig("ha_token", "");
  globalThis.fetch = (async (input: any) => {
    fetchedUrls.push(String(input?.url ?? input ?? ""));
    throw new Error("stub: network disabled in access-contract test");
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  try {
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
  } catch {}
});

async function makeGuest(): Promise<{ guest: Guest; lock: Entity; cover: Entity; key: string }> {
  const lock = await createEntity("Puerta calle", uniq("lock.front"), "lock", "unlock");
  const cover = await createEntity("Portón", uniq("cover.gate"), "cover", "open_cover");
  const guest = await createGuest({
    name: "G07 Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  await grantGuestEntity(guest.slug, lock.id, 5);
  await grantGuestEntity(guest.slug, cover.id);
  const key = `g07-device-${guest.slug}`;
  await registerDevice(guest.slug, key);
  return { guest, lock, cover, key };
}

async function callAccess(slug: string, deviceKey?: string): Promise<{ status: number; body: any }> {
  const { GET } = await import("@/web/pages/api/giltza/guests/[slug]/access");
  const req = new Request(`http://localhost/api/giltza/guests/${slug}/access`, {
    headers: deviceKey ? { "x-device-key": deviceKey } : {},
  });
  const res = (await GET({ params: { slug }, request: req, clientAddress: "127.0.0.1" } as any)) as Response;
  return { status: res.status, body: await res.json() };
}

describe("GET guest access (G07 public contract)", () => {
  test("entities include per-entity domain/service plus all legacy fields", async () => {
    const { guest, lock, cover, key } = await makeGuest();
    try {
      const before = fetchedUrls.length;
      const { status, body } = await callAccess(guest.slug, key);
      expect(status).toBe(200);
      // Simulation guarantee: the stubbed fetch absorbs everything (zero real
      // network) and no call ever actuates a service. A read-only states
      // fetch may be attempted if another suite file left an effective URL.
      for (const url of fetchedUrls.slice(before)) {
        expect(url).not.toContain("/api/services/");
      }

      expect(body.entities).toHaveLength(2);
      const byEntityId = new Map(body.entities.map((e: any) => [e.entity_id, e]));

      const lockEntry = byEntityId.get(lock.entity_id);
      expect(lockEntry).toBeDefined();
      // New G07 fields:
      expect(lockEntry.domain).toBe("lock");
      expect(lockEntry.service).toBe("unlock");
      // Legacy fields unchanged (backwards compatibility for older clients):
      expect(lockEntry.name).toBe("Puerta calle");
      expect(lockEntry.entity_id).toBe(lock.entity_id);
      expect(lockEntry.state).toBe("unknown"); // HA unreachable in test → graceful unknown
      expect(lockEntry.maxUses).toBe(5);
      expect(lockEntry.uses).toBe(0);
      expect(lockEntry.remaining).toBe(5);
      expect(lockEntry.resetPolicy).toBeNull();

      const coverEntry = byEntityId.get(cover.entity_id);
      expect(coverEntry.domain).toBe("cover");
      expect(coverEntry.service).toBe("open_cover");
      expect(coverEntry.maxUses).toBeNull();
      expect(coverEntry.remaining).toBeNull();

      // Top-level legacy shape intact:
      expect(body.guestName).toBe("G07 Guest");
      expect(body.valid).toBe(true);
      expect(body.active).toBe(true);
      expect(body.deviceRegistered).toBe(true);
      expect(body.expiresAt).toBeNull();
      // Non-passkey guest: credential ids stay empty (field only populated
      // in passkey mode; older clients simply ignore it).
      expect(body.passkeyCredentialIds).toEqual([]);
    } finally {
      await deleteGuest(guest.slug);
      await deleteEntity(lock.id);
      await deleteEntity(cover.id);
    }
  });

  test("unbound browser: domain/service still present, state masked unknown", async () => {
    const { guest, lock, cover } = await makeGuest();
    try {
      const { status, body } = await callAccess(guest.slug); // no device key
      expect(status).toBe(200);
      expect(body.deviceRegistered).toBe(false);
      for (const e of body.entities) {
        expect(e.state).toBe("unknown");
        expect(typeof e.domain).toBe("string");
        expect(typeof e.service).toBe("string");
      }
      const domains = body.entities.map((e: any) => e.domain).sort();
      expect(domains).toEqual(["cover", "lock"]);
    } finally {
      await deleteGuest(guest.slug);
      await deleteEntity(lock.id);
      await deleteEntity(cover.id);
    }
  });

  test("unknown slug still 404 guest_not_found", async () => {
    const { status, body } = await callAccess(uniq("no-such-guest"));
    expect(status).toBe(404);
    expect(body.code).toBe("guest_not_found");
  });
});
