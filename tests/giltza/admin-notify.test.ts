import { describe, expect, test, beforeAll, beforeEach, afterAll } from "bun:test";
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
import { notifyExpiringSoon, resetNotifyDedupeForTests } from "@/shared/admin-notify";

// B08 acceptance (T8) against SIMULATED HA only (stubbed global fetch):
//  - open success (B05 verified)      -> exactly 1 notify call
//  - relevant failure (ha_error)      -> exactly 1 notify call
//  - captured link (device_not_registered) -> exactly 1 notify call
//  - irrelevant failure (outside_area) -> 0 notify calls
//  - burst of same failure            -> still 1 (dedupe window)
//  - notify stub 500 / hang-timeout   -> opening still succeeds (200)
//  - first device bind                -> exactly 1 notify; re-post same key -> 0 more
//  - expiry soon (24h window)         -> exactly 1; second pass -> 0 (persisted marker)

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

let serviceCalls = 0;
let notifyCalls: Array<{ url: string; body: any }> = [];
let stubEntityId = "";
let stubState = "locked";
let onService: ((url: string) => Response) | null = null;
let onNotify: ((url: string, init: any) => Promise<Response> | Response) | null = null;

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/services/notify/persistent_notification")) {
      notifyCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return onNotify ? await onNotify(url, init) : new Response("{}", { status: 200 });
    }
    if (url.includes("/api/services/")) {
      serviceCalls++;
      return onService ? onService(url) : new Response("{}", { status: 200 });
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

beforeEach(() => {
  resetNotifyDedupeForTests();
  notifyCalls = [];
  serviceCalls = 0;
  onService = null;
  onNotify = null;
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
    await setConfig("notify_domain", "");
    await setConfig("notify_service", "");
  } catch {}
});

interface Setup {
  guest: Guest;
  entity: Entity;
  key: string;
  ip: string;
}

