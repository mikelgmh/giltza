import { describe, expect, test, afterEach } from "bun:test";
import {
  HA_TIMEOUTS,
  DOMAIN_SERVICE_MAP,
  fetchHaStates,
  fetchHaVersion,
  callHaAction,
  checkHaConnection,
  MAX_APPROVAL_NOTIFY_SERVICES,
  parseStoredApprovalNotifyServices,
  encodeApprovalNotifyServices,
  validateApprovalNotifyServices,
} from "@/shared/ha-client";
import { DOMAIN_SERVICE_MAP as MAP_VIA_GILTZA, HA_TIMEOUTS as TIMEOUTS_VIA_GILTZA } from "@/shared/giltza";

// B07: single HA client surface. The old second client (src/homeassistant.ts)
// and its dead-utilities-only test file are gone (N1); this file covers the
// surviving unified surface. All network is stubbed fetch — simulated HA only.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const MOCK_STATES = [
  { entity_id: "lock.front_door", state: "locked", attributes: { friendly_name: "Front Door" } },
  { entity_id: "sensor.temperature", state: "21.5", attributes: { friendly_name: "Temp" } },
  { entity_id: "cover.garage", state: "closed", attributes: {} },
];

describe("HA_TIMEOUTS canonical values (single source)", () => {
  test("declared values: action 30s, states 15s, config 10s, probe 10s", () => {
    expect(HA_TIMEOUTS).toEqual({ actionMs: 30_000, statesMs: 15_000, configMs: 10_000, probeMs: 10_000 });
  });

  test("giltza.ts re-exports the same objects (compat surface)", () => {
    expect(MAP_VIA_GILTZA).toBe(DOMAIN_SERVICE_MAP);
    expect(TIMEOUTS_VIA_GILTZA).toBe(HA_TIMEOUTS);
  });
});

describe("DOMAIN_SERVICE_MAP single source", () => {
  test("exactly the 10 discoverable domains with their default services (B10 added script/valve/input_button)", () => {
    expect(DOMAIN_SERVICE_MAP).toEqual({
      button: "press",
      lock: "open",
      switch: "turn_on",
      cover: "open",
      scene: "turn_on",
      automation: "trigger",
      input_boolean: "turn_on",
      script: "turn_on",
      valve: "open",
      input_button: "press",
    });
  });
});

describe("fetchHaStates (unified)", () => {
  test("maps states + friendly_name (null when absent)", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: any) => {
      urls.push(String(input?.url ?? input ?? ""));
      return new Response(JSON.stringify(MOCK_STATES), { status: 200 });
    }) as typeof fetch;
    const states = await fetchHaStates("http://ha-stub.invalid", "stub-token");
    expect(urls).toEqual(["http://ha-stub.invalid/api/states"]);
    expect(states).toEqual([
      { entity_id: "lock.front_door", state: "locked", friendly_name: "Front Door" },
      { entity_id: "sensor.temperature", state: "21.5", friendly_name: "Temp" },
      { entity_id: "cover.garage", state: "closed", friendly_name: null },
    ]);
  });

  test("non-200 -> null; throw -> null; empty url -> null without calling fetch", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("Unauthorized", { status: 401 });
    }) as typeof fetch;
    expect(await fetchHaStates("http://ha-stub.invalid", "stub-token")).toBeNull();
    globalThis.fetch = (async () => {
      calls++;
      throw new Error("Network error");
    }) as typeof fetch;
    expect(await fetchHaStates("http://ha-stub.invalid", "stub-token")).toBeNull();
    const before = calls;
    expect(await fetchHaStates("", "stub-token")).toBeNull();
    expect(calls).toBe(before);
  });
});

describe("fetchHaVersion (unified)", () => {
  test("returns version string; garbage/non-200/empty url -> null", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 })) as typeof fetch;
    expect(await fetchHaVersion("http://ha-stub.invalid", "t")).toBe("2026.1.0");
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    expect(await fetchHaVersion("http://ha-stub.invalid", "t")).toBeNull();
    expect(await fetchHaVersion("", "t")).toBeNull();
  });
});

describe("checkHaConnection (unified probe for /status)", () => {
  test("200 -> true (GET /api/); 401 -> false; throw -> false; empty url -> false without fetch", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: any) => {
      urls.push(String(input?.url ?? input ?? ""));
      return new Response("OK", { status: 200 });
    }) as typeof fetch;
    expect(await checkHaConnection("http://ha-stub.invalid", "t")).toBe(true);
    expect(urls).toEqual(["http://ha-stub.invalid/api/"]);

    globalThis.fetch = (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;
    expect(await checkHaConnection("http://ha-stub.invalid", "t")).toBe(false);

    globalThis.fetch = (async () => {
      throw new Error("Network error");
    }) as typeof fetch;
    expect(await checkHaConnection("http://ha-stub.invalid", "t")).toBe(false);

    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("OK", { status: 200 });
    }) as typeof fetch;
    expect(await checkHaConnection("", "t")).toBe(false);
    expect(calls).toBe(0);
  });
});

