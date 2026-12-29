import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { setConfig, getConfig } from "@/db/config";
import {
  APPROVAL_AUTOMATION_ID,
  APPROVAL_AUTOMATION_MARKER,
  APPROVAL_AUTOMATION_SYNC_CONFIG_KEY,
  APPROVAL_MANUAL_SECRET_REF,
  buildApprovalAutomationConfig,
  buildManualApprovalAutomationConfig,
  buildManualApprovalAutomationYaml,
  createOrUpdateApprovalAutomation,
  getApprovalAutomationState,
  getApprovalAutomationSyncState,
  syncApprovalAutomationOnSave,
  isApprovalAutomationSyncFailure,
  isManagedApprovalAutomation,
  HaAutomationError,
} from "@/shared/ha-automation";
import { APPROVAL_CALLBACK_SECRET_CONFIG_KEY } from "@/shared/open-request-service";

// Mocked-HA tests for the Giltza-managed approval automation (no real HA):
//  - creation POST shape: fixed id URL, auth header present, current
//    triggers/actions syntax, tag/action parsing, secret only in the HA
//    request body (never in the result or stored plaintext in Giltza)
//  - GET-first semantics: create when absent, update when managed,
//    REFUSE (ha_automation_conflict) when foreign content owns our id
//  - 401/403 -> ha_token_cannot_create_automation; network -> ha_unreachable

const HA = "http://ha.example:8123";

interface CapturedCall {
  url: string;
  method: string;
  authPresent: boolean;
  body: any;
}

function mockFetch(handler: (call: CapturedCall) => Promise<Response> | Response, calls: CapturedCall[]) {
  return (async (input: any, init?: any) => {
    const call: CapturedCall = {
      url: String(input?.url ?? input ?? ""),
      method: String(init?.method ?? "GET"),
      authPresent: String(init?.headers?.Authorization ?? "").startsWith("Bearer "),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    return handler(call);
  }) as any;
}

afterAll(async () => {
  await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "").catch(() => {});
  await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "").catch(() => {});
});

describe("buildApprovalAutomationConfig", () => {
  test("uses fixed id, marker, event triggers and http_request callbacks with tag template", () => {
    const cfg = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com/", callbackSecret: "SECRETVALUE" });
    expect(cfg.id).toBe(APPROVAL_AUTOMATION_ID);
    expect(cfg.alias).toBe("Giltza: open approvals");
    expect(String(cfg.description)).toContain(APPROVAL_AUTOMATION_MARKER);
    expect(cfg.mode).toBe("single");
    const triggers = cfg.triggers as any[];
    expect(triggers).toHaveLength(2);
    expect(triggers[0].trigger).toBe("event");
    expect(triggers[0].event_type).toBe("mobile_app_notification_action");
    expect(triggers[0].event_data.action).toBe("giltza_approve_open");
    expect(triggers[1].event_data.action).toBe("giltza_deny_open");
    const actions = cfg.actions as any[];
    const choose = actions[0].choose;
    expect(choose).toHaveLength(2);
    expect(choose[0].sequence[0].action).toBe("http_request");
    expect(choose[0].sequence[0].method).toBe("POST");
    expect(choose[0].sequence[0].url).toBe(
      "https://doors.example.com/api/giltza/open-requests/{{ trigger.event.data.tag }}/approve",
    );
    expect(choose[1].sequence[0].url).toContain("/deny");
    expect(choose[0].sequence[0].headers.Authorization).toBe("Bearer SECRETVALUE");
    expect(isManagedApprovalAutomation(cfg)).toBe(true);
    expect(isManagedApprovalAutomation({ alias: "Mine", description: "hand made" })).toBe(false);
    expect(isManagedApprovalAutomation(null)).toBe(false);
  });
});