async function makeSetup(opts: { geo?: boolean; register?: boolean; expiresAt?: string | null } = {}): Promise<Setup> {
  const entity = await createEntity("Puerta B08", uniq("lock.b08"), "lock", "unlock");
  const guest = await createGuest({
    name: "B08 Guest",
    relation: "Visita",
    expiryPreset: opts.expiresAt ? "custom" : "permanent",
    expiresAt: opts.expiresAt ?? null,
    expiresLabel: opts.expiresAt ? "Custom" : "Permanente",
    schedule: null,
    active: 1,
    geoLat: opts.geo ? 40.4168 : null,
    geoLng: opts.geo ? -3.7038 : null,
    geoRadiusM: opts.geo ? 500 : null,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `b08-device-${guest.slug}`;
  if (opts.register !== false) {
    await registerDevice(guest.slug, key, { label: "Móvil B08" });
  }
  stubEntityId = entity.entity_id;
  stubState = "locked";
  return { guest, entity: entity as Entity, key, ip: `10.11.${n++}.13` };
}

async function cleanup(s: Setup) {
  await deleteGuest(s.guest.slug);
  await deleteEntity(s.entity.id);
  try {
    await setConfig(`notify_expiry_warned:${s.guest.slug}`, "");
  } catch {}
}

async function callOpen(s: Setup, body: Record<string, unknown> = {}, keyOverride?: string) {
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

describe("admin notifications on open (B08)", () => {
  test("verified success -> exactly 1 notify with verification in message", async () => {
    const s = await makeSetup();
    onService = () => {
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    };
    try {
      const { status, body } = await callOpen(s);
      expect(status).toBe(200);
      expect(body.verified).toBe(true);
      expect(serviceCalls).toBe(1);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].url).toBe(`${STUB_BASE}/api/services/notify/persistent_notification`);
      expect(notifyCalls[0].body.message).toContain(s.entity.entity_id);
      expect(notifyCalls[0].body.message).toContain("verified");
      expect(notifyCalls[0].body.title).toContain("Giltza");
    } finally {
      await cleanup(s);
    }
  });

  test("HA failure 500 -> opening fails generically, exactly 1 notify (ha_error)", async () => {
    const s = await makeSetup();
    onService = () => new Response("boom", { status: 500 });
    try {
      const { status, body } = await callOpen(s);
      expect(status).toBe(500);
      expect(body.code).toBe("ha_error");
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.message).toContain("ha_error");
    } finally {
      await cleanup(s);
    }
  });

  test("captured link (device_not_registered) -> exactly 1 notify", async () => {
    const s = await makeSetup();
    try {
      const { status, body } = await callOpen(s, {}, `foreign-key-${s.guest.slug}`);
      expect(status).toBe(403);
      expect(body.code).toBe("device_not_registered");
      expect(serviceCalls).toBe(0);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.message).toContain("device_not_registered");
    } finally {
      await cleanup(s);
    }
  });

  test("irrelevant failure (outside_area) -> 0 notify calls", async () => {
    const s = await makeSetup({ geo: true });
    try {
      const { status, body } = await callOpen(s, { lat: 41.3874, lng: 2.1686, accuracy: 10 });
      expect(status).toBe(403);
      expect(body.code).toBe("outside_area");
      expect(notifyCalls).toHaveLength(0);
    } finally {
      await cleanup(s);
    }
  });

  test("burst of same failure -> still exactly 1 notify (dedupe)", async () => {
    const s = await makeSetup();
    onService = () => new Response("boom", { status: 500 });
    try {
      for (let i = 0; i < 3; i++) {
        const peer: Setup = { ...s, ip: `10.11.${100 + i}.13` };
        const { status } = await callOpen(peer);
        expect(status).toBe(500);
      }
      expect(serviceCalls).toBe(3);
      expect(notifyCalls).toHaveLength(1);
    } finally {
      await cleanup(s);
    }
  });

  test("notify stub 500 -> opening still succeeds (200 verified)", async () => {
    const s = await makeSetup();
    onService = () => {
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    };
    onNotify = () => new Response("notify down", { status: 500 });
    try {
      const { status, body } = await callOpen(s);
      expect(status).toBe(200);
      expect(body.verified).toBe(true);
      expect(notifyCalls).toHaveLength(1); // attempted once, failure swallowed
    } finally {
      await cleanup(s);
    }
  });

  test("notify stub hangs -> opening still succeeds after the notify cap, not blocked", async () => {
    const s = await makeSetup();
    onService = () => {
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    };
    onNotify = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal as AbortSignal | undefined;
        if (sig) sig.addEventListener("abort", () => reject(new Error("aborted")));
        else reject(new Error("no signal"));
      });
    try {
      const started = Date.now();
      const { status, body } = await callOpen(s);
      const elapsed = Date.now() - started;
      expect(status).toBe(200);
      expect(body.verified).toBe(true);
      expect(notifyCalls).toHaveLength(1);
      expect(elapsed).toBeLessThan(8_000); // notify cap 3s + stub flow; never indefinite
    } finally {
      await cleanup(s);
    }
  }, 15_000);
});

describe("first-bind and expiry-soon notifications (B08)", () => {
  test("first bind -> exactly 1 notify; re-post same key -> 0 more", async () => {
    const s = await makeSetup({ register: false });
    try {
      const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
      const bind = async () => {
        const req = new Request(`http://localhost/api/giltza/guests/${s.guest.slug}/devices`, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "B08 test" },
          body: JSON.stringify({ deviceKey: s.key }),
        });
        return (await POST({ params: { slug: s.guest.slug }, request: req, clientAddress: s.ip } as any)) as Response;
      };
      const first = await bind();
      expect(first.status).toBe(201);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.message).toContain(s.guest.slug);

      const again = await bind();
      expect(again.status).toBe(200);
      expect(notifyCalls).toHaveLength(1); // idempotent re-post never re-notifies
    } finally {
      await cleanup(s);
    }
  });

  test("expiry within 24h -> exactly 1 notify; second pass -> 0 (persisted marker)", async () => {
    const soon = new Date(Date.now() + 12 * 3600_000).toISOString();
    const s = await makeSetup({ expiresAt: soon });
    const far = await makeSetup({ expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString() });
    try {
      const first = await notifyExpiringSoon(new Date());
      expect(first).toBe(1);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.message).toContain(s.guest.slug);

      const second = await notifyExpiringSoon(new Date());
      expect(second).toBe(0);
      expect(notifyCalls).toHaveLength(1);
    } finally {
      await cleanup(s);
      await cleanup(far);
    }
  });
});
