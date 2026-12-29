import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { getGuestBySlug, deleteGuest, setConfig } from "@/db";
import { createGuestFromBody } from "@/shared/guest-api";

// Approval notify-target selection on the create core, against SIMULATED
// HA only (stubbed global fetch; nothing external is ever called):
//  - plural list stored deduped; legacy singular string works; off -> none
//  - invalid/empty-entry/over-cap input rejected (400 invalid_body)
//  - creating an approval access performs NO Home Assistant automation
//    writes: the URI-notification design needs no HA configuration step
//    (regression pin for the removed automation machinery).

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN, EXTERNAL_URL: process.env.EXTERNAL_URL };

let haCalls: string[] = [];

beforeAll(async () => {
  delete process.env.HA_URL;
  delete process.env.HA_TOKEN;
  delete process.env.EXTERNAL_URL;
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  await setConfig("external_url", "https://giltza.example");
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input ?? "");
    haCalls.push(url);
    return new Response("stub", { status: 404 });
  }) as typeof fetch;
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
  } catch {}
});

describe("create core: approvalNotifyServices round-trip", () => {
  test("plural list is stored deduped; legacy singular string works; off means none", async () => {
    haCalls = [];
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
    // No automation sync rides along anymore, and no HA call was made.
    expect(plural.body.approvalAutomation).toBeUndefined();
    expect(haCalls).toEqual([]);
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
  });
});
