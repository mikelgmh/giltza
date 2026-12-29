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
  buildManagedApprovalRestCommandYaml,
  buildManualApprovalRestCommandYaml,
  createOrUpdateApprovalAutomation,
  getApprovalAutomationState,
  getApprovalAutomationSyncState,
  syncApprovalAutomationOnSave,
  isApprovalAutomationSyncFailure,
  isManagedApprovalAutomation,
  hasLegacyHttpRequestAction,
  isCurrentApprovalAutomationShape,
  HaAutomationError,
} from "@/shared/ha-automation";
import {
  APPROVAL_CALLBACK_SECRET_CONFIG_KEY,
  hashApprovalCallbackSecret,
} from "@/shared/open-request-service";

// Mocked-HA tests for the Giltza-managed approval automation (no real HA).
// The mock mimics real HA validation: it keeps a registry of services
// (`domain.service`, served by GET /api/services) and REJECTS an automation
// POST (400, HA error shape) when any action name is malformed
// (`http_request` -> "does not match format <domain>.<name>" plus
// extra-keys errors) or simply not registered. `rest_command.*` actions
// are accepted ONLY when the mock registers them — which is exactly why
// Giltza preflights GET /api/services before POSTing.
//  - creation POST shape: fixed id URL, auth header present, current
//    triggers/actions syntax, tag parsing, secret only in the HA request
//    body as data.authorization (never in the result or stored plaintext)
//  - GET-first semantics: create when absent, update when managed,
//    REFUSE (ha_automation_conflict) when foreign content owns our id
//  - legacy `http_request`-shaped managed automation -> updated on sync
//  - missing rest_command services -> ha_rest_command_missing preflight
//  - 401/403 -> ha_token_cannot_create_automation; network -> ha_unreachable

const HA = "http://ha.example:8123";
const REST_SERVICES = ["rest_command.giltza_approve_open", "rest_command.giltza_deny_open"];

interface CapturedCall {
  url: string;
  method: string;
  authPresent: boolean;
  body: any;
}

/** Collect every step object carrying an `action` string in an automation body. */
function collectActionObjects(node: unknown, path: string, out: Array<{ path: string; obj: Record<string, unknown> }>): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => collectActionObjects(item, `${path}/${i}`, out));
  } else if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (typeof obj.action === "string" && (path.includes("actions") || path.includes("sequence"))) {
      out.push({ path, obj });
    }
    for (const [key, value] of Object.entries(obj)) {
      if (key === "actions" || key === "sequence" || key === "choose" || key === "then") {
        collectActionObjects(value, `${path}/${key}`, out);
      }
    }
  }
}

function validateAutomationBody(body: any, registered: Set<string>): Array<{ path: string; message: string }> {
  const errors: Array<{ path: string; message: string }> = [];
  const steps: Array<{ path: string; obj: Record<string, unknown> }> = [];
  collectActionObjects(body?.actions ?? [], "/actions", steps);
  for (const { path, obj } of steps) {
    const action = obj.action as string;
    if (!action.includes(".")) {
      // The real HA 400 shape for the old builder's `http_request`.
      errors.push({ path: `${path}/action`, message: `Service ${action} does not match format <domain>.<name>` });
      for (const extra of ["method", "url", "headers", "content_type", "payload", "timeout"]) {
        if (extra in obj) errors.push({ path: `${path}/${extra}`, message: `extra keys not allowed: ${extra}` });
      }
    } else if (!registered.has(action)) {
      errors.push({ path: `${path}/action`, message: `Service ${action} does not match any registered service` });
    }
  }
  return errors;
}

interface MockHa {
  fetchFn: any;
  calls: CapturedCall[];
  stored: { config: any };
  registered: Set<string>;
}

/**
 * Stateful validating mock HA. `services` defaults to a registry WITH the
 * giltza rest_commands; pass a list without them to simulate an HA whose
 * configuration.yaml has no rest_command block yet.
 */
