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
import {
  notifyExpiringSoon,
  resetNotifyDedupeForTests,
  buildOpenResultNotifyPayload,
  buildFirstDeviceBindNotifyPayload,
  buildExpiringSoonNotifyPayload,
} from "@/shared/admin-notify";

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

async function callOpen(
  s: Setup,
  body: Record<string, unknown> = {},
  keyOverride?: string,
  extraHeaders: Record<string, string> = {},
) {
  const { POST } = await import("@/web/pages/api/giltza/open");
  const req = new Request("http://localhost/api/giltza/open", {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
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
      // Door named by its entities-record name, never the raw entity_id.
      expect(notifyCalls[0].body.message).toContain("Puerta B08");
      expect(notifyCalls[0].body.message).not.toContain(s.entity.entity_id);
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

// Sibling notification builders: same language/door-name contract as the
// approval notification (buildApprovalNotifyPayload). Pure-builder unit
// tests assert en/de title+body, door-by-name with entity_id fallback,
// and default-locale fallback; integration tests prove the HTTP callers
// thread lang cookie / Accept-Language through.
describe("sibling notify builders: language + door name (unit)", () => {
  const openBase = {
    slug: "unit-guest",
    entityId: "button.efijefi_erfref_erfer",
    entityName: "Intercom",
    success: true,
    code: "ok_verified",
    verified: true,
    deviceLabel: "Móvil",
  };

  test("open result: en/de titles+bodies, door by name (never button.*), verified/unverified wording, code verbatim", () => {
    expect(buildOpenResultNotifyPayload({ ...openBase, lang: "en" })).toEqual({
      title: "Giltza: door opened",
      message: "Intercom · verified · Móvil · link unit-guest",
    });
    expect(buildOpenResultNotifyPayload({ ...openBase, lang: "de-DE" })).toEqual({
      title: "Giltza: Tür geöffnet",
      message: "Intercom · verifiziert · Móvil · Link unit-guest",
    });
    expect(buildOpenResultNotifyPayload({ ...openBase, verified: false, lang: "en" })?.message).toBe(
      "Intercom · accepted (not verified) · Móvil · link unit-guest",
    );
    expect(buildOpenResultNotifyPayload({ ...openBase, verified: undefined, lang: "de" })?.message).toBe(
      "Intercom · akzeptiert (nicht verifiziert) · Móvil · Link unit-guest",
    );
    // Failure: the persisted audit code stays verbatim in every locale.
    const failBase = { ...openBase, success: false, verified: undefined, code: "ha_error" };
    expect(buildOpenResultNotifyPayload({ ...failBase, lang: "en" })).toEqual({
      title: "Giltza: opening failed",
      message: "Intercom · ha_error · Móvil · link unit-guest",
    });
    expect(buildOpenResultNotifyPayload({ ...failBase, lang: "de" })).toEqual({
      title: "Giltza: Öffnen fehlgeschlagen",
      message: "Intercom · ha_error · Móvil · Link unit-guest",
    });
    // Irrelevant failure codes still never notify (builder null).
    expect(buildOpenResultNotifyPayload({ ...failBase, code: "outside_area", lang: "de" })).toBeNull();
  });

  test("open result: empty/missing door name falls back to entity_id; unsupported lang falls back to en", () => {
    for (const entityName of ["", "   ", null, undefined] as const) {
      const payload = buildOpenResultNotifyPayload({ ...openBase, entityName, lang: "en" });
      expect(payload?.message).toContain("button.efijefi_erfref_erfer · verified");
    }
    for (const lang of ["xx", "", null, undefined] as const) {
      const payload = buildOpenResultNotifyPayload({ ...openBase, lang });
      expect(payload?.title).toBe("Giltza: door opened");
      expect(payload?.message).not.toContain("puerta abierta");
    }
  });

  test("first device bind: en/de titles+bodies, guest name when supplied, slug-only wording otherwise", () => {
    const named = { slug: "unit-guest", guestName: "Unit Guest" };
    expect(buildFirstDeviceBindNotifyPayload({ ...named, lang: "en" })).toEqual({
      title: "Giltza: device linked",
      message: "Unit Guest (unit-guest) · first device linked",
    });
    expect(buildFirstDeviceBindNotifyPayload({ ...named, lang: "de" })).toEqual({
      title: "Giltza: Gerät verknüpft",
      message: "Unit Guest (unit-guest) · erstes Gerät verknüpft",
    });
    for (const guestName of ["", "   ", null, undefined] as const) {
      expect(buildFirstDeviceBindNotifyPayload({ slug: "unit-guest", guestName, lang: "en" }).message).toBe(
        "First device linked to link unit-guest",
      );
      expect(buildFirstDeviceBindNotifyPayload({ slug: "unit-guest", guestName, lang: "de" }).message).toBe(
        "Erstes Gerät mit Link unit-guest verknüpft",
      );
    }
    expect(buildFirstDeviceBindNotifyPayload({ ...named, lang: "xx" }).title).toBe("Giltza: device linked");
  });

  test("expiring soon: en/de titles+bodies; unsupported/missing lang falls back to en (no entity is named here)", () => {
    const base = { guestName: "Unit Guest", slug: "unit-guest", expiresAt: "2026-01-02 03:04:05" };
    expect(buildExpiringSoonNotifyPayload({ ...base, lang: "en" })).toEqual({
      title: "Giltza: link expiring soon",
      message: "Unit Guest (unit-guest) expires on 2026-01-02 03:04:05",
    });
    expect(buildExpiringSoonNotifyPayload({ ...base, lang: "de" })).toEqual({
      title: "Giltza: Link läuft bald ab",
      message: "Unit Guest (unit-guest) läuft am 2026-01-02 03:04:05 ab",
    });
    for (const lang of ["xx", "", null, undefined] as const) {
      expect(buildExpiringSoonNotifyPayload({ ...base, lang }).title).toBe("Giltza: link expiring soon");
    }
  });
});

describe("sibling notify callers: request language threaded (integration)", () => {
  test("POST /open success with lang cookie de -> German door-opened notification naming the door", async () => {
    const s = await makeSetup();
    onService = () => {
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    };
    try {
      const { status } = await callOpen(s, {}, undefined, { cookie: "lang=de" });
      expect(status).toBe(200);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.title).toBe("Giltza: Tür geöffnet");
      expect(notifyCalls[0].body.message).toContain("Puerta B08 · verifiziert");
      expect(notifyCalls[0].body.message).not.toContain(s.entity.entity_id);
    } finally {
      await cleanup(s);
    }
  });

  test("POST /open HA failure with Accept-Language only -> German opening-failed notification naming the door", async () => {
    const s = await makeSetup();
    onService = () => new Response("boom", { status: 500 });
    try {
      const { status } = await callOpen(s, {}, undefined, { "accept-language": "de-DE,de;q=0.9" });
      expect(status).toBe(500);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.title).toBe("Giltza: Öffnen fehlgeschlagen");
      expect(notifyCalls[0].body.message).toContain("Puerta B08 · ha_error");
      expect(notifyCalls[0].body.message).not.toContain(s.entity.entity_id);
    } finally {
      await cleanup(s);
    }
  });

  test("POST /open failure: lang cookie wins over Accept-Language", async () => {
    const s = await makeSetup();
    try {
      const { status } = await callOpen(s, {}, `foreign-key-${s.guest.slug}`, {
        cookie: "lang=fr",
        "accept-language": "de-DE,de;q=0.9",
      });
      expect(status).toBe(403);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.title).toBe("Giltza: ouverture échouée");
      expect(notifyCalls[0].body.message).toContain("Puerta B08 · device_not_registered");
      expect(notifyCalls[0].body.message).not.toContain(s.entity.entity_id);
    } finally {
      await cleanup(s);
    }
  });

  test("first device bind endpoint with lang cookie de -> German notification with guest name", async () => {
    const s = await makeSetup({ register: false });
    try {
      const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
      const req = new Request(`http://localhost/api/giltza/guests/${s.guest.slug}/devices`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "B08 test", cookie: "lang=de" },
        body: JSON.stringify({ deviceKey: s.key }),
      });
      const res = (await POST({ params: { slug: s.guest.slug }, request: req, clientAddress: s.ip } as any)) as Response;
      expect(res.status).toBe(201);
      expect(notifyCalls).toHaveLength(1);
      expect(notifyCalls[0].body.title).toBe("Giltza: Gerät verknüpft");
      expect(notifyCalls[0].body.message).toBe(`B08 Guest (${s.guest.slug}) · erstes Gerät verknüpft`);
    } finally {
      await cleanup(s);
    }
  });

  test("expiry-soon cron pass -> default locale (en), never hardcoded Spanish (no request signal exists)", async () => {
    const soon = new Date(Date.now() + 12 * 3600_000).toISOString();
    const s = await makeSetup({ expiresAt: soon });
    try {
      const sent = await notifyExpiringSoon(new Date());
      expect(sent).toBeGreaterThanOrEqual(1);
      // The pass is global (shared test DB may hold other guests), so
      // assert on THIS guest's notification wherever it landed.
      const call = notifyCalls.find((c) => String(c.body?.message ?? "").includes(s.guest.slug));
      expect(call).toBeDefined();
      expect(call!.body.title).toBe("Giltza: link expiring soon");
      expect(call!.body.message).toContain(`B08 Guest (${s.guest.slug})`);
      expect(call!.body.message).toContain(soon);
      expect(call!.body.message).not.toContain("caduca");
    } finally {
      await cleanup(s);
    }
  });
});
