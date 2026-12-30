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
  listApprovalTokens,
  hashApprovalToken,
  generateApprovalToken,
  verifyApprovalToken,
  createApprovalToken,
  createOpenRequest,
  hashPollToken,
  generatePollToken,
  isOpenRequestExpired,
  type Guest,
  type Entity,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";

// Approval mode against SIMULATED HA only (stubbed global fetch):
//  - flag persistence + notify-service clearing on toggle-off
//  - create validations (approval_not_required, device, geo), no actuation
//  - dedupe: second tap returns the same pending request, one notification
//  - polling token auth (wrong token 401)
//  - approve (console + per-device approval token) executes exactly once
//  - first decision wins across devices; deny terminal; expired rejected
//  - polling/read/write tokens cannot approve (generic approval_link_invalid)
//  - direct /open on an approval guest refuses (409 approval_required)
//  - notification payload: actions/tag + body-tap url/clickAction carrying
//    that device's fragment token only for mobile_app targets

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

async function callCreate(
  s: Setup,
  body: Record<string, unknown> = {},
  keyOverride?: string,
  userAgent?: string,
  headers: Record<string, string> = {},
) {
  const { POST } = await import("@/web/pages/api/giltza/open-requests");
  const req = new Request("http://localhost/api/giltza/open-requests", {
    method: "POST",
    headers: { "content-type": "application/json", ...(userAgent ? { "user-agent": userAgent } : {}), ...headers },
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

async function callDecide(s: Setup, id: number, verb: "approve" | "deny", opts: { cookies?: Cookies; bearer?: string; service?: string } = {}) {
  const mod = await import(`@/web/pages/api/giltza/open-requests/[id]/${verb}`);
  const req = new Request(`http://localhost/api/giltza/open-requests/${id}/${verb}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
      ...(opts.service ? { "x-approval-service": opts.service } : {}),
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

/** Extract the fragment token (and device) from a notification URI action. */
function uriParts(uri: string): { token: string; intent: string; device: string } {
  const hash = uri.split("#")[1] ?? "";
  const params = new URLSearchParams(hash);
  return { token: params.get("token") ?? "", intent: params.get("intent") ?? "", device: params.get("device") ?? "" };
}

async function callApprovalInfo(id: number, token: string, ip: string, service?: string) {
  const { GET } = await import("@/web/pages/api/giltza/open-requests/[id]/approval-info");
  const req = new Request(`http://localhost/api/giltza/open-requests/${id}/approval-info`, {
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(service ? { "x-approval-service": service } : {}),
    },
  });
  const res = (await GET({ request: req, params: { id: String(id) }, clientAddress: ip } as any)) as Response;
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
  test("202 pending with polling token, no HA actuation, mobile payload carries URI actions with fragment token", async () => {
    const s = await makeSetup({ notifyService: "notify/mobile_app_phone" });
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(created.body.status).toBe("pending");
      expect(typeof created.body.pollingToken).toBe("string");
      expect(created.body.pollingToken.length).toBeGreaterThan(20);
      // The approval token is NEVER returned to the guest client.
      expect(created.body.approvalToken).toBeUndefined();
      expect(JSON.stringify(created.body)).not.toContain("approval");
      expect(serviceCalls).toBe(0);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].url).toBe(`${STUB_BASE}/api/services/notify/mobile_app_phone`);
      expect(notifyCalls[0].body.data.tag).toBe(String(created.body.id));
      const actions = notifyCalls[0].body.data.actions;
      expect(actions).toHaveLength(2);
      // Companion URI shape (Android requires action "URI"; iOS goes
      // foreground with uri/activationMode). NO event actions remain.
      expect(actions[0].action).toBe("URI");
      expect(actions[0].title).toBe("Approve");
      expect(actions[0].activationMode).toBe("foreground");
      expect(actions[1].action).toBe("URI");
      expect(actions[1].title).toBe("Deny");
      expect(actions[1].destructive).toBe(true);
      const approve = uriParts(actions[0].uri);
      const deny = uriParts(actions[1].uri);
      expect(actions[0].uri.startsWith(`http://localhost/approval/${created.body.id}#token=`)).toBe(true);
      expect(actions[0].uri).not.toContain("?");
      expect(approve.token.length).toBeGreaterThanOrEqual(43); // 32 random bytes, base64url
      expect(approve.token).toBe(deny.token); // same device token, intent differs
      expect(approve.intent).toBe("approve");
      expect(deny.intent).toBe("deny");
      expect(approve.device).toBe("notify/mobile_app_phone");
      // Body tap: iOS `url` + Android `clickAction`, same approval URL
      // with THIS device's fragment token, no `intent`, no query string.
      const bodyUrl = `http://localhost/approval/${created.body.id}#token=${encodeURIComponent(approve.token)}&device=${encodeURIComponent("notify/mobile_app_phone")}`;
      expect(notifyCalls[0].body.data.url).toBe(bodyUrl);
      expect(notifyCalls[0].body.data.clickAction).toBe(bodyUrl);
      expect(notifyCalls[0].body.data.url).not.toContain("?");
      expect(notifyCalls[0].body.data.url).not.toContain("intent=");
      // Only the SHA-256 hash is stored, bound to (request, target).
      const rows = await listApprovalTokens(created.body.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].notifyService).toBe("notify/mobile_app_phone");
      expect(rows[0].tokenHash).toBe(hashApprovalToken(approve.token));
      expect(rows[0].tokenHash).not.toBe(approve.token);
      // The stored row keeps only the polling-token hash (checked via status auth below).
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

  test("fan-out: one actionable notification per selected target, DISTINCT token per device, same tag", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(notifyCalls).toHaveLength(2);
      expect(notifyCalls.map((c) => c.url).sort()).toEqual([
        `${STUB_BASE}/api/services/notify/mobile_app_phone`,
        `${STUB_BASE}/api/services/notify/mobile_app_tablet`,
      ]);
      const tokens = new Map<string, string>();
      for (const call of notifyCalls) {
        expect(call.body.data.tag).toBe(String(created.body.id));
        expect(call.body.data.actions).toHaveLength(2);
        const service = call.url.split("/api/services/")[1]!.replace("/", "/");
        const { token, device } = uriParts(call.body.data.actions[0].uri);
        expect(token.length).toBeGreaterThanOrEqual(43);
        expect(device).toContain(service.split("/")[1]!);
        tokens.set(service, token);
        // Both buttons of one device share that device's token.
        expect(uriParts(call.body.data.actions[1].uri).token).toBe(token);
        // Body-tap URLs carry ONLY that device's own token too.
        expect(call.body.data.url).toBe(call.body.data.clickAction);
        expect(uriParts(call.body.data.url).token).toBe(token);
        expect(uriParts(call.body.data.url).device).toBe(service);
        expect(call.body.data.url).not.toContain("intent=");
        expect(call.body.data.url).not.toContain("?");
      }
      // Per-device credentials: phone and tablet tokens/hashes differ.
      const phoneToken = tokens.get("notify/mobile_app_phone")!;
      const tabletToken = tokens.get("notify/mobile_app_tablet")!;
      expect(phoneToken).not.toBe(tabletToken);
      const rows = await listApprovalTokens(created.body.id);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.notifyService).sort()).toEqual(["notify/mobile_app_phone", "notify/mobile_app_tablet"]);
      expect(rows.find((r) => r.notifyService === "notify/mobile_app_phone")!.tokenHash).toBe(hashApprovalToken(phoneToken));
      expect(rows.find((r) => r.notifyService === "notify/mobile_app_tablet")!.tokenHash).toBe(hashApprovalToken(tabletToken));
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
      approvalBaseUrl: "https://giltza.example",
      approvalTokensByService: {
        "notify/mobile_app_phone": "phone-token-for-test-0123456789abcdef",
        "notify/mobile_app_tablet": "tablet-token-for-test-0123456789abcde",
        "notify/mobile_app_extra": "extra-token-for-test-0123456789abcdef",
      },
    };
    expect(await notifyApprovalRequest(info)).toBe(true);
    expect(notifyCalls).toHaveLength(2);
    // Each device received ONLY its own token in its URI fragment AND
    // in its body-tap url/clickAction (never the query string).
    for (const call of notifyCalls) {
      const uri = call.body.data.actions[0].uri as string;
      expect(call.body.data.url).toBe(call.body.data.clickAction);
      expect(call.body.data.url).not.toContain("?");
      if (call.url.includes("mobile_app_phone")) {
        expect(uri).toContain("phone-token-for-test");
        expect(uri).not.toContain("tablet-token");
        expect(call.body.data.url).toContain("phone-token-for-test");
        expect(call.body.data.url).not.toContain("tablet-token");
      } else {
        expect(uri).toContain("tablet-token-for-test");
        expect(uri).not.toContain("phone-token");
        expect(call.body.data.url).toContain("tablet-token-for-test");
        expect(call.body.data.url).not.toContain("phone-token");
      }
    }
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

  test("deny via approval token is terminal and never actuates; other device token then rejected; console approve after deny is 409", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    try {
      const created = await callCreate(s);
      const phoneUri = notifyCalls.find((c) => c.url.includes("mobile_app_phone"))!.body.data.actions[0].uri;
      const tabletUri = notifyCalls.find((c) => c.url.includes("mobile_app_tablet"))!.body.data.actions[0].uri;
      const phoneToken = uriParts(phoneUri).token;
      const tabletToken = uriParts(tabletUri).token;

      const denied = await callDecide(s, created.body.id, "deny", { bearer: phoneToken, service: "notify/mobile_app_phone" });
      expect(denied.status).toBe(200);
      expect(denied.body.status).toBe("denied");
      expect(denied.body.decidedBy).toBe("approval_link");
      expect(denied.body.decidedVia).toBe("notify/mobile_app_phone");
      expect(serviceCalls).toBe(0);

      // Single-decision: the other device's token now authorizes nothing.
      const lateApprove = await callDecide(s, created.body.id, "approve", { bearer: tabletToken, service: "notify/mobile_app_tablet" });
      expect(lateApprove.status).toBe(403);
      expect(lateApprove.body.code).toBe("approval_link_invalid");
      expect(serviceCalls).toBe(0);

      // Console path unchanged: approve of a denied request is a 409.
      const consoleLate = await callDecide(s, created.body.id, "approve", { cookies: adminCookies });
      expect(consoleLate.status).toBe(409);
      expect(consoleLate.body.code).toBe("request_not_pending");

      const status = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(status.body.status).toBe("denied");
    } finally {
      await cleanup(s);
    }
  });

  test("approve via per-device token executes exactly once, attributed to that device; second device token rejected after", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    try {
      const created = await callCreate(s);
      const phoneToken = uriParts(notifyCalls.find((c) => c.url.includes("mobile_app_phone"))!.body.data.actions[0].uri).token;
      const tabletToken = uriParts(notifyCalls.find((c) => c.url.includes("mobile_app_tablet"))!.body.data.actions[0].uri).token;

      const approved = await callDecide(s, created.body.id, "approve", { bearer: tabletToken, service: "notify/mobile_app_tablet" });
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("approved");
      expect(approved.body.decidedBy).toBe("approval_link");
      expect(approved.body.decidedVia).toBe("notify/mobile_app_tablet");
      expect(approved.body.result.success).toBe(true);
      expect(serviceCalls).toBe(1);
      const grants = await getGuestEntities(s.guest.slug);
      expect(grants.find((g) => g.entityId === s.entity.entity_id)?.uses).toBe(1);

      // First decision wins: the other device's token executes nothing again.
      const second = await callDecide(s, created.body.id, "approve", { bearer: phoneToken, service: "notify/mobile_app_phone" });
      expect(second.status).toBe(403);
      expect(second.body.code).toBe("approval_link_invalid");
      expect(serviceCalls).toBe(1);
    } finally {
      await cleanup(s);
    }
  });

  test("approval-info: valid token gets sanitized details; wrong/cross-device/cross-request/polling tokens get generic 403 without leaks", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    const other = await makeSetup({ notifyServices: ["notify/mobile_app_phone"] });
    try {
      const created = await callCreate(s);
      const otherCreated = await callCreate(other);
      const phoneToken = uriParts(notifyCalls.find((c) => c.requestId === undefined && c.url.includes("mobile_app_phone"))?.body.data.actions[0].uri ?? notifyCalls[0].body.data.actions[0].uri).token;
      const tabletToken = uriParts(notifyCalls.find((c) => c.url.includes("mobile_app_tablet"))!.body.data.actions[0].uri).token;

      const ok = await callApprovalInfo(created.body.id, phoneToken, s.ip, "notify/mobile_app_phone");
      expect(ok.status).toBe(200);
      expect(ok.body.guestName).toBe("APR Guest");
      expect(ok.body.entityName).toBeTruthy();
      expect(ok.body.deviceLabel).toBe("Móvil APR");
      expect(ok.body.requestedAt).toBeTruthy();
      expect(ok.body.expiresAt).toBeTruthy();
      expect(ok.body.approvalService).toBe("notify/mobile_app_phone");
      // Sanitization: no slug credential, IPs, polling/approval hashes.
      expect(ok.body.guestSlug).toBeUndefined();
      expect(ok.body.ip).toBeUndefined();
      expect(ok.body.pollTokenHash).toBeUndefined();
      expect(ok.body.tokenHash).toBeUndefined();
      expect(JSON.stringify(ok.body)).not.toContain(phoneToken);

      // Wrong token (with device header): same generic response.
      const wrong = await callApprovalInfo(created.body.id, "not-a-real-token-0123456789", s.ip, "notify/mobile_app_phone");
      expect(wrong.status).toBe(403);
      expect(wrong.body).toEqual({ error: "Invalid or expired approval link", code: "approval_link_invalid" });

      // Cross-device binding: phone token presented AS the tablet → rejected.
      const crossDevice = await callApprovalInfo(created.body.id, phoneToken, s.ip, "notify/mobile_app_tablet");
      expect(crossDevice.status).toBe(403);
      expect(crossDevice.body.code).toBe("approval_link_invalid");

      // Cross-request: this request's token against another request → rejected.
      const crossRequest = await callApprovalInfo(otherCreated.body.id, phoneToken, other.ip, "notify/mobile_app_phone");
      expect(crossRequest.status).toBe(403);
      expect(crossRequest.body.code).toBe("approval_link_invalid");

      // Guest polling token must never serve as an approval token.
      const pollAsApproval = await callApprovalInfo(created.body.id, created.body.pollingToken, s.ip, "notify/mobile_app_phone");
      expect(pollAsApproval.status).toBe(403);
      const pollApprove = await callDecide(s, created.body.id, "approve", { bearer: created.body.pollingToken, service: "notify/mobile_app_phone" });
      expect(pollApprove.status).toBe(403);
      expect(pollApprove.body.code).toBe("approval_link_invalid");
      expect(serviceCalls).toBe(0);

      // Former broad credentials no longer decide: read/write API tokens → generic.
      const writeToken = await createApiToken("apr-write-removed", "write");
      const writeAttempt = await callDecide(s, created.body.id, "approve", { bearer: writeToken.token });
      expect(writeAttempt.status).toBe(403);
      expect(writeAttempt.body.code).toBe("approval_link_invalid");
      expect(serviceCalls).toBe(0);
      expect(tabletToken.length).toBeGreaterThanOrEqual(43);
    } finally {
      await cleanup(s);
      await cleanup(other);
    }
  });

  test("context capture: IP + raw UA stored; geofencing off stores no coordinates even when sent", async () => {
    const s = await makeSetup({ geo: false });
    try {
      const ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
      const created = await callCreate(s, { lat: 40.4168, lng: -3.7038, accuracy: 12 }, undefined, ua);
      expect(created.status).toBe(202);
      const { getOpenRequestById } = await import("@/db/open-requests");
      const req = await getOpenRequestById(created.body.id);
      expect(req?.ip).toBe(s.ip);
      expect(req?.userAgent).toBe(ua);
      // Geofencing off on the access: coordinates are not collected at all.
      expect(req?.geoLat).toBeNull();
      expect(req?.geoLng).toBeNull();
      expect(req?.geoAccuracy).toBeNull();

      const { toOpenRequestAdminView } = await import("@/shared/open-request-service");
      const view = toOpenRequestAdminView(req!, { guestName: "APR Guest", hasGeo: false, geoLat: 40.4168, geoLng: -3.7038 });
      expect(view.browser).toBe("Safari");
      expect(view.os).toBe("iOS");
      expect(view.ip).toBe(s.ip);
      expect(view.geoLat).toBeNull();
      expect(view.distanceM).toBeNull();
    } finally {
      await cleanup(s);
    }
  });

  test("admin view: geofencing on exposes coords + distance; legacy row without UA degrades to nulls", async () => {
    const s = await makeSetup({ geo: true });
    try {
      const created = await callCreate(s, { lat: 40.4168, lng: -3.7038, accuracy: 12 });
      expect(created.status).toBe(202);
      const { getOpenRequestById } = await import("@/db/open-requests");
      const req = await getOpenRequestById(created.body.id);
      expect(req?.geoLat).toBe(40.4168);
      expect(req?.geoAccuracy).toBe(12);
      expect(req?.userAgent).toBeNull();

      const { toOpenRequestAdminView } = await import("@/shared/open-request-service");
      const view = toOpenRequestAdminView(req!, { guestName: "APR Guest", hasGeo: true, geoLat: 40.4168, geoLng: -3.7038 });
      expect(view.hasGeo).toBe(true);
      expect(view.geoLat).toBe(40.4168);
      expect(view.geoLng).toBe(-3.7038);
      expect(view.distanceM).toBe(0);
      expect(view.browser).toBeNull();
      expect(view.os).toBeNull();

      // Even a stored fix is hidden by the view when geofencing is off.
      const offView = toOpenRequestAdminView(req!, { guestName: "APR Guest", hasGeo: false, geoLat: 40.4168, geoLng: -3.7038 });
      expect(offView.geoLat).toBeNull();
      expect(offView.geoAccuracy).toBeNull();
      expect(offView.distanceM).toBeNull();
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

describe("approval token expiry boundary (token expiry == request expiresAt)", () => {
  test("unit: token generation/hash/verify and isOpenRequestExpired at the exact instant", async () => {
    const t1 = generateApprovalToken();
    const t2 = generateApprovalToken();
    expect(t1).not.toBe(t2);
    // 32 random bytes → 43 base64url chars.
    expect(t1.length).toBe(43);
    expect(verifyApprovalToken(t1, hashApprovalToken(t1))).toBe(true);
    expect(verifyApprovalToken(t1, hashApprovalToken(t2))).toBe(false);
    expect(verifyApprovalToken(t1, null)).toBe(false);
    expect(verifyApprovalToken("", hashApprovalToken(t1))).toBe(false);

    const exp = new Date("2026-12-29T10:05:00Z");
    const fakeReq = { expiresAt: "2026-12-29 10:05:00" } as Parameters<typeof isOpenRequestExpired>[0];
    expect(isOpenRequestExpired(fakeReq, new Date(exp.getTime() - 1))).toBe(false); // usable just before
    expect(isOpenRequestExpired(fakeReq, exp)).toBe(true); // rejected AT expiry
    expect(isOpenRequestExpired(fakeReq, new Date(exp.getTime() + 1))).toBe(true);
  });

  test("endpoint-level: tokens usable before the request expiresAt and generic-rejected at/after it (approve and deny, per device)", async () => {
    const s = await makeSetup({ notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"] });
    try {
      const { getApprovalInfo } = await import("@/shared/open-request-service");
      const poll = generatePollToken();
      // Request expiring in ~60s (crafted now): both device tokens work.
      const soon = await createOpenRequest({
        guestSlug: s.guest.slug,
        entityId: s.entity.entity_id,
        pollTokenHash: hashPollToken(poll),
        deviceLabel: "Móvil APR",
        notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"],
        now: new Date(Date.now() - 4 * 60_000), // expiresAt = now + 60s
      });
      const phoneToken = generateApprovalToken();
      const tabletToken = generateApprovalToken();
      await createApprovalToken(soon.id, "notify/mobile_app_phone", hashApprovalToken(phoneToken));
      await createApprovalToken(soon.id, "notify/mobile_app_tablet", hashApprovalToken(tabletToken));
      const infoPhone = await getApprovalInfo(soon.id, phoneToken, "notify/mobile_app_phone");
      expect(infoPhone?.approvalService).toBe("notify/mobile_app_phone");
      const infoTablet = await getApprovalInfo(soon.id, tabletToken, "notify/mobile_app_tablet");
      expect(infoTablet?.approvalService).toBe("notify/mobile_app_tablet");

      // Same tokens against a request already past its expiresAt → null (generic upstream).
      const past = await createOpenRequest({
        guestSlug: s.guest.slug,
        entityId: s.entity.entity_id,
        pollTokenHash: hashPollToken(generatePollToken()),
        notifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"],
        now: new Date(Date.now() - 10 * 60_000), // expiresAt 5 min in the past
      });
      const pastPhone = generateApprovalToken();
      const pastTablet = generateApprovalToken();
      await createApprovalToken(past.id, "notify/mobile_app_phone", hashApprovalToken(pastPhone));
      await createApprovalToken(past.id, "notify/mobile_app_tablet", hashApprovalToken(pastTablet));
      expect(await getApprovalInfo(past.id, pastPhone, "notify/mobile_app_phone")).toBeNull();
      const denyPast = await callDecide(s, past.id, "deny", { bearer: pastTablet, service: "notify/mobile_app_tablet" });
      expect(denyPast.status).toBe(403);
      expect(denyPast.body.code).toBe("approval_link_invalid");
      const approvePast = await callDecide(s, past.id, "approve", { bearer: pastPhone, service: "notify/mobile_app_phone" });
      expect(approvePast.status).toBe(403);
      expect(approvePast.body.code).toBe("approval_link_invalid");
      expect(serviceCalls).toBe(0);
      // And the usable-before-expiry request still decides normally via token.
      const denySoon = await callDecide(s, soon.id, "deny", { bearer: phoneToken, service: "notify/mobile_app_phone" });
      expect(denySoon.status).toBe(200);
      expect(denySoon.body.decidedVia).toBe("notify/mobile_app_phone");
      // After that decision, the other device token is rejected too.
      const lateTablet = await callDecide(s, soon.id, "approve", { bearer: tabletToken, service: "notify/mobile_app_tablet" });
      expect(lateTablet.status).toBe(403);
      expect(lateTablet.body.code).toBe("approval_link_invalid");
      expect(serviceCalls).toBe(0);
    } finally {
      await cleanup(s);
    }
  });
});

describe("buildApprovalNotifyPayload body-tap URLs (unit)", () => {
  test("iOS detection heuristic: iphone/ipad/ios service names are iOS, other mobile_app names are not", async () => {
    const { isIosMobileAppNotifyTarget } = await import("@/shared/ha-client");
    const ios = (service: string) => isIosMobileAppNotifyTarget({ domain: "notify", service });
    expect(ios("mobile_app_iphone")).toBe(true);
    expect(ios("mobile_app_iphone_15_pro")).toBe(true);
    expect(ios("mobile_app_ipad")).toBe(true);
    expect(ios("mobile_app_johns_ios")).toBe(true);
    // Unrecognisable names keep Android semantics (documented limitation).
    expect(ios("mobile_app_my_phone")).toBe(false);
    expect(ios("mobile_app_pixel_8")).toBe(false);
    expect(ios("mobile_app_tablet")).toBe(false);
    expect(isIosMobileAppNotifyTarget({ domain: "notify", service: "persistent_notification" })).toBe(false);
  });

  test("Android/other mobile target: URI buttons + url&clickAction equal that device approval URL (fragment token, no query, no intent)", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const info = {
      requestId: 42,
      slug: "unit-guest",
      guestName: "Unit",
      entityId: "lock.unit",
      consoleUrl: "https://giltza.example",
      approvalBaseUrl: "https://giltza.example",
      approvalTokensByService: { "notify/mobile_app_phone": "phone-token-for-test-0123456789abcdef" },
    };
    const payload = buildApprovalNotifyPayload(info, { domain: "notify", service: "mobile_app_phone" });
    const expectedBody =
      "https://giltza.example/approval/42#token=phone-token-for-test-0123456789abcdef&device=notify%2Fmobile_app_phone";
    expect(payload.data?.url).toBe(expectedBody);
    expect(payload.data?.clickAction).toBe(expectedBody);
    expect(payload.data?.url).not.toContain("?");
    expect(payload.data?.tag).toBe("42");
    expect(payload.data?.actions).toHaveLength(2);
    expect(payload.data?.actions?.[0]).toEqual({
      action: "URI",
      title: "Approve",
      uri: "https://giltza.example/approval/42#token=phone-token-for-test-0123456789abcdef&intent=approve&device=notify%2Fmobile_app_phone",
      activationMode: "foreground",
    });
    expect(payload.data?.actions?.[1]).toEqual({
      action: "URI",
      title: "Deny",
      uri: "https://giltza.example/approval/42#token=phone-token-for-test-0123456789abcdef&intent=deny&device=notify%2Fmobile_app_phone",
      activationMode: "foreground",
      destructive: true,
    });
  });

  test("iOS-named mobile target: OPEN buttons + uri + url (and clickAction, harmless on iOS), own fragment token", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const info = {
      requestId: 45,
      slug: "unit-guest",
      guestName: "Unit",
      entityId: "lock.unit",
      consoleUrl: "https://giltza.example",
      approvalBaseUrl: "https://giltza.example",
      approvalTokensByService: { "notify/mobile_app_iphone_15": "iphone-token-for-test-0123456789abcd" },
    };
    const payload = buildApprovalNotifyPayload(info, { domain: "notify", service: "mobile_app_iphone_15" });
    const expectedBody =
      "https://giltza.example/approval/45#token=iphone-token-for-test-0123456789abcd&device=notify%2Fmobile_app_iphone_15";
    expect(payload.data?.url).toBe(expectedBody);
    expect(payload.data?.clickAction).toBe(expectedBody);
    expect(payload.data?.url).not.toContain("?");
    expect(payload.data?.actions).toHaveLength(2);
    expect(payload.data?.actions?.[0]).toEqual({
      action: "OPEN",
      title: "Approve",
      uri: "https://giltza.example/approval/45#token=iphone-token-for-test-0123456789abcd&intent=approve&device=notify%2Fmobile_app_iphone_15",
      activationMode: "foreground",
    });
    expect(payload.data?.actions?.[1]?.action).toBe("OPEN");
    expect(payload.data?.actions?.[1]?.destructive).toBe(true);
    expect(uriParts(payload.data!.actions![0]!.uri!).token).toBe("iphone-token-for-test-0123456789abcd");
    expect(uriParts(payload.data!.url!).token).toBe("iphone-token-for-test-0123456789abcd");
  });

  test("non-mobile target: no data at all (neither url nor clickAction, no token-bearing URL)", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const info = {
      requestId: 43,
      slug: "unit-guest",
      guestName: "Unit",
      entityId: "lock.unit",
      consoleUrl: "https://giltza.example",
      approvalBaseUrl: "https://giltza.example",
      approvalTokensByService: { "notify/persistent_notification": "phone-token-for-test-0123456789abcdef" },
    };
    const payload = buildApprovalNotifyPayload(info, { domain: "notify", service: "persistent_notification" });
    expect(payload.data).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain("phone-token-for-test");
  });

  test("mobile target without token/base: tag only, never an unsigned body URL", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const payload = buildApprovalNotifyPayload(
      { requestId: 44, slug: "unit-guest", entityId: "lock.unit" },
      { domain: "notify", service: "mobile_app_phone" },
    );
    expect(payload.data).toEqual({ tag: "44" });
  });
});

describe("approval notification language + door name", () => {
  const MOBILE = { domain: "notify", service: "mobile_app_phone" };
  const baseInfo = {
    requestId: 7,
    slug: "unit-guest",
    guestName: "Unit",
    entityId: "button.efijefi_erfref_erfer",
    entityName: "Intercom",
    consoleUrl: "https://giltza.example",
    approvalBaseUrl: "https://giltza.example",
    approvalTokensByService: { "notify/mobile_app_phone": "phone-token-for-test-0123456789abcdef" },
  };

  test("(a) captured lang de/en/fr/es localizes title, message and buttons; door by name", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const cases = [
      { lang: "de", title: "Giltza: Öffnungsanfrage", message: "Intercom · Anfrage #7 · Móvil · Unit (unit-guest)", approve: "Freigeben", deny: "Ablehnen" },
      { lang: "en", title: "Giltza: opening request", message: "Intercom · request #7 · Móvil · Unit (unit-guest)", approve: "Approve", deny: "Deny" },
      { lang: "fr", title: "Giltza: demande d'ouverture", message: "Intercom · demande #7 · Móvil · Unit (unit-guest)", approve: "Approuver", deny: "Refuser" },
      { lang: "es", title: "Giltza: solicitud de apertura", message: "Intercom · solicitud #7 · Móvil · Unit (unit-guest)", approve: "Aprobar", deny: "Denegar" },
      { lang: "de-DE", title: "Giltza: Öffnungsanfrage", message: "Intercom · Anfrage #7 · Móvil · Unit (unit-guest)", approve: "Freigeben", deny: "Ablehnen" },
    ];
    for (const c of cases) {
      const payload = buildApprovalNotifyPayload({ ...baseInfo, deviceLabel: "Móvil", lang: c.lang }, MOBILE);
      expect(payload.title, c.lang).toBe(c.title);
      expect(payload.message, c.lang).toBe(c.message);
      expect(payload.message, c.lang).not.toContain("button.");
      expect(payload.data?.actions?.[0]?.title, c.lang).toBe(c.approve);
      expect(payload.data?.actions?.[1]?.title, c.lang).toBe(c.deny);
    }
  });

  test("(b) unsupported/missing lang falls back to the default locale (en), never hardcoded Spanish", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    for (const lang of ["xx", "", null, undefined] as const) {
      const payload = buildApprovalNotifyPayload({ ...baseInfo, lang }, MOBILE);
      expect(payload.title).toBe("Giltza: opening request");
      expect(payload.message).toContain("request #7");
      expect(payload.message).not.toContain("solicitud");
      expect(payload.data?.actions?.[0]?.title).toBe("Approve");
      expect(payload.data?.actions?.[1]?.title).toBe("Deny");
    }
    // No lang field at all (legacy callers): same default.
    const legacy = buildApprovalNotifyPayload(baseInfo, MOBILE);
    expect(legacy.title).toBe("Giltza: opening request");
  });

  test("(d) empty/missing door name falls back to entity_id", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    for (const entityName of ["", "   ", null, undefined] as const) {
      const payload = buildApprovalNotifyPayload({ ...baseInfo, entityName, lang: "en" }, MOBILE);
      expect(payload.message).toContain("button.efijefi_erfref_erfer · request #7");
    }
  });

  test("non-mobile console hint is localized; the #seguridad anchor and token secrecy are unchanged", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const payload = buildApprovalNotifyPayload(
      { ...baseInfo, lang: "de", approvalTokensByService: { "notify/persistent_notification": "phone-token-for-test-0123456789abcdef" } },
      { domain: "notify", service: "persistent_notification" },
    );
    expect(payload.title).toBe("Giltza: Öffnungsanfrage");
    expect(payload.message).toContain("In der Konsole freigeben: https://giltza.example/#seguridad (Anfrage #7)");
    expect(payload.data).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain("phone-token-for-test");
  });

  test("(e) payload gains no IP/geo/secret fields from extra context", async () => {
    const { buildApprovalNotifyPayload } = await import("@/shared/admin-notify");
    const payload = buildApprovalNotifyPayload(
      { ...baseInfo, lang: "en", ip: "203.0.113.9", geoLat: 40.4168, geoLng: -3.7038 } as any,
      MOBILE,
    );
    expect(Object.keys(payload).sort()).toEqual(["data", "message", "title"]);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("203.0.113.9");
    expect(serialized).not.toContain("40.4168");
    expect(serialized).not.toContain("-3.7038");
    expect(serialized).not.toContain("geoLat");
  });

  test("request language resolution: lang cookie > Accept-Language primary subtag > default en", async () => {
    const { resolveRequestNotifyLang } = await import("@/shared/notify-i18n");
    const h = (init: Record<string, string>) => new Headers(init);
    expect(resolveRequestNotifyLang(h({ cookie: "lang=de; other=1", "accept-language": "fr-FR,fr;q=0.9" }))).toBe("de");
    expect(resolveRequestNotifyLang(h({ "accept-language": "fr-FR,fr;q=0.9,en;q=0.8" }))).toBe("fr");
    expect(resolveRequestNotifyLang(h({ "accept-language": "pt-BR" }))).toBe("pt");
    // Unsupported cookie does not mask a supported Accept-Language.
    expect(resolveRequestNotifyLang(h({ cookie: "lang=xx", "accept-language": "ja-JP" }))).toBe("ja");
    expect(resolveRequestNotifyLang(h({ "accept-language": "xx-YY, en;q=0.5" }))).toBe("en");
    expect(resolveRequestNotifyLang(h({}))).toBe("en");
    expect(resolveRequestNotifyLang(h({ cookie: "lang=es" }))).toBe("es");
  });

  test("(a,c) integration: lang cookie localizes the HA notification and names the door (never button.*)", async () => {
    const s = await makeSetup({ notifyService: "notify/mobile_app_phone" });
    try {
      const created = await callCreate(s, {}, undefined, undefined, { cookie: "lang=de" });
      expect(created.status).toBe(202);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.title).toBe("Giltza: Öffnungsanfrage");
      expect(notifyCalls[0].body.message).toContain("Puerta APR · Anfrage #");
      expect(notifyCalls[0].body.message).not.toContain(s.entity.entity_id);
      expect(notifyCalls[0].body.data.actions[0].title).toBe("Freigeben");
      expect(notifyCalls[0].body.data.actions[1].title).toBe("Ablehnen");
    } finally {
      await cleanup(s);
    }
  });

  test("(a) integration: Accept-Language decides when no lang cookie is sent", async () => {
    const s = await makeSetup({ notifyService: "notify/mobile_app_phone" });
    try {
      const created = await callCreate(s, {}, undefined, undefined, { "accept-language": "fr-FR,fr;q=0.9" });
      expect(created.status).toBe(202);
      expect(notifyCalls[0].body.title).toBe("Giltza: demande d'ouverture");
      expect(notifyCalls[0].body.message).toContain("Puerta APR · demande #");
      expect(notifyCalls[0].body.message).not.toContain(s.entity.entity_id);
    } finally {
      await cleanup(s);
    }
  });
});