describe("createOrUpdateApprovalAutomation (mocked HA)", () => {
  test("absent automation: GET 404 then POST create at the fixed id; only the hash is stored", async () => {
    const calls: CapturedCall[] = [];
    const fetchFn = mockFetch((call) => new Response("{}", { status: call.method === "GET" ? 404 : 200 }), calls);
    const result = await createOrUpdateApprovalAutomation({
      haUrl: HA,
      haToken: "ha-token-value",
      giltzaBaseUrl: "https://doors.example.com",
      fetchFn,
    });
    expect(result).toEqual({ automationId: APPROVAL_AUTOMATION_ID, created: true, updated: false });
    expect(calls).toHaveLength(2);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`);
    expect(calls[0].authPresent).toBe(true);
    expect(calls[1].method).toBe("POST");
    expect(calls[1].url).toBe(`${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`);
    expect(calls[1].authPresent).toBe(true);
    expect(calls[1].body.id).toBe(APPROVAL_AUTOMATION_ID);

    const stored = await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain("ha-token-value");
    // The plaintext secret appears ONLY in the HA request body.
    const embedded = calls[1].body.actions[0].choose[0].sequence[0].headers.Authorization as string;
    expect(embedded.startsWith("Bearer ")).toBe(true);
    expect(stored).not.toContain(embedded.slice("Bearer ".length));
    expect(JSON.stringify(result)).not.toContain(embedded);
  });

  test("managed automation exists: updates in place", async () => {
    const calls: CapturedCall[] = [];
    const managed = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com", callbackSecret: "old" });
    const fetchFn = mockFetch(
      (call) => (call.method === "GET" ? new Response(JSON.stringify(managed), { status: 200 }) : new Response("{}", { status: 200 })),
      calls,
    );
    const result = await createOrUpdateApprovalAutomation({
      haUrl: HA,
      haToken: "t",
      giltzaBaseUrl: "https://doors.example.com",
      fetchFn,
    });
    expect(result.updated).toBe(true);
    expect(result.created).toBe(false);
    expect(calls.some((c) => c.method === "POST")).toBe(true);
  });

  test("foreign automation at our id: refuses with ha_automation_conflict and never POSTs", async () => {
    const calls: CapturedCall[] = [];
    const foreign = { id: APPROVAL_AUTOMATION_ID, alias: "User automation", description: "mine", triggers: [], actions: [] };
    const fetchFn = mockFetch(() => new Response(JSON.stringify(foreign), { status: 200 }), calls);
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn }),
    ).rejects.toMatchObject({ code: "ha_automation_conflict", status: 409 });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("HA 403 maps to ha_token_cannot_create_automation; network failure to ha_unreachable", async () => {
    const forbidden = mockFetch(() => new Response("no", { status: 403 }), []);
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn: forbidden }),
    ).rejects.toMatchObject({ code: "ha_token_cannot_create_automation", status: 403 });
    const boom = (async () => {
      throw new Error("ECONNREFUSED");
    }) as any;
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn: boom }),
    ).rejects.toBeInstanceOf(HaAutomationError);
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn: boom }),
    ).rejects.toMatchObject({ code: "ha_unreachable", status: 502 });
  });

  test("state probe reports managed/foreign without any secret", async () => {
    const managed = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://d.example", callbackSecret: "s" });
    const fetchFn = mockFetch(() => new Response(JSON.stringify(managed), { status: 200 }), []);
    const state = await getApprovalAutomationState(HA, "t", fetchFn);
    expect(state).toEqual({ exists: true, managed: true, haReachable: true });
    const down = await getApprovalAutomationState(HA, "t", (async () => {
      throw new Error("down");
    }) as any);
    expect(down.haReachable).toBe(false);
  });
});

describe("syncApprovalAutomationOnSave (automatic, idempotent)", () => {
  // Stateful fake HA: GET returns whatever the last POST stored (or 404).
  function statefulHa(calls: CapturedCall[], stored: { config: any }) {
    return mockFetch((call) => {
      if (call.method === "GET") {
        return stored.config
          ? new Response(JSON.stringify(stored.config), { status: 200 })
          : new Response("{}", { status: 404 });
      }
      stored.config = call.body;
      return new Response("{}", { status: 200 });
    }, calls);
  }

  test("absent -> created; second sync with matching secret+base -> unchanged (GET only, no rewrite)", async () => {
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "");
    await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
    const calls: CapturedCall[] = [];
    const stored: { config: any } = { config: null };
    const fetchFn = statefulHa(calls, stored);
    const opts = { haUrl: HA, haToken: "t", giltzaBaseUrl: "https://doors.example.com", fetchFn };

    const first = await syncApprovalAutomationOnSave(opts);
    expect(first).toMatchObject({ status: "created", automationId: APPROVAL_AUTOMATION_ID, warning: false });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);

    calls.length = 0;
    const second = await syncApprovalAutomationOnSave(opts);
    expect(second).toMatchObject({ status: "unchanged", warning: false });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(await getApprovalAutomationSyncState()).toEqual({ status: "ok", code: null, warning: false });
  });

  test("base URL moved -> updated reusing the SAME secret (no rotation)", async () => {
    const calls: CapturedCall[] = [];
    const stored: { config: any } = { config: null };
    const fetchFn = statefulHa(calls, stored);
    await syncApprovalAutomationOnSave({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://old.example.com", fetchFn });
    const firstSecret = calls.find((c) => c.method === "POST")!.body.actions[0].choose[0].sequence[0].headers.Authorization;
    calls.length = 0;
    const moved = await syncApprovalAutomationOnSave({
      haUrl: HA,
      haToken: "t",
      giltzaBaseUrl: "https://new.example.com",
      fetchFn,
    });
    expect(moved).toMatchObject({ status: "updated", warning: false });
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].body.actions[0].choose[0].sequence[0].headers.Authorization).toBe(firstSecret);
    expect(posts[0].body.actions[0].choose[0].sequence[0].url).toContain("https://new.example.com/");
  });

  test("foreign automation at our id -> failed ha_automation_conflict with warning, never POSTs", async () => {
    await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
    const calls: CapturedCall[] = [];
    const foreign = { id: APPROVAL_AUTOMATION_ID, alias: "Mine", description: "hand made", triggers: [], actions: [] };
    const fetchFn = mockFetch(() => new Response(JSON.stringify(foreign), { status: 200 }), calls);
    const result = await syncApprovalAutomationOnSave({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://d.example", fetchFn });
    expect(result).toMatchObject({ status: "failed", code: "ha_automation_conflict", warning: true });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(await getApprovalAutomationSyncState()).toEqual({
      status: "failed",
      code: "ha_automation_conflict",
      warning: true,
    });
  });

  test("HA 403 -> failed ha_token_cannot_create_automation with warning; missing token -> failed without warning; no base -> skipped without fetch", async () => {
    const forbidden = mockFetch(() => new Response("no", { status: 403 }), []);
    const denied = await syncApprovalAutomationOnSave({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://d.example", fetchFn: forbidden });
    expect(denied).toMatchObject({ status: "failed", code: "ha_token_cannot_create_automation", warning: true });

    const missing = await syncApprovalAutomationOnSave({ haUrl: "", haToken: "", giltzaBaseUrl: "https://d.example", fetchFn: forbidden });
    expect(missing).toMatchObject({ status: "failed", code: "ha_token_missing", warning: false });

    let fetched = 0;
    const counting = (async () => {
      fetched++;
      return new Response("{}", { status: 200 });
    }) as any;
    const skipped = await syncApprovalAutomationOnSave({ haUrl: HA, haToken: "t", giltzaBaseUrl: "", fetchFn: counting });
    expect(skipped).toMatchObject({ status: "skipped", warning: false });
    expect(fetched).toBe(0);
  });

  test("manual YAML is the documented fallback: fixed id, tag callbacks, !secret reference, no real credential", () => {
    const yaml = buildManualApprovalAutomationYaml({ giltzaBaseUrl: "https://doors.example.com/" });
    expect(yaml).toContain(`id: "${APPROVAL_AUTOMATION_ID}"`);
    expect(yaml).toContain("giltza_approve_open");
    expect(yaml).toContain("giltza_deny_open");
    expect(yaml).toContain("mobile_app_notification_action");
    expect(yaml).toContain("https://doors.example.com/api/giltza/open-requests/{{ trigger.event.data.tag }}/approve");
    expect(yaml).toContain("https://doors.example.com/api/giltza/open-requests/{{ trigger.event.data.tag }}/deny");
    // NOTE: the raw `!secret` tag below is intentional. A generic YAML
    // parser rejects the unknown tag by design, but HA's startup YAML
    // loader resolves it in the separate included file the header
    // instructs the operator to create — do not "fix" the emitted YAML
    // to satisfy a generic parser. (Sanity-parsed externally after
    // swapping the tag for a dummy plain string; see verification.)
    expect(yaml).toContain(`Authorization: ${APPROVAL_MANUAL_SECRET_REF}`);
    // The manual copy never embeds a real secret/token.
    expect(yaml).not.toContain("Bearer gz_");
    expect(yaml).not.toContain("Bearer SECRETVALUE");
    expect(yaml.endsWith("\n")).toBe(true);

    // Separate-file guidance: HA rejects !secret in the UI YAML editor
    // for automations, so the copied YAML must never target the
    // UI-managed automations file. It must instead be saved as its own
    // file and included from configuration.yaml with the labelled line.
    expect(yaml).toContain("save this content as a separate file");
    expect(yaml).toContain("automations-giltza.yaml");
    expect(yaml).toContain("configuration.yaml");
    expect(yaml).toContain("automation giltza: !include automations-giltza.yaml");
    expect(yaml).not.toContain("paste into your HA automations.yaml");
    // No paste instruction at all, and no reference to the UI-managed
    // file name as a target (the giltza file name does not contain it).
    expect(yaml.toLowerCase()).not.toContain("paste");
    expect(yaml).not.toContain("automations.yaml");

    // Sanity check of the copy with the tag swapped for a dummy plain
    // string (what a generic parser can consume): every other line is
    // unchanged, so the emitted shape apart from HA's !secret
    // resolution is exactly the manual config asserted below.
    const swapped = yaml.split(APPROVAL_MANUAL_SECRET_REF).join('"Bearer dummy"');
    expect(swapped).not.toContain("!secret giltza_approval_auth");
    expect(swapped.split("\n")).toHaveLength(yaml.split("\n").length);
    expect(swapped).toContain(`id: "${APPROVAL_AUTOMATION_ID}"`);
    expect(swapped).toContain("timeout: 20");
  });

  test("manual config matches the created config shape except Authorization + description", () => {
    const created = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com", callbackSecret: "SECRETVALUE" });
    const manual = buildManualApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com" });
    expect(manual.id).toBe(created.id);
    expect(manual.alias).toBe(created.alias);
    expect(manual.triggers).toEqual(created.triggers);
    expect(manual.mode).toBe(created.mode);
    const createdCall = (created.actions as any)[0].choose[0].sequence[0];
    const manualCall = (manual.actions as any)[0].choose[0].sequence[0];
    expect(manualCall.url).toBe(createdCall.url);
    expect(manualCall.headers.Authorization).toBe(APPROVAL_MANUAL_SECRET_REF);
    expect(createdCall.headers.Authorization).toBe("Bearer SECRETVALUE");
    expect(String(manual.description)).not.toContain(APPROVAL_AUTOMATION_MARKER);
  });

  test("isApprovalAutomationSyncFailure: any failed status (or explicit warning) only", () => {
    expect(isApprovalAutomationSyncFailure({ status: "failed", code: "ha_token_cannot_create_automation", warning: true })).toBe(true);
    expect(isApprovalAutomationSyncFailure({ status: "failed", code: "ha_unreachable", warning: false })).toBe(true);
    expect(isApprovalAutomationSyncFailure({ status: "failed", code: "ha_token_missing", warning: false })).toBe(true);
    expect(isApprovalAutomationSyncFailure({ status: "failed", warning: true })).toBe(true);
    expect(isApprovalAutomationSyncFailure({ status: "created", warning: false })).toBe(false);
    expect(isApprovalAutomationSyncFailure({ status: "updated", warning: false })).toBe(false);
    expect(isApprovalAutomationSyncFailure({ status: "unchanged", warning: false })).toBe(false);
    expect(isApprovalAutomationSyncFailure({ status: "ok", warning: false })).toBe(false);
    expect(isApprovalAutomationSyncFailure({ status: "never", warning: false })).toBe(false);
    expect(isApprovalAutomationSyncFailure({ status: "skipped", warning: false })).toBe(false);
    expect(isApprovalAutomationSyncFailure(null)).toBe(false);
    expect(isApprovalAutomationSyncFailure(undefined)).toBe(false);
  });

  test("concurrent syncs serialize: two saves racing an absent automation create it exactly once", async () => {
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "");
    const calls: CapturedCall[] = [];
    const stored: { config: any } = { config: null };
    const fetchFn = statefulHa(calls, stored);
    const opts = { haUrl: HA, haToken: "t", giltzaBaseUrl: "https://doors.example.com", fetchFn };
    const [a, b] = await Promise.all([syncApprovalAutomationOnSave(opts), syncApprovalAutomationOnSave(opts)]);
    expect([a.status, b.status].sort()).toEqual(["created", "unchanged"]);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});
