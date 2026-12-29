import { describe, expect, test, beforeAll, beforeEach, afterAll } from "bun:test";
import {
  createGuest,
  getGuestBySlug,
  updateGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  createApiToken,
  getGuestEntities,
  type Guest,
  type Entity,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";

// Approval mode against SIMULATED HA only (stubbed global fetch):
//  - flag persistence + notify-service clearing on toggle-off
//  - create validations (approval_not_required, device, geo), no actuation
//  - dedupe: second tap returns the same pending request, one notification
//  - polling token auth (wrong token 401)
//  - approve (console + write token) executes exactly once through /open path
//  - double approve idempotent; deny terminal; expired approve rejected
//  - read-scope token callback rejected (403 forbidden_scope)
//  - direct /open on an approval guest refuses (409 approval_required)
//  - notification payload: actions/tag only for mobile_app targets

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

let serviceCalls = 0;
let notifyCalls: Array<{ url: string; body: any }> = [];
let notifyFailFor: string | null = null;
let stubEntityId = "";
let stubState = "locked";

type Cookies = { get: (name: string) => { value: string } | undefined };
let adminCookies: Cookies;

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  adminCookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/services/notify/")) {
      notifyCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (notifyFailFor && url.includes(notifyFailFor)) return new Response("notify down", { status: 500 });
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/services/")) {
      serviceCalls++;
      stubState = stubState === "locked" ? "unlocked" : stubState;
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
      return new Response(JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]), { status: 200 });
    }
    return new Response("stub: unexpected call", { status: 404 });
  }) as typeof fetch;
});