function createValidatingMockHa(opts: { services?: string[]; storedConfig?: any; servicesStatus?: number } = {}): MockHa {
  const registered = new Set(opts.services ?? [...REST_SERVICES, "notify.persistent_notification"]);
  const stored: { config: any } = { config: opts.storedConfig ?? null };
  const calls: CapturedCall[] = [];
  const fetchFn = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    const call: CapturedCall = {
      url,
      method: String(init?.method ?? "GET"),
      authPresent: String(init?.headers?.Authorization ?? "").startsWith("Bearer "),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    if (url === `${HA}/api/services`) {
      if (opts.servicesStatus) return new Response("no", { status: opts.servicesStatus });
      const byDomain = new Map<string, Record<string, unknown>>();
      for (const full of registered) {
        const [domain, service] = full.split(".");
        if (!byDomain.has(domain!)) byDomain.set(domain!, {});
        byDomain.get(domain!)![service!] = {};
      }
      return new Response(JSON.stringify([...byDomain.entries()].map(([domain, services]) => ({ domain, services }))), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === `${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`) {
      if (call.method === "GET") {
        return stored.config
          ? new Response(JSON.stringify(stored.config), { status: 200 })
          : new Response("{}", { status: 404 });
      }
      const errors = validateAutomationBody(call.body, registered);
      if (errors.length > 0) {
        return new Response(JSON.stringify({ errors, message: "Invalid automation config" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      stored.config = call.body;
      return new Response("{}", { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as any;
  return { fetchFn, calls, stored, registered };
}

/** The pre-fix automation shape the old builder emitted (broken on real HA). */
function legacyHttpRequestConfig(secret: string, base = "https://doors.example.com"): any {
  const call = (verb: string) => ({
    action: "http_request",
    method: "POST",
    url: `${base}/api/giltza/open-requests/{{ trigger.event.data.tag }}/${verb}`,
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    content_type: "application/json",
    payload: "{}",
    timeout: 20,
  });
  return {
    id: APPROVAL_AUTOMATION_ID,
    alias: "Giltza: open approvals",
    description: `${APPROVAL_AUTOMATION_MARKER}. legacy`,
    triggers: [
      { trigger: "event", event_type: "mobile_app_notification_action", event_data: { action: "giltza_approve_open" } },
      { trigger: "event", event_type: "mobile_app_notification_action", event_data: { action: "giltza_deny_open" } },
    ],
    conditions: [],
    actions: [
      {
        choose: [
          { conditions: [{ condition: "template", value_template: "{{ trigger.event.data.action == 'giltza_approve_open' }}" }], sequence: [call("approve")] },
          { conditions: [{ condition: "template", value_template: "{{ trigger.event.data.action == 'giltza_deny_open' }}" }], sequence: [call("deny")] },
        ],
      },
    ],
    mode: "single",
  };
}

afterAll(async () => {
  await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "").catch(() => {});
  await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "").catch(() => {});
});

describe("buildApprovalAutomationConfig", () => {
  test("uses fixed id, marker, event triggers and rest_command callbacks with tag + authorization data", () => {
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
    expect(choose[0].sequence[0].action).toBe("rest_command.giltza_approve_open");
    expect(choose[0].sequence[0].data.request_id).toBe("{{ trigger.event.data.tag }}");
    expect(choose[0].sequence[0].data.authorization).toBe("Bearer SECRETVALUE");
    expect(choose[1].sequence[0].action).toBe("rest_command.giltza_deny_open");
    expect(choose[1].sequence[0].data.request_id).toBe("{{ trigger.event.data.tag }}");
    expect(choose[1].sequence[0].data.authorization).toBe("Bearer SECRETVALUE");
    // No legacy shape remnants anywhere in the config.
    expect(JSON.stringify(cfg)).not.toContain("http_request");
    expect(JSON.stringify(cfg)).not.toContain('"headers"');
    expect(isManagedApprovalAutomation(cfg)).toBe(true);
    expect(isCurrentApprovalAutomationShape(cfg)).toBe(true);
    expect(hasLegacyHttpRequestAction(cfg)).toBe(false);
    expect(isManagedApprovalAutomation({ alias: "Mine", description: "hand made" })).toBe(false);
    expect(isManagedApprovalAutomation(null)).toBe(false);
  });

  test("legacy http_request shape is detected as legacy, not current", () => {
    const legacy = legacyHttpRequestConfig("oldsecret");
    expect(isManagedApprovalAutomation(legacy)).toBe(true);
    expect(hasLegacyHttpRequestAction(legacy)).toBe(true);
    expect(isCurrentApprovalAutomationShape(legacy)).toBe(false);
  });

  test("validating mock rejects the legacy shape with the real HA 400 shape and accepts the new one only when rest_commands are registered", async () => {
    const withRest = createValidatingMockHa();
    const legacyRes = await withRest.fetchFn(`${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      method: "POST",
      headers: { Authorization: "Bearer t" },
      body: JSON.stringify(legacyHttpRequestConfig("s")),
    });
    expect(legacyRes.status).toBe(400);
    const legacyBody = await legacyRes.json();
    expect(legacyBody.errors.some((e: any) => String(e.message).includes("does not match format <domain>.<name>"))).toBe(true);
    expect(legacyBody.errors.some((e: any) => String(e.message).includes("extra keys not allowed"))).toBe(true);

    const newCfg = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://d.example", callbackSecret: "s" });
    const okRes = await withRest.fetchFn(`${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      method: "POST",
      headers: { Authorization: "Bearer t" },
      body: JSON.stringify(newCfg),
    });
    expect(okRes.status).toBe(200);

    const withoutRest = createValidatingMockHa({ services: ["notify.persistent_notification"] });
    const rejected = await withoutRest.fetchFn(`${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      method: "POST",
      headers: { Authorization: "Bearer t" },
      body: JSON.stringify(newCfg),
    });
    expect(rejected.status).toBe(400);
  });
});

describe("createOrUpdateApprovalAutomation (mocked HA)", () => {
  test("absent automation + rest_commands present: GET automation, GET services, POST create; only the hash is stored", async () => {
    const mock = createValidatingMockHa();
    const result = await createOrUpdateApprovalAutomation({
      haUrl: HA,
      haToken: "ha-token-value",
      giltzaBaseUrl: "https://doors.example.com",
      fetchFn: mock.fetchFn,
    });
    expect(result).toEqual({ automationId: APPROVAL_AUTOMATION_ID, created: true, updated: false });
    expect(mock.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`,
      `GET ${HA}/api/services`,
      `POST ${HA}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`,
    ]);
    expect(mock.calls.every((c) => c.authPresent)).toBe(true);
    expect(mock.calls[2].body.id).toBe(APPROVAL_AUTOMATION_ID);
    expect(mock.calls[2].body.actions[0].choose[0].sequence[0].action).toBe("rest_command.giltza_approve_open");

    const storedHash = await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY);
    expect(storedHash).toBeTruthy();
    expect(storedHash).not.toContain("ha-token-value");
    // The plaintext secret appears ONLY in the HA request body (as data.authorization).
    const embedded = mock.calls[2].body.actions[0].choose[0].sequence[0].data.authorization as string;
    expect(embedded.startsWith("Bearer ")).toBe(true);
    expect(storedHash).not.toContain(embedded.slice("Bearer ".length));
    expect(storedHash).toBe(hashApprovalCallbackSecret(embedded.slice("Bearer ".length)));
    expect(JSON.stringify(result)).not.toContain(embedded);
  });

  test("missing rest_command services: ha_rest_command_missing preflight, zero POSTs, stored secret untouched", async () => {
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret("preset-secret"));
    const mock = createValidatingMockHa({ services: ["notify.persistent_notification", "rest_command.reload"] });
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn: mock.fetchFn }),
    ).rejects.toMatchObject({ code: "ha_rest_command_missing", status: 502 });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(mock.stored.config).toBeNull();
    expect(await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY)).toBe(hashApprovalCallbackSecret("preset-secret"));
  });

  test("services list 403 maps to ha_token_cannot_create_automation", async () => {
    const mock = createValidatingMockHa({ servicesStatus: 403 });
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn: mock.fetchFn }),
    ).rejects.toMatchObject({ code: "ha_token_cannot_create_automation", status: 403 });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  test("managed automation exists: updates in place", async () => {
    const managed = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com", callbackSecret: "old" });
    const mock = createValidatingMockHa({ storedConfig: managed });
    const result = await createOrUpdateApprovalAutomation({
      haUrl: HA,
      haToken: "t",
      giltzaBaseUrl: "https://doors.example.com",
      fetchFn: mock.fetchFn,
    });
    expect(result.updated).toBe(true);
    expect(result.created).toBe(false);
    expect(mock.calls.some((c) => c.method === "POST")).toBe(true);
    expect(isCurrentApprovalAutomationShape(mock.stored.config)).toBe(true);
  });

  test("foreign automation at our id: refuses with ha_automation_conflict and never POSTs", async () => {
    const foreign = { id: APPROVAL_AUTOMATION_ID, alias: "User automation", description: "mine", triggers: [], actions: [] };
    const mock = createValidatingMockHa({ storedConfig: foreign });
    await expect(
      createOrUpdateApprovalAutomation({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://x.example", fetchFn: mock.fetchFn }),
    ).rejects.toMatchObject({ code: "ha_automation_conflict", status: 409 });
    expect(mock.calls.every((c) => c.method === "GET")).toBe(true);
    expect(mock.stored.config).toEqual(foreign);
  });

  test("HA 403 maps to ha_token_cannot_create_automation; network failure to ha_unreachable", async () => {
    const forbidden = (async () => new Response("no", { status: 403 })) as any;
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

  test("state probe reports managed/foreign/legacy without any secret", async () => {
    const managed = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://d.example", callbackSecret: "s" });
    const current = createValidatingMockHa({ storedConfig: managed });
    expect(await getApprovalAutomationState(HA, "t", current.fetchFn)).toEqual({
      exists: true,
      managed: true,
      haReachable: true,
      legacyHttpRequest: false,
    });
    const legacy = createValidatingMockHa({ storedConfig: legacyHttpRequestConfig("s") });
    expect(await getApprovalAutomationState(HA, "t", legacy.fetchFn)).toEqual({
      exists: true,
      managed: true,
      haReachable: true,
      legacyHttpRequest: true,
    });
    const down = await getApprovalAutomationState(HA, "t", (async () => {
      throw new Error("down");
    }) as any);
    expect(down.haReachable).toBe(false);
    expect(down.legacyHttpRequest).toBe(false);
  });
});

describe("syncApprovalAutomationOnSave (automatic, idempotent)", () => {
  test("absent -> created; second sync with matching current shape -> unchanged (zero POSTs), even after a base change", async () => {
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, "");
    await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
    const mock = createValidatingMockHa();
    const opts = { haUrl: HA, haToken: "t", giltzaBaseUrl: "https://doors.example.com", fetchFn: mock.fetchFn };

    const first = await syncApprovalAutomationOnSave(opts);
    expect(first).toMatchObject({ status: "created", automationId: APPROVAL_AUTOMATION_ID, warning: false });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(1);

    mock.calls.length = 0;
    const second = await syncApprovalAutomationOnSave(opts);
    expect(second).toMatchObject({ status: "unchanged", warning: false });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(await getApprovalAutomationSyncState()).toEqual({ status: "ok", code: null, warning: false });

    // The current automation embeds no Giltza URL (it lives in the user's
    // rest_command definitions), so a base change alone needs no rewrite.
    mock.calls.length = 0;
    const moved = await syncApprovalAutomationOnSave({ ...opts, giltzaBaseUrl: "https://new.example.com" });
    expect(moved).toMatchObject({ status: "unchanged", warning: false });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  test("legacy http_request-shaped managed automation -> updated to rest_command shape reusing the same secret", async () => {
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret("legacy-secret"));
    const mock = createValidatingMockHa({ storedConfig: legacyHttpRequestConfig("legacy-secret") });
    const result = await syncApprovalAutomationOnSave({
      haUrl: HA,
      haToken: "t",
      giltzaBaseUrl: "https://doors.example.com",
      fetchFn: mock.fetchFn,
    });
    expect(result).toMatchObject({ status: "updated", automationId: APPROVAL_AUTOMATION_ID, warning: false });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(isCurrentApprovalAutomationShape(mock.stored.config)).toBe(true);
    expect(hasLegacyHttpRequestAction(mock.stored.config)).toBe(false);
    expect(mock.stored.config.actions[0].choose[0].sequence[0].data.authorization).toBe("Bearer legacy-secret");
    // And it is now stable: a follow-up sync is unchanged.
    mock.calls.length = 0;
    const again = await syncApprovalAutomationOnSave({
      haUrl: HA,
      haToken: "t",
      giltzaBaseUrl: "https://doors.example.com",
      fetchFn: mock.fetchFn,
    });
    expect(again).toMatchObject({ status: "unchanged", warning: false });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  test("missing rest_command services -> failed ha_rest_command_missing with warning, zero POSTs (never claims unchanged either)", async () => {
    await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
    await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret("known-secret"));
    // Even a perfectly current managed automation must not read as ok
    // when the rest_command actions it calls do not exist in HA.
    const current = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://d.example", callbackSecret: "known-secret" });
    const mock = createValidatingMockHa({
      services: ["notify.persistent_notification"],
      storedConfig: current,
    });
    const result = await syncApprovalAutomationOnSave({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://d.example", fetchFn: mock.fetchFn });
    expect(result).toMatchObject({ status: "failed", code: "ha_rest_command_missing", warning: true });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(await getApprovalAutomationSyncState()).toEqual({
      status: "failed",
      code: "ha_rest_command_missing",
      warning: true,
    });
  });

  test("foreign automation at our id -> failed ha_automation_conflict with warning, never POSTs", async () => {
    await setConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY, "");
    const foreign = { id: APPROVAL_AUTOMATION_ID, alias: "Mine", description: "hand made", triggers: [], actions: [] };
    const mock = createValidatingMockHa({ storedConfig: foreign });
    const result = await syncApprovalAutomationOnSave({ haUrl: HA, haToken: "t", giltzaBaseUrl: "https://d.example", fetchFn: mock.fetchFn });
    expect(result).toMatchObject({ status: "failed", code: "ha_automation_conflict", warning: true });
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(mock.stored.config).toEqual(foreign);
    expect(await getApprovalAutomationSyncState()).toEqual({
      status: "failed",
      code: "ha_automation_conflict",
      warning: true,
    });
  });

  test("HA 403 -> failed ha_token_cannot_create_automation with warning; missing token -> failed without warning; no base -> skipped without fetch", async () => {
    const forbidden = (async () => new Response("no", { status: 403 })) as any;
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

  test("rest_command YAML builders: managed flavour templates the authorization, manual flavour uses the !secret header", () => {
    const managedYaml = buildManagedApprovalRestCommandYaml({ giltzaBaseUrl: "https://doors.example.com/" });
    expect(managedYaml).toContain("rest_command:");
    expect(managedYaml).toContain("giltza_approve_open:");
    expect(managedYaml).toContain('Authorization: "{{ authorization }}"');
    expect(managedYaml).toContain("https://doors.example.com/api/giltza/open-requests/{{ request_id }}/approve");
    expect(managedYaml).toContain("https://doors.example.com/api/giltza/open-requests/{{ request_id }}/deny");
    expect(managedYaml).not.toContain("!secret");

    const manualYaml = buildManualApprovalRestCommandYaml({ giltzaBaseUrl: "https://doors.example.com/" });
    expect(manualYaml).toContain(`Authorization: ${APPROVAL_MANUAL_SECRET_REF}`);
    expect(manualYaml).toContain("{{ request_id }}");
    expect(manualYaml).not.toContain("{{ authorization }}");
  });

  test("manual copy bundle: rest_command block (with !secret) + automation block (rest_command actions, NO !secret/http_request/credential)", () => {
    const yaml = buildManualApprovalAutomationYaml({ giltzaBaseUrl: "https://doors.example.com/" });
    const block2At = yaml.indexOf("automations.yaml (automation)");
    expect(block2At).toBeGreaterThan(0);
    const block1 = yaml.slice(0, block2At);
    const block2 = yaml.slice(block2At);
    // Block 1 (configuration.yaml): rest_command definitions with the secret ref.
    expect(block1).toContain("configuration.yaml");
    expect(block1).toContain("rest_command:");
    expect(block1).toContain(`Authorization: ${APPROVAL_MANUAL_SECRET_REF}`);
    expect(block1).toContain("https://doors.example.com/api/giltza/open-requests/{{ request_id }}/approve");
    expect(block1).toContain("https://doors.example.com/api/giltza/open-requests/{{ request_id }}/deny");
    // Block 2 (automations.yaml / UI editor): no secret, no http_request, no credential.
    expect(block2).toContain(`id: "${APPROVAL_AUTOMATION_ID}"`);
    expect(block2).toContain("giltza_approve_open");
    expect(block2).toContain("giltza_deny_open");
    expect(block2).toContain("mobile_app_notification_action");
    expect(block2).toContain('action: "rest_command.giltza_approve_open"');
    expect(block2).toContain('action: "rest_command.giltza_deny_open"');
    expect(block2).toContain("{{ trigger.event.data.tag }}");
    expect(block2).not.toContain("!secret");
    expect(block2).not.toContain("http_request");
    expect(block2).not.toContain("Authorization");
    // The whole bundle never embeds a real credential.
    expect(yaml).not.toContain("http_request");
    expect(yaml).not.toContain("Bearer gz_");
    expect(yaml).not.toContain("Bearer SECRETVALUE");
    expect(yaml.endsWith("\n")).toBe(true);
  });

  test("manual config matches the created config shape except the authorization data + description", () => {
    const created = buildApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com", callbackSecret: "SECRETVALUE" });
    const manual = buildManualApprovalAutomationConfig({ giltzaBaseUrl: "https://doors.example.com" });
    expect(manual.id).toBe(created.id);
    expect(manual.alias).toBe(created.alias);
    expect(manual.triggers).toEqual(created.triggers);
    expect(manual.mode).toBe(created.mode);
    const createdCall = (created.actions as any)[0].choose[0].sequence[0];
    const manualCall = (manual.actions as any)[0].choose[0].sequence[0];
    expect(manualCall.action).toBe(createdCall.action);
    expect(manualCall.data.request_id).toBe(createdCall.data.request_id);
    expect(manualCall.data).toEqual({ request_id: "{{ trigger.event.data.tag }}" });
    expect(createdCall.data.authorization).toBe("Bearer SECRETVALUE");
    expect(String(manual.description)).not.toContain(APPROVAL_AUTOMATION_MARKER);
  });

  test("isApprovalAutomationSyncFailure: any failed status (or explicit warning) only", () => {
    expect(isApprovalAutomationSyncFailure({ status: "failed", code: "ha_token_cannot_create_automation", warning: true })).toBe(true);
    expect(isApprovalAutomationSyncFailure({ status: "failed", code: "ha_rest_command_missing", warning: true })).toBe(true);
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
    const mock = createValidatingMockHa();
    const opts = { haUrl: HA, haToken: "t", giltzaBaseUrl: "https://doors.example.com", fetchFn: mock.fetchFn };
    const [a, b] = await Promise.all([syncApprovalAutomationOnSave(opts), syncApprovalAutomationOnSave(opts)]);
    expect([a.status, b.status].sort()).toEqual(["created", "unchanged"]);
    expect(mock.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});
