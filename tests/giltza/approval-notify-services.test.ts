import { describe, expect, test, beforeAll, beforeEach, afterAll } from "bun:test";
import {
  createGuest,
  getGuestBySlug,
  deleteGuest,
  setConfig,
  getConfig,
} from "@/db";
import { createGuestFromBody } from "@/shared/guest-api";
import {
  APPROVAL_AUTOMATION_ID,
  APPROVAL_AUTOMATION_SYNC_CONFIG_KEY,
  buildApprovalAutomationConfig,
  getApprovalAutomationSyncState,
} from "@/shared/ha-automation";
import {
  APPROVAL_CALLBACK_SECRET_CONFIG_KEY,
  hashApprovalCallbackSecret,
} from "@/shared/open-request-service";

// Multi-device approval notify targets + automatic HA-automation sync on
// save, against SIMULATED HA only (stubbed global fetch):
//  - create core round-trips the plural list and the legacy singular
//    string; invalid/empty/over-cap input is rejected (400 invalid_body)
//  - saving with approval ON syncs the managed automation: absent ->
//    created (one POST at the fixed id), matching managed -> unchanged
//    (GET only, no rewrite), foreign id -> conflict warning, HA 403 ->
//    permission warning — and the guest save succeeds in every case
//  - editing the device list via PUT triggers the same sync

const STUB_BASE = "http://ha-stub.invalid";
const GILTZA_BASE = "https://giltza.example";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN, EXTERNAL_URL: process.env.EXTERNAL_URL };

type AutomationMode = "absent" | "forbidden" | "foreign" | "managed" | "missing_rest";
let mode: AutomationMode = "absent";
let automationCalls: Array<{ method: string; url: string; body: any }> = [];
let storedConfig: any = null;
const MANAGED_SECRET = "known-matching-secret";

beforeAll(async () => {
  delete process.env.HA_URL;
  delete process.env.HA_TOKEN;
  delete process.env.EXTERNAL_URL;
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  await setConfig("external_url", GILTZA_BASE);
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.endsWith("/api/services")) {
      // Preflight registry: the giltza rest_commands exist unless the
      // test simulates an HA with no rest_command block configured yet.
      const restServices =
        mode === "missing_rest" ? { reload: {} } : { giltza_approve_open: {}, giltza_deny_open: {}, reload: {} };
      return new Response(
        JSON.stringify([
          { domain: "rest_command", services: restServices },
          { domain: "notify", services: { persistent_notification: {}, mobile_app_phone: {} } },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes(`/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`)) {
      const method = String(init?.method ?? "GET");
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      automationCalls.push({ method, url, body });
      if (mode === "forbidden") return new Response("forbidden", { status: 403 });
      if (method === "GET") {
        if (mode === "foreign") {
          return new Response(
            JSON.stringify({ id: APPROVAL_AUTOMATION_ID, alias: "User automation", description: "mine", triggers: [], actions: [] }),
            { status: 200 },
          );
        }
        if (mode === "managed" && storedConfig) return new Response(JSON.stringify(storedConfig), { status: 200 });
        if (storedConfig) return new Response(JSON.stringify(storedConfig), { status: 200 });
        return new Response("{}", { status: 404 });
      }
      // POST: remember what Giltza wrote so a later GET sees it as managed.
      storedConfig = body;
      return new Response("{}", { status: 200 });
    }
    return new Response("stub: unexpected call", { status: 404 });
  }) as typeof fetch;
});

beforeEach(async () => {
  mode = "absent";
  automationCalls = [];
  storedConfig = null;
  await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "");
  await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
  if (savedEnv.EXTERNAL_URL === undefined) delete process.env.EXTERNAL_URL;
  else process.env.EXTERNAL_URL = savedEnv.EXTERNAL_URL;
  try {
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
    await setConfig("external_url", "");
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "");
    await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
  } catch {}
});

const posts = () => automationCalls.filter((c) => c.method === "POST");

