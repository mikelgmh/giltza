import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { createEntity, deleteEntity, setConfig } from "@/db";
import { DOMAIN_SERVICE_MAP } from "@/shared/ha-client";

// B09: discovery contract against a stubbed /api/states (no network, no real
// HA). Every DOMAIN_SERVICE_MAP domain must appear among candidates, the
// additive total/domainCounts must square exactly with the returned list,
// already-linked entities stay excluded, and foreign domains never appear.
// Area grouping is out of scope (not present in /api/states) — see endpoint
// comment; nothing about areas is invented here.

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };
let cookies: { get: (name: string) => { value: string } | undefined };
let linkedLockId = -1;
let statesResponder: () => Response;

const s = (entity_id: string, state = "off", friendly?: string) => ({
  entity_id,
  state,
  attributes: friendly ? { friendly_name: friendly } : {},
});

const ALL_STATES = [
  s("lock.front", "locked", "Front"),
  s("lock.back", "unlocked", "Back"),
  s("lock.already_linked", "locked", "Linked"),
  s("cover.garage", "closed", "Garage"),
  s("switch.kitchen", "off", "Kitchen"),
  s("button.gate", "off", "Gate"),
  s("scene.movie", "scenic", "Movie"),
  s("automation.welcome", "on", "Welcome"),
  s("input_boolean.guest_mode", "off", "Guest mode"),
  s("script.movie_night", "off", "Movie night"), // B10
  s("valve.garden", "closed", "Garden"), // B10
  s("input_button.doorbell", "unknown", "Doorbell"), // B10
  s("sensor.temperature", "21", "Temp"), // not discoverable
  s("light.living", "off", "Living"), // not discoverable
];

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  cookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };
  const linked = await createEntity("Linked lock", "lock.already_linked", "lock", "unlock");
  linkedLockId = linked.id;
  statesResponder = () => new Response(JSON.stringify(ALL_STATES), { status: 200 });
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/states")) return statesResponder();
    return new Response("stub: unexpected call", { status: 404 });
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
  if (linkedLockId > 0) await deleteEntity(linkedLockId);
});

async function callDiscover() {
  const { GET } = await import("@/web/pages/api/giltza/devices/discover");
  const req = new Request("http://localhost/api/giltza/devices/discover");
  const res = (await GET({ request: req, cookies, clientAddress: "127.0.0.1" } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

describe("GET /api/giltza/devices/discover (B09 contract)", () => {
  test("all map domains appear (7 originals + B10 script/valve/input_button); totals square", async () => {
    const { status, body } = await callDiscover();
    expect(status).toBe(200);
    expect(body.haReachable).toBe(true);

    const domains = new Set(Object.keys(DOMAIN_SERVICE_MAP));
    expect(domains.size).toBeGreaterThanOrEqual(7);
    const present = new Set(body.candidates.map((c: any) => c.domain));
    for (const d of domains) {
      expect(present.has(d), `missing domain ${d}`).toBe(true);
    }
    expect(present.has("sensor")).toBe(false);
    expect(present.has("light")).toBe(false);

    // already-linked entity excluded from list AND counts
    expect(body.candidates.map((c: any) => c.entity_id)).not.toContain("lock.already_linked");

    // counts square with the returned list
    expect(body.total).toBe(body.candidates.length);
    const recomputed: Record<string, number> = {};
    for (const c of body.candidates) recomputed[c.domain] = (recomputed[c.domain] ?? 0) + 1;
    expect(body.domainCounts).toEqual(recomputed);
    expect(body.domainCounts.lock).toBe(2); // front + back (linked excluded)

    // every candidate carries domain + the map service (filter basis for UI)
    for (const c of body.candidates) {
      expect(c.service).toBe(DOMAIN_SERVICE_MAP[c.domain]);
    }
    // locks first (existing ordering preserved)
    expect(body.candidates[0].domain).toBe("lock");
  });

  test("unreachable HA -> empty list with zeroed additive fields (shape preserved)", async () => {
    statesResponder = () => new Response("nope", { status: 401 });
    try {
      const { status, body } = await callDiscover();
      expect(status).toBe(200);
      expect(body).toEqual({ candidates: [], haReachable: false, total: 0, domainCounts: {} });
    } finally {
      statesResponder = () => new Response(JSON.stringify(ALL_STATES), { status: 200 });
    }
  });

  test("unauthenticated -> 403", async () => {
    const { GET } = await import("@/web/pages/api/giltza/devices/discover");
    const res = (await GET({
      request: new Request("http://localhost/api/giltza/devices/discover"),
      cookies: { get: () => undefined },
      clientAddress: "127.0.0.1",
    } as any)) as Response;
    expect(res.status).toBe(403);
  });
});
