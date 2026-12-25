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
  getGuestEntities,
  type Guest,
  type Entity,
} from "@/db";

// B01 acceptance (T1): forcing outside-area, exhausted limit, captured link
// (unregistered device) and HA failure must persist distinguishable motive
// codes + the device label in the activity log; successes keep registering
// as before plus the new fields.
//
// HARD RULE: the ONLY Home Assistant here is the stubbed global fetch below.
// No real HA URL/token is used; service calls are counted and asserted.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };
const serviceCalls: string[] = [];
let haResponder: (url: string) => Response = () => new Response("{}", { status: 200 });

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    // B08 admin notifications ride /api/services/notify/... — simulate them
    // separately so serviceCalls below counts ACTUATIONS only.
    if (url.includes("/api/services/notify/")) {
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/services/")) {
      serviceCalls.push(url);
      return haResponder(url);
    }
    return new Response("stub: unexpected non-service call", { status: 404 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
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
  guest: Guest;
  entity: Entity;
  key: string;
  ip: string;
}

async function makeSetup(opts: {
  label?: string | null;
  maxUses?: number | null;
  geo?: { lat: number; lng: number; radiusM: number } | null;
  register?: boolean;
}): Promise<Setup> {
  const entity = await createEntity("Puerta audit", uniq("lock.audit"), "lock", "unlock");
  const guest = await createGuest({
    name: "Audit Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
    geoLat: opts.geo?.lat ?? null,
    geoLng: opts.geo?.lng ?? null,
    geoRadiusM: opts.geo?.radiusM ?? null,
  });
  await grantGuestEntity(guest.slug, entity.id, opts.maxUses ?? null);
  const key = `audit-device-${guest.slug}`;
  if (opts.register !== false) {
    await registerDevice(guest.slug, key, { label: opts.label ?? null });
  }
  return { guest, entity, key, ip: `10.0.${n++}.7` };
}

async function cleanup(s: Setup) {
  await deleteGuest(s.guest.slug);
  await deleteEntity(s.entity.id);
}

async function callOpen(s: Setup, body: Record<string, unknown>, keyOverride?: string) {
  const { POST } = await import("@/web/pages/api/giltza/open");
  const req = new Request("http://localhost/api/giltza/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: s.guest.slug,
      deviceKey: keyOverride ?? s.key,
      entity_id: s.entity.entity_id,
      ...body,
    }),
  });
  const res = (await POST({ request: req, clientAddress: s.ip } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

async function latestLogFor(s: Setup) {
  const logs = await getRecentLogs(100);
  return logs.find((l) => l.guestSlug === s.guest.slug && l.entityId === s.entity.entity_id);
}

describe("POST /api/giltza/open audit motive + device label (B01)", () => {
  test("outside_area: motive code + label persisted, HA never called", async () => {
    const s = await makeSetup({
      label: "Móvil de Ana",
      geo: { lat: 40.4168, lng: -3.7038, radiusM: 500 },
    });
    try {
      const before = serviceCalls.length;
      // Barcelona coords vs Madrid center → outside the allowed area.
      const { status, body } = await callOpen(s, { lat: 41.3874, lng: 2.1686, accuracy: 10 });
      expect(status).toBe(403);
      expect(body.code).toBe("outside_area");
      expect(serviceCalls.length).toBe(before);

      const row = await latestLogFor(s);
      expect(row).toBeDefined();
      expect(row!.success).toBe(0);
      expect(row!.errorCode).toBe("outside_area");
      expect(row!.deviceLabel).toBe("Móvil de Ana");
    } finally {
      await cleanup(s);
    }
  });

  test("entity_exhausted: limit motive persisted, HA never called", async () => {
    const s = await makeSetup({ label: "Móvil de Ana", maxUses: 0 });
    try {
      const before = serviceCalls.length;
      const { status, body } = await callOpen(s, {});
      expect(status).toBe(403);
      expect(body.code).toBe("entity_exhausted");
      expect(serviceCalls.length).toBe(before);

      const row = await latestLogFor(s);
      expect(row!.success).toBe(0);
      expect(row!.errorCode).toBe("entity_exhausted");
      expect(row!.deviceLabel).toBe("Móvil de Ana");
    } finally {
      await cleanup(s);
    }
  });

  test("device_not_registered (captured link): motive persisted, label null, HA never called", async () => {
    const s = await makeSetup({ label: "Móvil de Ana" });
    try {
      const before = serviceCalls.length;
      const { status, body } = await callOpen(s, {}, `someone-elses-key-${s.guest.slug}`);
      expect(status).toBe(403);
      expect(body.code).toBe("device_not_registered");
      expect(serviceCalls.length).toBe(before);

      const row = await latestLogFor(s);
      expect(row!.success).toBe(0);
      expect(row!.errorCode).toBe("device_not_registered");
      expect(row!.deviceLabel).toBeNull();
    } finally {
      await cleanup(s);
    }
  });

  test("HA failure (simulated): ha_error persisted with label, one stub service call", async () => {
    const s = await makeSetup({ label: "Móvil de Ana" });
    haResponder = () => new Response("internal stub error", { status: 500 });
    try {
      const before = serviceCalls.length;
      const { status, body } = await callOpen(s, {});
      expect(status).toBe(500);
      expect(body.code).toBe("ha_error");
      expect(serviceCalls.length).toBe(before + 1);
      expect(serviceCalls[serviceCalls.length - 1]).toBe(`${STUB_BASE}/api/services/lock/unlock`);

      const row = await latestLogFor(s);
      expect(row!.success).toBe(0);
      expect(row!.errorCode).toBe("ha_error");
      expect(row!.deviceLabel).toBe("Móvil de Ana");
    } finally {
      haResponder = () => new Response("{}", { status: 200 });
      await cleanup(s);
    }
  });

  test("success (simulated HA 200): registers as before plus errorCode ok + label, use consumed", async () => {
    const s = await makeSetup({ label: "Móvil de Ana", maxUses: 3 });
    haResponder = () => new Response("{}", { status: 200 });
    try {
      const { status, body } = await callOpen(s, {});
      expect(status).toBe(200);
      expect(body.success).toBe(true);

      const row = await latestLogFor(s);
      expect(row!.success).toBe(1);
      // B05: this stub's /api/states 404s, so no prior state can be captured
      // and the accepted action degrades to ok_unverified (never simulated).
      expect(row!.errorCode).toBe("ok_unverified");
      expect(row!.deviceLabel).toBe("Móvil de Ana");

      const grants = await getGuestEntities(s.guest.slug);
      expect(grants).toHaveLength(1);
      expect(grants[0].uses).toBe(1);
      expect(grants[0].remaining).toBe(2);
    } finally {
      await cleanup(s);
    }
  });

  test("unlabelled device: success still logs, deviceLabel null", async () => {
    const s = await makeSetup({ label: null });
    haResponder = () => new Response("{}", { status: 200 });
    try {
      const { status } = await callOpen(s, {});
      expect(status).toBe(200);
      const row = await latestLogFor(s);
      expect(row!.success).toBe(1);
      expect(row!.errorCode).toBe("ok_unverified"); // B05 degradation, see above
      expect(row!.deviceLabel).toBeNull();
    } finally {
      await cleanup(s);
    }
  });
});