describe("create core: approvalNotifyServices round-trip", () => {
  test("plural list is stored deduped; legacy singular string works; off means none", async () => {
    const plural = await createGuestFromBody({
      name: "Multi Notify",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet", "notify/mobile_app_phone"],
      entityIds: [],
    });
    expect(plural.ok).toBe(true);
    if (!plural.ok) return;
    expect(plural.body.approvalNotifyServices).toEqual(["notify/mobile_app_phone", "notify/mobile_app_tablet"]);
    expect(plural.body.approvalNotifyService).toBe("notify/mobile_app_phone");
    expect((await getGuestBySlug(plural.body.slug))!.approvalNotifyServices).toEqual([
      "notify/mobile_app_phone",
      "notify/mobile_app_tablet",
    ]);
    await deleteGuest(plural.body.slug);

    const legacy = await createGuestFromBody({
      name: "Legacy Notify",
      requireApproval: true,
      approvalNotifyService: "notify/mobile_app_phone",
      entityIds: [],
    });
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(legacy.body.approvalNotifyServices).toEqual(["notify/mobile_app_phone"]);
    await deleteGuest(legacy.body.slug);

    const off = await createGuestFromBody({
      name: "Approval Off Notify",
      requireApproval: false,
      approvalNotifyServices: ["notify/mobile_app_phone"],
      entityIds: [],
    });
    expect(off.ok).toBe(true);
    if (!off.ok) return;
    expect(off.body.approvalNotifyServices).toEqual([]);
    expect(off.body.approvalNotifyService).toBeNull();
    await deleteGuest(off.body.slug);
  });

  test("invalid, empty-entry and over-cap lists are rejected with invalid_body", async () => {
    const bad: Array<[string, unknown]> = [
      ["malformed", ["mobile_app_phone"]],
      ["empty entry", ["notify/mobile_app_phone", ""]],
      ["over cap", Array.from({ length: 11 }, (_, i) => `notify/mobile_app_${i}`)],
    ];
    for (const [label, list] of bad) {
      const res = await createGuestFromBody({
        name: `Bad Notify ${label}`,
        requireApproval: true,
        approvalNotifyServices: list,
        entityIds: [],
      });
      expect(res.ok, label).toBe(false);
      if (res.ok) continue;
      expect(res.status, label).toBe(400);
      expect(res.code, label).toBe("invalid_body");
    }
    expect(posts()).toHaveLength(0); // rejected creations never sync
  });
});