describe("approval notify target lists (parse/encode/validate)", () => {
  test("cap is 10", () => {
    expect(MAX_APPROVAL_NOTIFY_SERVICES).toBe(10);
  });

  test("legacy single stored value parses as a one-element list (backward compatible)", () => {
    expect(parseStoredApprovalNotifyServices("notify/mobile_app_phone")).toEqual(["notify/mobile_app_phone"]);
    expect(parseStoredApprovalNotifyServices(" Notify/MOBILE_APP_Phone ")).toEqual(["notify/mobile_app_phone"]);
    expect(parseStoredApprovalNotifyServices(null)).toEqual([]);
    expect(parseStoredApprovalNotifyServices(undefined)).toEqual([]);
    expect(parseStoredApprovalNotifyServices("")).toEqual([]);
    expect(parseStoredApprovalNotifyServices("   ")).toEqual([]);
    expect(parseStoredApprovalNotifyServices("not-a-target")).toEqual([]);
  });

  test("JSON array stored value parses with dedupe preserving order and cap", () => {
    const stored = JSON.stringify(["notify/mobile_app_a", "notify/mobile_app_b", "notify/mobile_app_a", "garbage", "notify/mobile_app_c"]);
    expect(parseStoredApprovalNotifyServices(stored)).toEqual([
      "notify/mobile_app_a",
      "notify/mobile_app_b",
      "notify/mobile_app_c",
    ]);
    const many = Array.from({ length: 12 }, (_, i) => `notify/mobile_app_${i}`);
    expect(parseStoredApprovalNotifyServices(JSON.stringify(many))).toEqual(many.slice(0, 10));
    expect(parseStoredApprovalNotifyServices(["notify/mobile_app_a", "notify/mobile_app_a"])).toEqual(["notify/mobile_app_a"]);
  });

  test("comma-separated stored value parses as a list", () => {
    expect(parseStoredApprovalNotifyServices("notify/mobile_app_a, notify/mobile_app_b")).toEqual([
      "notify/mobile_app_a",
      "notify/mobile_app_b",
    ]);
  });

  test("encode: none -> null, one -> plain legacy string, several -> JSON array that round-trips", () => {
    expect(encodeApprovalNotifyServices([])).toBeNull();
    expect(encodeApprovalNotifyServices(["notify/mobile_app_phone"])).toBe("notify/mobile_app_phone");
    const encoded = encodeApprovalNotifyServices(["notify/mobile_app_a", "notify/mobile_app_b"]);
    expect(encoded).toBe(JSON.stringify(["notify/mobile_app_a", "notify/mobile_app_b"]));
    expect(parseStoredApprovalNotifyServices(encoded)).toEqual(["notify/mobile_app_a", "notify/mobile_app_b"]);
  });

  test("validate accepts plural list, legacy string, comma string and JSON string (deduped, normalized)", () => {
    expect(validateApprovalNotifyServices(["Notify/MOBILE_APP_Phone", "notify/mobile_app_phone", "notify/mobile_app_tablet"])).toEqual({
      ok: true,
      list: ["notify/mobile_app_phone", "notify/mobile_app_tablet"],
    });
    expect(validateApprovalNotifyServices("notify/mobile_app_phone")).toEqual({ ok: true, list: ["notify/mobile_app_phone"] });
    expect(validateApprovalNotifyServices("notify/mobile_app_a, notify/mobile_app_b")).toEqual({
      ok: true,
      list: ["notify/mobile_app_a", "notify/mobile_app_b"],
    });
    expect(validateApprovalNotifyServices('["notify/mobile_app_a"]')).toEqual({ ok: true, list: ["notify/mobile_app_a"] });
    expect(validateApprovalNotifyServices(null)).toEqual({ ok: true, list: [] });
    expect(validateApprovalNotifyServices(undefined)).toEqual({ ok: true, list: [] });
    expect(validateApprovalNotifyServices("")).toEqual({ ok: true, list: [] });
    expect(validateApprovalNotifyServices([])).toEqual({ ok: true, list: [] });
  });

  test("validate rejects malformed entries, empty entries, non-strings and over-cap lists", () => {
    expect(validateApprovalNotifyServices(["mobile_app_phone"]).ok).toBe(false);
    expect(validateApprovalNotifyServices(["notify/"]).ok).toBe(false);
    expect(validateApprovalNotifyServices(["notify/mobile_app_a", ""]).ok).toBe(false);
    expect(validateApprovalNotifyServices(["notify/mobile_app_a", "   "]).ok).toBe(false);
    expect(validateApprovalNotifyServices([42]).ok).toBe(false);
    expect(validateApprovalNotifyServices(42).ok).toBe(false);
    expect(validateApprovalNotifyServices("notify/mobile_app_a,,notify/mobile_app_b").ok).toBe(false);
    const eleven = Array.from({ length: 11 }, (_, i) => `notify/mobile_app_${i}`);
    expect(validateApprovalNotifyServices(eleven).ok).toBe(false);
    // Duplicates do not count towards the cap (dedupe happens first).
    expect(validateApprovalNotifyServices([...eleven.slice(0, 10), eleven[0]])).toEqual({ ok: true, list: eleven.slice(0, 10) });
  });
});

describe("callHaAction (unified actuation)", () => {
  test("200 -> success; non-200 keeps HTTP status server-side; network throw -> Fetch error", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: any) => {
      urls.push(String(input?.url ?? input ?? ""));
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;
    expect(await callHaAction("http://ha-stub.invalid", "t", "lock.test", "lock", "open")).toEqual({ success: true });
    expect(urls).toEqual(["http://ha-stub.invalid/api/services/lock/open"]);

    globalThis.fetch = (async () => new Response("Service unavailable", { status: 503 })) as typeof fetch;
    const failed = await callHaAction("http://ha-stub.invalid", "t", "lock.test", "lock", "open");
    expect(failed.success).toBe(false);
    expect(failed.error).toContain("HTTP 503");

    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    const net = await callHaAction("http://ha-stub.invalid", "t", "lock.test", "lock", "open");
    expect(net.success).toBe(false);
    expect(net.error).toContain("Fetch error");

    expect(await callHaAction("", "t", "lock.test", "lock", "open")).toEqual({
      success: false,
      error: "HA_URL is not set",
    });
  });
});