beforeEach(() => {
  resetNotifyDedupeForTests();
  notifyCalls = [];
  notifyFailFor = null;
  serviceCalls = 0;
  stubState = "locked";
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

async function makeSetup(opts: { approval?: boolean; geo?: boolean; notifyService?: string | null; notifyServices?: string[]; register?: boolean } = {}): Promise<Setup> {
  const entity = await createEntity("Puerta APR", uniq("lock.apr"), "lock", "unlock");
  const guest = await createGuest({
    name: "APR Guest",
    expiryPreset: "permanent",
    active: 1,
    requireApproval: opts.approval !== false,
    approvalNotifyServices: opts.notifyServices,
    approvalNotifyService: opts.notifyServices ? undefined : (opts.notifyService ?? null),
    geoLat: opts.geo ? 40.4168 : null,
    geoLng: opts.geo ? -3.7038 : null,
    geoRadiusM: opts.geo ? 500 : null,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `apr-device-${guest.slug}`;
  if (opts.register !== false) await registerDevice(guest.slug, key, { label: "Móvil APR" });
  stubEntityId = entity.entity_id;
  return { guest, entity: entity as Entity, key, ip: `10.21.${n++}.7` };
}

async function cleanup(s: Setup) {
  await deleteGuest(s.guest.slug);
  await deleteEntity(s.entity.id);
}

async function callCreate(s: Setup, body: Record<string, unknown> = {}, keyOverride?: string) {
  const { POST } = await import("@/web/pages/api/giltza/open-requests");
  const req = new Request("http://localhost/api/giltza/open-requests", {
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

async function callStatus(id: number, token: string, ip: string) {
  const { GET } = await import("@/web/pages/api/giltza/open-requests/[id]");
  const req = new Request(`http://localhost/api/giltza/open-requests/${id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const res = (await GET({ request: req, params: { id: String(id) }, clientAddress: ip } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

async function callDecide(s: Setup, id: number, verb: "approve" | "deny", opts: { cookies?: Cookies; bearer?: string } = {}) {
  const mod = await import(`@/web/pages/api/giltza/open-requests/[id]/${verb}`);
  const req = new Request(`http://localhost/api/giltza/open-requests/${id}/${verb}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
    },
    body: "{}",
  });
  const res = (await mod.POST({
    request: req,
    cookies: opts.cookies ?? { get: () => undefined },
    params: { id: String(id) },
    clientAddress: s.ip,
  } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

describe("approval flag persistence", () => {
  test("create stores flag + service; toggling off clears the stored service", async () => {
    const s = await makeSetup({ approval: true, notifyService: "notify/mobile_app_phone" });
    try {
      const loaded = await getGuestBySlug(s.guest.slug);
      expect(loaded?.requireApproval).toBe(true);
      expect(loaded?.approvalNotifyService).toBe("notify/mobile_app_phone");
      // Legacy single stored value reads back as a one-element list.
      expect(loaded?.approvalNotifyServices).toEqual(["notify/mobile_app_phone"]);
      await updateGuest(s.guest.slug, { requireApproval: false });
      const off = await getGuestBySlug(s.guest.slug);
      expect(off?.requireApproval).toBe(false);
      expect(off?.approvalNotifyService).toBeNull();
      expect(off?.approvalNotifyServices).toEqual([]);
    } finally {
      await cleanup(s);
    }
  });

  test("create stores a LIST of notify services; legacy singular alias is the first entry; update round-trips and off clears all", async () => {
    const s = await makeSetup({
      approval: true,
      notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet", "notify/mobile_app_phone"],
    });
    try {
      const loaded = await getGuestBySlug(s.guest.slug);
      expect(loaded?.approvalNotifyServices).toEqual(["notify/mobile_app_phone", "notify/mobile_app_tablet"]);
      expect(loaded?.approvalNotifyService).toBe("notify/mobile_app_phone");
      await updateGuest(s.guest.slug, { approvalNotifyServices: ["notify/mobile_app_tablet"] });
      const updated = await getGuestBySlug(s.guest.slug);
      expect(updated?.approvalNotifyServices).toEqual(["notify/mobile_app_tablet"]);
      expect(updated?.approvalNotifyService).toBe("notify/mobile_app_tablet");
      // Legacy singular update still works and reads back as a one-element list.
      await updateGuest(s.guest.slug, { approvalNotifyService: "notify/mobile_app_phone" });
      const legacy = await getGuestBySlug(s.guest.slug);
      expect(legacy?.approvalNotifyServices).toEqual(["notify/mobile_app_phone"]);
      await updateGuest(s.guest.slug, { requireApproval: false, approvalNotifyServices: ["notify/mobile_app_tablet"] });
      const off = await getGuestBySlug(s.guest.slug);
      expect(off?.approvalNotifyServices).toEqual([]);
      expect(off?.approvalNotifyService).toBeNull();
    } finally {
      await cleanup(s);
    }
  });
});

describe("request creation", () => {
  test("202 pending with polling token, no HA actuation, mobile payload carries tag+actions", async () => {
    const s = await makeSetup({ notifyService: "notify/mobile_app_phone" });
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(created.body.status).toBe("pending");
      expect(typeof created.body.pollingToken).toBe("string");
      expect(created.body.pollingToken.length).toBeGreaterThan(20);
      expect(serviceCalls).toBe(0);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].url).toBe(`${STUB_BASE}/api/services/notify/mobile_app_phone`);
      expect(notifyCalls[0].body.data.tag).toBe(String(created.body.id));
      expect(notifyCalls[0].body.data.actions).toEqual([
        { action: "giltza_approve_open", title: "Approve" },
        { action: "giltza_deny_open", title: "Deny" },
      ]);
      // The stored row keeps only the token hash (checked via status auth below).
      const wrong = await callStatus(created.body.id, "not-the-token", s.ip);
      expect(wrong.status).toBe(401);
      const right = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(right.status).toBe(200);
      expect(right.body.status).toBe("pending");
      expect(right.body.result).toBeNull();
    } finally {
      await cleanup(s);
    }
  });

  test("persistent_notification target: no actions, message carries console deep link", async () => {
    const s = await makeSetup({ notifyService: null });
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(notifyCalls[0].url).toContain("/api/services/notify/persistent_notification");
      expect(notifyCalls[0].body.data).toBeUndefined();
      expect(notifyCalls[0].body.message).toContain(`#${created.body.id})`);
      expect(notifyCalls[0].body.message).toContain("seguridad");
    } finally {
      await cleanup(s);
    }
  });

  test("fan-out: one actionable notification per selected target, same tag/actions on every device", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(notifyCalls).toHaveLength(2);
      expect(notifyCalls.map((c) => c.url).sort()).toEqual([
        `${STUB_BASE}/api/services/notify/mobile_app_phone`,
        `${STUB_BASE}/api/services/notify/mobile_app_tablet`,
      ]);
      for (const call of notifyCalls) {
        expect(call.body.data.tag).toBe(String(created.body.id));
        expect(call.body.data.actions).toEqual([
          { action: "giltza_approve_open", title: "Approve" },
          { action: "giltza_deny_open", title: "Deny" },
        ]);
      }
      expect(serviceCalls).toBe(0);
      // The stored request snapshot carries every selected target.
      const { getOpenRequestById } = await import("@/db/open-requests");
      const stored = await getOpenRequestById(created.body.id);
      expect(stored?.notifyServices).toEqual(["notify/mobile_app_phone", "notify/mobile_app_tablet"]);
    } finally {
      await cleanup(s);
    }
  });

  test("fan-out failure isolation: one failing target neither blocks request creation nor the other notification", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    notifyFailFor = "mobile_app_phone";
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(created.body.status).toBe("pending");
      // Both targets were attempted; the healthy one accepted.
      expect(notifyCalls).toHaveLength(2);
      expect(notifyCalls.some((c) => c.url.includes("mobile_app_tablet"))).toBe(true);
      const status = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(status.status).toBe(200);
      expect(status.body.status).toBe("pending");
    } finally {
      await cleanup(s);
    }
  });

  test("notifyApprovalRequest dedupe is per target: distinct devices are never suppressed by each other", async () => {
    const { notifyApprovalRequest } = await import("@/shared/admin-notify");
    const info = {
      requestId: 9_876_543,
      slug: "fanout-guest",
      guestName: "Fanout",
      entityId: "lock.fanout",
      deviceLabel: null,
      serviceOverrides: ["notify/mobile_app_phone", "notify/mobile_app_tablet"],
      consoleUrl: "https://giltza.example",
    };
    expect(await notifyApprovalRequest(info)).toBe(true);
    expect(notifyCalls).toHaveLength(2);
    // Same request + same targets inside the window: nothing re-sent.
    expect(await notifyApprovalRequest(info)).toBe(false);
    expect(notifyCalls).toHaveLength(2);
    // A new target for the same request is NOT suppressed by the others.
    expect(
      await notifyApprovalRequest({ ...info, serviceOverrides: ["notify/mobile_app_extra"] }),
    ).toBe(true);
    expect(notifyCalls).toHaveLength(3);
    expect(notifyCalls[2].url).toContain("mobile_app_extra");
  });

  test("repeat tap dedupes: same id, no token re-issued, still one notification", async () => {
    const s = await makeSetup({});
    try {
      const first = await callCreate(s);
      const second = await callCreate(s);
      expect(second.status).toBe(202);
      expect(second.body.id).toBe(first.body.id);
      expect(second.body.deduped).toBe(true);
      expect(second.body.pollingToken).toBeUndefined();
      expect(notifyCalls).toHaveLength(1);
      expect(serviceCalls).toBe(0);
    } finally {
      await cleanup(s);
    }
  });

  test("validations: approval_not_required, device_not_registered, outside_area", async () => {
    const plain = await makeSetup({ approval: false });
    try {
      const r = await callCreate(plain);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("approval_not_required");
    } finally {
      await cleanup(plain);
    }
    const s = await makeSetup({ register: false });
    try {
      const r = await callCreate(s);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("device_not_registered");
      expect(serviceCalls).toBe(0);
    } finally {
      await cleanup(s);
    }
    const geo = await makeSetup({ geo: true });
    try {
      const r = await callCreate(geo, { lat: 41.3874, lng: 2.1686, accuracy: 10 });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("outside_area");
    } finally {
      await cleanup(geo);
    }
  });

  test("direct /open on an approval guest refuses without actuating", async () => {
    const s = await makeSetup({});
    try {
      const { POST } = await import("@/web/pages/api/giltza/open");
      const req = new Request("http://localhost/api/giltza/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: s.guest.slug, deviceKey: s.key, entity_id: s.entity.entity_id }),
      });
      const res = (await POST({ request: req, clientAddress: s.ip } as any)) as Response;
      const body = (await res.json()) as any;
      expect(res.status).toBe(409);
      expect(body.code).toBe("approval_required");
      expect(serviceCalls).toBe(0);
    } finally {
      await cleanup(s);
    }
  });
});

