import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  getGuestEntities,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";

// B11 acceptance (T11) against SIMULATED HA only (stubbed global fetch with
// actuation delay): two simultaneous opens of the same guest+entity with
// limit 1 must produce EXACTLY ONE /api/services/ call and ONE consumed use
// (the loser waits on the per guest+entity lock, re-reads the grant, and
// fails entity_exhausted BEFORE actuating). Sequential after-state covered.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

let serviceCalls = 0;
let stubEntityId = "";
let stubState = "locked";

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  resetNotifyDedupeForTests();
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/services/notify/")) {
      return new Response("{}", { status: 200 }); // B08 notify: not an actuation
    }
    if (url.includes("/api/services/")) {
      serviceCalls++;
      // Slow simulated HA: without serialization both twins would actuate.
      await new Promise((r) => setTimeout(r, 200));
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
      return new Response(
        JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]),
        { status: 200 },
      );
    }
    return new Response("stub: unexpected call", { status: 404 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  resetNotifyDedupeForTests();
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
  try {
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
  } catch {}
});

describe("concurrent opens with limit 1 (B11)", () => {
  test("Promise.all twins: exactly 1 service call, exactly 1 use consumed", async () => {
    const entity = await createEntity("Puerta B11", uniq("lock.b11"), "lock", "unlock");
    const guest = await createGuest({
      name: "B11 Guest",
      relation: "Visita",
      expiryPreset: "permanent",
      expiresAt: null,
      expiresLabel: "Permanente",
      schedule: null,
      active: 1,
    });
    await grantGuestEntity(guest.slug, entity.id, 1); // limit exactly 1
    const key = `b11-device-${guest.slug}`;
    await registerDevice(guest.slug, key, { label: "Móvil B11" });
    stubEntityId = entity.entity_id;
    stubState = "locked";
    serviceCalls = 0;

    const { POST } = await import("@/web/pages/api/giltza/open");
    const call = (ip: string) => {
      const req = new Request("http://localhost/api/giltza/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: guest.slug, deviceKey: key, entity_id: entity.entity_id }),
      });
      return POST({ request: req, clientAddress: ip } as any) as Promise<Response>;
    };

    try {
      const [r1, r2] = await Promise.all([call(`10.13.${n++}.21`), call(`10.13.${n++}.21`)]);
      const results = await Promise.all(
        [r1, r2].map(async (r) => ({ status: r.status, body: (await r.json()) as any })),
      );

      const winner = results.find((r) => r.status === 200);
      const loser = results.find((r) => r.status === 403);
      expect(winner).toBeDefined();
      expect(loser).toBeDefined();
      expect(winner!.body.success).toBe(true);
      expect(winner!.body.verified).toBe(true);
      expect(loser!.body.code).toBe("entity_exhausted");

      // The race is closed: ONE actuation, ONE counted use.
      expect(serviceCalls).toBe(1);
      const grants = await getGuestEntities(guest.slug);
      expect(grants).toHaveLength(1);
      expect(grants[0].uses).toBe(1);
      expect(grants[0].remaining).toBe(0);

      // Sequential case afterwards: still exhausted, still no actuation.
      const r3 = await call(`10.13.${n++}.21`);
      expect(r3.status).toBe(403);
      expect(((await r3.json()) as any).code).toBe("entity_exhausted");
      expect(serviceCalls).toBe(1);
      expect((await getGuestEntities(guest.slug))[0].uses).toBe(1);
    } finally {
      await deleteGuest(guest.slug);
      await deleteEntity(entity.id);
    }
  }, 15_000);
});
