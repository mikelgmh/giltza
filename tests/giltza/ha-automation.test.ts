import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { setConfig, getConfig } from "@/db/config";
import {
  APPROVAL_AUTOMATION_ID,
  APPROVAL_AUTOMATION_MARKER,
  buildApprovalAutomationConfig,
  createOrUpdateApprovalAutomation,
  getApprovalAutomationState,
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