describe("decisions", () => {
  test("console approve executes exactly once; double approve replays stored result", async () => {
    const s = await makeSetup({});
    try {
      const created = await callCreate(s);
      const approved = await callDecide(s, created.body.id, "approve", { cookies: adminCookies });
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("approved");
      expect(approved.body.decidedBy).toBe("console");
      expect(approved.body.result.success).toBe(true);
      expect(approved.body.result.verified).toBe(true);
      expect(serviceCalls).toBe(1);
      const grants = await getGuestEntities(s.guest.slug);
      expect(grants.find((g) => g.entityId === s.entity.entity_id)?.uses).toBe(1);

      const again = await callDecide(s, created.body.id, "approve", { cookies: adminCookies });
      expect(again.status).toBe(200);
      expect(again.body.result.success).toBe(true);
      expect(serviceCalls).toBe(1);

      const status = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(status.body.status).toBe("approved");
      expect(status.body.result.verified).toBe(true);
    } finally {
      await cleanup(s);
    }
  });

  test("deny is terminal and never actuates; approve after deny is 409", async () => {
    const s = await makeSetup({});
    try {
      const created = await callCreate(s);
      const readToken = await createApiToken("apr-read", "read");
      const readAttempt = await callDecide(s, created.body.id, "deny", { bearer: readToken.token });
      expect(readAttempt.status).toBe(403);
      expect(readAttempt.body.code).toBe("forbidden_scope");

      const writeToken = await createApiToken("apr-write", "write");
      const denied = await callDecide(s, created.body.id, "deny", { bearer: writeToken.token });
      expect(denied.status).toBe(200);
      expect(denied.body.status).toBe("denied");
      expect(denied.body.decidedBy).toBe("mobile_automation");
      expect(serviceCalls).toBe(0);

      const lateApprove = await callDecide(s, created.body.id, "approve", { bearer: writeToken.token });
      expect(lateApprove.status).toBe(409);
      expect(lateApprove.body.code).toBe("request_not_pending");
      expect(serviceCalls).toBe(0);

      const status = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(status.body.status).toBe("denied");
    } finally {
      await cleanup(s);
    }
  });

  test("expired request: status reads expired and approve is rejected", async () => {
    const s = await makeSetup({});
    try {
      const created = await callCreate(s);
      const { expireOpenRequest } = await import("@/db/open-requests");
      // Force expiry by expiring directly (the row would also expire lazily).
      await expireOpenRequest(created.body.id);
      const status = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(status.body.status).toBe("expired");
      const approved = await callDecide(s, created.body.id, "approve", { cookies: adminCookies });
      expect(approved.status).toBe(409);
      expect(approved.body.code).toBe("request_expired");
      expect(serviceCalls).toBe(0);
    } finally {
      await cleanup(s);
    }
  });
});