describe("automatic automation sync on save", () => {
  test("create with approval ON creates the automation once (absent -> created)", async () => {
    const res = await createGuestFromBody({
      name: "Sync Create",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_phone"],
      entityIds: [],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.approvalAutomation).toMatchObject({ status: "created", automationId: APPROVAL_AUTOMATION_ID, warning: false });
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toBe(`${STUB_BASE}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`);
    expect(posts()[0].body.id).toBe(APPROVAL_AUTOMATION_ID);
    expect(await getApprovalAutomationSyncState()).toEqual({ status: "ok", code: null, warning: false });
    await deleteGuest(res.body.slug);
  });

  test("second save with the same automation present is unchanged: GET only, zero POSTs", async () => {
    const first = await createGuestFromBody({
      name: "Sync Twice",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_phone"],
      entityIds: [],
    });
    expect(first.ok).toBe(true);
    automationCalls = [];
    const second = await createGuestFromBody({
      name: "Sync Twice 2",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_tablet"],
      entityIds: [],
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.body.approvalAutomation).toMatchObject({ status: "unchanged", warning: false });
    expect(posts()).toHaveLength(0);
    await deleteGuest(first.ok ? first.body.slug : "");
    await deleteGuest(second.body.slug);
  });

  test("HA 403 on create: guest save still succeeds (201) with a coded permission warning state", async () => {
    mode = "forbidden";
    const res = await createGuestFromBody({
      name: "Sync Forbidden",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_phone"],
      entityIds: [],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe(201);
    expect(res.body.approvalAutomation).toMatchObject({
      status: "failed",
      code: "ha_token_cannot_create_automation",
      warning: true,
    });
    expect((await getGuestBySlug(res.body.slug))!.approvalNotifyServices).toEqual(["notify/mobile_app_phone"]);
    expect(await getApprovalAutomationSyncState()).toEqual({
      status: "failed",
      code: "ha_token_cannot_create_automation",
      warning: true,
    });
    await deleteGuest(res.body.slug);
  });

  test("HA without the giltza rest_command actions: guest save still succeeds (201) with ha_rest_command_missing warning and zero POSTs", async () => {
    mode = "missing_rest";
    const res = await createGuestFromBody({
      name: "Sync Missing Rest",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_phone"],
      entityIds: [],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe(201);
    expect(res.body.approvalAutomation).toMatchObject({
      status: "failed",
      code: "ha_rest_command_missing",
      warning: true,
    });
    expect(posts()).toHaveLength(0);
    expect(await getApprovalAutomationSyncState()).toEqual({
      status: "failed",
      code: "ha_rest_command_missing",
      warning: true,
    });
    await deleteGuest(res.body.slug);
  });

  test("edit (PUT) changing the device list syncs too: unchanged when matching, conflict refuses without POST", async () => {
    const { createAdminSession } = await import("@/shared/auth");
    const token = await createAdminSession();
    const cookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };
    const put = async (slug: string, body: unknown) => {
      const { PUT } = await import("@/web/pages/api/giltza/guests/[slug]");
      const req = new Request(`http://localhost/api/giltza/guests/${slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const res = (await PUT({ request: req, cookies, params: { slug } } as any)) as Response;
      return { status: res.status, body: (await res.json()) as any };
    };

    const guest = await createGuest({
      name: "Sync Edit",
      requireApproval: true,
      approvalNotifyServices: ["notify/mobile_app_phone"],
    });
    try {
      // Managed automation whose embedded secret matches the stored hash.
      storedConfig = buildApprovalAutomationConfig({ giltzaBaseUrl: GILTZA_BASE, callbackSecret: MANAGED_SECRET });
      await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret(MANAGED_SECRET));
      mode = "managed";
      const edited = await put(guest.slug, {
        requireApproval: true,
        approvalNotifyServices: ["notify/mobile_app_phone", "notify/mobile_app_tablet"],
      });
      expect(edited.status).toBe(200);
      expect(edited.body.approvalNotifyServices).toEqual(["notify/mobile_app_phone", "notify/mobile_app_tablet"]);
      expect(edited.body.approvalAutomation).toMatchObject({ status: "unchanged", warning: false });
      expect(posts()).toHaveLength(0);

      // Foreign content at the fixed id: save still succeeds, sync refuses, nothing POSTed.
      mode = "foreign";
      automationCalls = [];
      const conflicted = await put(guest.slug, {
        approvalNotifyServices: ["notify/mobile_app_tablet"],
      });
      expect(conflicted.status).toBe(200);
      expect(conflicted.body.approvalNotifyServices).toEqual(["notify/mobile_app_tablet"]);
      expect(conflicted.body.approvalAutomation).toMatchObject({
        status: "failed",
        code: "ha_automation_conflict",
        warning: true,
      });
      expect(posts()).toHaveLength(0);
      expect(await getConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY)).toBe("ha_automation_conflict");

      // A later successful save clears the warning state.
      mode = "managed";
      storedConfig = buildApprovalAutomationConfig({ giltzaBaseUrl: GILTZA_BASE, callbackSecret: MANAGED_SECRET });
      const healed = await put(guest.slug, { approvalNotifyServices: ["notify/mobile_app_tablet"] });
      expect(healed.status).toBe(200);
      expect(healed.body.approvalAutomation).toMatchObject({ status: "unchanged", warning: false });
      expect(await getApprovalAutomationSyncState()).toEqual({ status: "ok", code: null, warning: false });
    } finally {
      await deleteGuest(guest.slug);
    }
  });
});
