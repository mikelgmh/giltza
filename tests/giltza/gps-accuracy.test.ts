import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  getRecentLogs,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";

// A09 (server part) against SIMULATED geo + HA only (stubbed fetch; no real
// HA, no real credentials):
//  - imprecise fix (accuracy over max(1000m, 5*radius)) -> NEW code
//    gps_inaccurate persisted in the audit log + returned to the guest,
//    distinguishable from outside_area; coordinates never leak.
//  - precise + outside -> outside_area (unchanged).
//  - precise + inside  -> opens ( exatamente 1 actuation).
//  - absent accuracy   -> treated sufficient (existing geo policy, kept).
// Geo policy itself is unchanged: only precision vs distance separation.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const CENTER = { lat: 40.4168, lng: -3.7038 };
const FAR = { lat: 41.3874, lng: 2.1686 }; // Barcelona vs Madrid center
const RADIUS = 500; // sufficiency threshold = max(1000, 5*500) = 2500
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
    if (url.includes("/api/services/notify/")) return new Response("{}", { status: 200 });
    if (url.includes("/api/services/")) {
      serviceCalls++;
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
      return new Response(JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]), {
        status: 200,
      });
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

interface Setup {
  slug: string;
  entityIdNum: number;
  entity_id: string;
  key: string;
  ip: string;
}

async function makeSetup(): Promise<Setup> {
  const entity = await createEntity("Puerta A09", uniq("lock.a09"), "lock", "unlock");
  const guest = await createGuest({
    name: "A09 Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
    geoLat: CENTER.lat,
    geoLng: CENTER.lng,
    geoRadiusM: RADIUS,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `a09-device-${guest.slug}`;
  await registerDevice(guest.slug, key, { label: "Móvil A09" });
  stubEntityId = entity.entity_id;
  stubState = "locked";
  return { slug: guest.slug, entityIdNum: entity.id, entity_id: entity.entity_id, key, ip: `10.19.${n++}.41` };
}

async function cleanup(s: Setup) {
  await deleteGuest(s.slug);
  await deleteEntity(s.entityIdNum);
}

async function callOpen(s: Setup, body: Record<string, unknown>) {
  const { POST } = await import("@/web/pages/api/giltza/open");
  const req = new Request("http://localhost/api/giltza/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: s.slug, deviceKey: s.key, entity_id: s.entity_id, ...body }),
  });
  const res = (await POST({ request: req, clientAddress: s.ip } as any)) as Response;
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

async function latestLogFor(s: Setup) {
  const logs = await getRecentLogs(100);
  return logs.find((l) => l.guestSlug === s.slug && l.entityId === s.entity_id);
}

describe("GPS accuracy vs distance separation (A09)", () => {
  test("imprecise fix inside area -> gps_inaccurate persisted + returned, 0 actuations, no coordinates leaked", async () => {
    const s = await makeSetup();
    try {
      const before = serviceCalls;
      const { status, text, body } = await callOpen(s, { ...CENTER, accuracy: 99_999 });
      expect(status).toBe(403);
      expect(body.code).toBe("gps_inaccurate");
      expect(serviceCalls).toBe(before);
      expect(text).not.toContain(String(CENTER.lat));
      expect(text).not.toContain(String(CENTER.lng));

      const row = await latestLogFor(s);
      expect(row!.success).toBe(0);
      expect(row!.errorCode).toBe("gps_inaccurate");
      // log row carries no coordinates either (code only, by design)
      expect(JSON.stringify(row)).not.toContain(String(CENTER.lat));
      expect(JSON.stringify(row)).not.toContain(String(CENTER.lng));
    } finally {
      await cleanup(s);
    }
  });

  test("precise + outside -> outside_area as before", async () => {
    const s = await makeSetup();
    try {
      const before = serviceCalls;
      const { status, body } = await callOpen(s, { ...FAR, accuracy: 10 });
      expect(status).toBe(403);
      expect(body.code).toBe("outside_area");
      expect(serviceCalls).toBe(before);
      expect((await latestLogFor(s))!.errorCode).toBe("outside_area");
    } finally {
      await cleanup(s);
    }
  });

  test("precise + inside -> opens with exactly 1 actuation", async () => {
    const s = await makeSetup();
    try {
      const before = serviceCalls;
      const { status, body } = await callOpen(s, { ...CENTER, accuracy: 10 });
      expect(status).toBe(200);
      expect(body.success).toBe(true);
      expect(serviceCalls).toBe(before + 1);
    } finally {
      await cleanup(s);
    }
  });

  test("absent accuracy -> sufficient by existing policy (inside opens)", async () => {
    const s = await makeSetup();
    try {
      const { status, body } = await callOpen(s, { ...CENTER });
      expect(status).toBe(200);
      expect(body.success).toBe(true);
    } finally {
      await cleanup(s);
    }
  });

  test("threshold boundary: accuracy == max(1000, 5*radius) suffices, +1 does not", async () => {
    const s1 = await makeSetup();
    try {
      const ok = await callOpen(s1, { ...CENTER, accuracy: 2500 });
      expect(ok.status).toBe(200);
    } finally {
      await cleanup(s1);
    }
    const s2 = await makeSetup();
    try {
      const bad = await callOpen(s2, { ...CENTER, accuracy: 2501 });
      expect(bad.status).toBe(403);
      expect(bad.body.code).toBe("gps_inaccurate");
      expect((await latestLogFor(s2))!.errorCode).toBe("gps_inaccurate");
    } finally {
      await cleanup(s2);
    }
  });
});
