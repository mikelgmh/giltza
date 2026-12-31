import { describe, it, expect, afterAll, afterEach, mock, spyOn } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

// Isolate from other test files sharing this process: HA env vars would leak
// into the effective config (explicitEntry reads them live).
const savedHaUrl = process.env.HA_URL;
const savedHaToken = process.env.HA_TOKEN;
delete process.env.HA_URL;
delete process.env.HA_TOKEN;
const savedSessionSecret = process.env.SESSION_SECRET;
delete process.env.SESSION_SECRET;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
  if (savedHaUrl === undefined) delete process.env.HA_URL; else process.env.HA_URL = savedHaUrl;
  if (savedHaToken === undefined) delete process.env.HA_TOKEN; else process.env.HA_TOKEN = savedHaToken;
  if (savedSessionSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = savedSessionSecret;
  const { setConfig } = await import("@/db");
  for (const k of ["ha_url", "ha_token", "external_url", "trusted_proxies", "setup_seen"]) {
    try { await setConfig(k, ""); } catch {}
  }
  try {
    const { deleteAllLocalAccounts } = await import("@/db/local-account");
    await deleteAllLocalAccounts();
  } catch {}
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
  } catch {}
});

afterEach(() => {
  mock.restore();
});

type Cookies = { get: (name: string) => { value: string } | undefined };

async function adminCookies(): Promise<Cookies> {
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

const noCookies: Cookies = { get: () => undefined };

function explicit(over: Record<string, string> = {}) {
  return {
    haUrl: "",
    haUrlSource: "none" as const,
    haToken: "",
    haTokenSource: "none" as const,
    externalUrl: "",
    externalUrlSource: "none" as const,
    managedByAddon: false,
    ...over,
  };
}

async function clearSetupKeys() {
  const { setConfig } = await import("@/db");
  for (const k of ["ha_url", "ha_token", "external_url", "trusted_proxies", "setup_seen"]) {
    await setConfig(k, "");
  }
  const { deleteAllLocalAccounts } = await import("@/db/local-account");
  await deleteAllLocalAccounts();
}

const STRONG = "ClaveSegura1!";

async function createTestAccount(username = "owner") {
  const { createLocalAccount } = await import("@/db/local-account");
  await createLocalAccount(username, STRONG);
}

describe("validateSetupInput", () => {
  it("accepts haUrl + haToken and normalizes externalUrl", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    const r = validateSetupInput({
      haUrl: "https://ha.test:8123/",
      haToken: "tok",
      externalUrl: "https://puertas.example.com///",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.haUrl).toBe("https://ha.test:8123");
      expect(r.value.haToken).toBe("tok");
      expect(r.value.externalUrl).toBe("https://puertas.example.com");
    }
  });

  it("accepts a valid adminTheme and rejects unknown ids", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    const ok = validateSetupInput({ adminTheme: "ocean" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.adminTheme).toBe("ocean");
    const bogus = validateSetupInput({ adminTheme: "bogus-xyz" });
    expect(bogus.ok).toBe(false);
    if (!bogus.ok) expect(bogus.errors.some((e) => e.field === "adminTheme")).toBe(true);
    expect(validateSetupInput({ adminTheme: 42 }).ok).toBe(false);
    expect(validateSetupInput({ adminTheme: "Ocean" }).ok).toBe(false);
  });

  it("rejects unknown fields and empty updates", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    // Unknown fields (bot-era or otherwise) → "Nothing to update".
    expect(validateSetupInput({ botToken: "123:ABC" }).ok).toBe(false);
    expect(validateSetupInput({ adminId: "123" }).ok).toBe(false);
    expect(validateSetupInput({ language: "es" }).ok).toBe(false);
    expect(validateSetupInput({}).ok).toBe(false);
    expect(validateSetupInput(null).ok).toBe(false);
    expect(validateSetupInput({ haUrl: "not-a-url" }).ok).toBe(false);
    expect(validateSetupInput({ externalUrl: "ftp://x" }).ok).toBe(false);
    expect(validateSetupInput({ haToken: "   " }).ok).toBe(false);
  });

  it("accepts a local account pair and rejects weak/incomplete ones", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    const ok = validateSetupInput({ localUsername: "Owner", localPassword: STRONG });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.localUsername).toBe("Owner");
      expect(ok.value.localPassword).toBe(STRONG);
    }
    const weak = validateSetupInput({ localUsername: "owner", localPassword: "weak" });
    expect(weak.ok).toBe(false);
    if (!weak.ok) expect(weak.errors.map((e) => e.field)).toContain("localPassword");
    const unpaired = validateSetupInput({ localUsername: "owner" });
    expect(unpaired.ok).toBe(false);
    const badUser = validateSetupInput({ localUsername: "x", localPassword: STRONG });
    expect(badUser.ok).toBe(false);
    if (!badUser.ok) expect(badUser.errors.map((e) => e.field)).toContain("localUsername");
  });

  it("accepts and normalizes trustedProxies, rejects garbage", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    const ok = validateSetupInput({ trustedProxies: " 172.30.33.5, proxy.lan " });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.trustedProxies).toBe("172.30.33.5, proxy.lan");
    expect(validateSetupInput({ trustedProxies: "" }).ok).toBe(true);
    expect(validateSetupInput({ trustedProxies: "1.2.3.4,,5.6.7.8" }).ok).toBe(false);
    expect(validateSetupInput({ trustedProxies: "evil host" }).ok).toBe(false);
    expect(validateSetupInput({ trustedProxies: 42 as any }).ok).toBe(false);
  });
});

describe("computeSetupStatus (guest-links only)", () => {
  it("asks for the public URL on a fresh add-on install (first-run wizard)", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(
      computeSetupStatus({ haUrl: "", haToken: "", managedByAddon: true, externalUrl: "", setupSeen: false }),
    ).toEqual({ complete: false, missing: ["web"] });
  });

  it("is complete in the add-on once the wizard was seen or the URL is set", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(
      computeSetupStatus({ haUrl: "", haToken: "", managedByAddon: true, externalUrl: "", setupSeen: true }),
    ).toEqual({ complete: true, missing: [] });
    expect(
      computeSetupStatus({ haUrl: "", haToken: "", managedByAddon: true, externalUrl: "https://x.example.com", setupSeen: false }),
    ).toEqual({ complete: true, missing: [] });
  });

  it("requires HA url+token outside the add-on, then the wizard visit", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(computeSetupStatus({ haUrl: "", haToken: "", managedByAddon: false, externalUrl: "", setupSeen: false })).toEqual({
      complete: false,
      missing: ["haUrl", "haToken"],
    });
    expect(
      computeSetupStatus({ haUrl: "https://ha.test", haToken: "t", managedByAddon: false, externalUrl: "", setupSeen: false }),
    ).toEqual({ complete: false, missing: ["web"] });
    expect(
      computeSetupStatus({ haUrl: "https://ha.test", haToken: "t", managedByAddon: false, externalUrl: "", setupSeen: true }),
    ).toEqual({ complete: true, missing: [] });
  });

  it("requires the local account standalone (never in add-on mode)", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(
      computeSetupStatus({ haUrl: "https://ha.test", haToken: "t", managedByAddon: false, externalUrl: "", setupSeen: true, localAccount: false }),
    ).toEqual({ complete: false, missing: ["localAccount"] });
    expect(
      computeSetupStatus({ haUrl: "", haToken: "", managedByAddon: false, externalUrl: "", setupSeen: false, localAccount: false }),
    ).toEqual({ complete: false, missing: ["haUrl", "haToken", "localAccount"] });
    expect(
      computeSetupStatus({ haUrl: "", haToken: "", managedByAddon: true, externalUrl: "", setupSeen: true, localAccount: false }),
    ).toEqual({ complete: true, missing: [] });
    expect(
      computeSetupStatus({ haUrl: "https://ha.test", haToken: "t", managedByAddon: false, externalUrl: "", setupSeen: true, localAccount: true }),
    ).toEqual({ complete: true, missing: [] });
  });
});

describe("getEffectiveConfig", () => {
  it("fills gaps from DB and tracks sources", async () => {
    const { setConfig } = await import("@/db");
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    await setConfig("ha_url", "https://ha.test");
    const eff = await getEffectiveConfig(explicit());
    expect(eff.haUrl).toBe("https://ha.test");
    expect(eff.haToken).toBe("");
    expect(eff.sources.haUrl).toBe("db");
    expect(eff.sources.haToken).toBe("none");
  });

  it("explicit values win over DB", async () => {
    const { setConfig } = await import("@/db");
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    await setConfig("ha_url", "https://db.test");
    const eff = await getEffectiveConfig(explicit({ haUrl: "https://env.test", haUrlSource: "env" }));
    expect(eff.haUrl).toBe("https://env.test");
    expect(eff.sources.haUrl).toBe("env");
  });

  it("applies the Supervisor default URL in add-on mode", async () => {
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    const eff = await getEffectiveConfig(explicit({ managedByAddon: true }));
    expect(eff.haUrl).toBe("http://supervisor/core");
    expect(eff.sources.haUrl).toBe("env");
  });
});

describe("probes", () => {
  it("probeHa returns the version on success", async () => {
    const { probeHa } = await import("@/shared/setup");
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }));
    expect(await probeHa("https://ha.test", "tok")).toEqual({ ok: true, version: "2026.1.0" });
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ message: "nope" }), { status: 200 }));
    expect((await probeHa("https://ha.test", "tok")).ok).toBe(false);
    globalThis.fetch = mock(async () => new Response("Unauthorized", { status: 401 }));
    expect((await probeHa("https://ha.test", "tok")).ok).toBe(false);
  });

  it("probeHaAdmin maps the injected admin check", async () => {
    const { probeHaAdmin } = await import("@/shared/setup");
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }));
    expect(await probeHaAdmin("https://ha.test", "tok", async () => true)).toEqual({ ok: true, isAdmin: true });
    expect(await probeHaAdmin("https://ha.test", "tok", async () => false)).toEqual({ ok: true, isAdmin: false });
    expect(await probeHaAdmin("https://ha.test", "tok", async () => null)).toEqual({ ok: true, isAdmin: null });
    globalThis.fetch = mock(async () => new Response("Unauthorized", { status: 401 }));
    expect((await probeHaAdmin("https://ha.test", "bad", async () => true)).ok).toBe(false);
  });
});

describe("GET /api/giltza/setup", () => {
  it("is public while setup is incomplete (fresh install shows the wizard)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    await clearSetupKeys();
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.complete).toBe(false);
    expect(body.missing).toContain("haUrl");
    expect(typeof body.values.haUrl).toBe("string");
    expect(typeof body.values.haTokenSet).toBe("boolean");
    expect(body.values.haToken).toBeUndefined();
    expect(body.values.localAccountSet).toBe(false);
    expect(body.missing).toContain("localAccount");
  });

  it("anonymous incomplete GET is redacted: no haUrl, externalUrl or trustedProxies (M4)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const { setConfig } = await import("@/db");
    await clearSetupKeys();
    await setConfig("ha_url", "https://ha.secret.test");
    await setConfig("ha_token", "tok");
    await setConfig("external_url", "https://puertas.secret.test");
    await setConfig("trusted_proxies", "10.1.1.1");
    // setup_seen stays unset and no local account: incomplete, so the
    // anonymous wizard bootstrap is allowed… but only redacted.
    const anon = (await GET({
      request: new Request("http://localhost/api/giltza/setup"),
      cookies: noCookies,
    } as any)) as Response;
    expect(anon.status).toBe(200);
    const anonBody = (await anon.json()) as any;
    expect(anonBody.complete).toBe(false);
    expect(anonBody.values.haUrl).toBe("");
    expect(anonBody.values.externalUrl).toBe("");
    expect(anonBody.values.trustedProxies).toBe("");
    expect(anonBody.values.haToken).toBeUndefined();
    // The minimum the wizard needs still arrives.
    expect(typeof anonBody.values.haTokenSet).toBe("boolean");
    expect(typeof anonBody.values.managedByAddon).toBe("boolean");
    expect(anonBody.values.localAccountSet).toBe(false);
    // An authenticated admin still sees the real values (Ajustes).
    const cookies = await adminCookies();
    const authed = (await GET({
      request: new Request("http://localhost/api/giltza/setup"),
      cookies,
    } as any)) as Response;
    expect(authed.status).toBe(200);
    const authedBody = (await authed.json()) as any;
    expect(authedBody.values.haUrl).toBe("https://ha.secret.test");
    expect(authedBody.values.externalUrl).toBe("https://puertas.secret.test");
    expect(authedBody.values.trustedProxies).toBe("10.1.1.1");
    await clearSetupKeys();
  });

  it("warns loudly in the server log when setup is incomplete with a public URL configured (M2)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const { setConfig } = await import("@/db");
    await clearSetupKeys();
    await setConfig("external_url", "https://warn-m2.example.com");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const request = new Request("http://localhost/api/giltza/setup");
      const res = (await GET({ request, cookies: noCookies } as any)) as Response;
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).complete).toBe(false);
      const messages = warn.mock.calls.map((c: any[]) => String(c[0]));
      expect(messages.some((m) => m.includes("setup is incomplete") && m.includes("warn-m2.example.com"))).toBe(true);
    } finally {
      warn.mockRestore();
      await clearSetupKeys();
    }
  });

  it("returns 403 without admin auth once setup is complete", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const { setConfig } = await import("@/db");
    await clearSetupKeys();
    await createTestAccount();
    await setConfig("ha_url", "https://ha.test");
    await setConfig("ha_token", "tok");
    await setConfig("setup_seen", "1");
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
  });

  it("returns 200 with the setup shape when logged in (no secrets)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(typeof body.complete).toBe("boolean");
    expect(Array.isArray(body.missing)).toBe(true);
    expect(typeof body.values.haUrl).toBe("string");
    expect(typeof body.values.haTokenSet).toBe("boolean");
    expect(typeof body.values.managedByAddon).toBe("boolean");
    expect(body.values.haToken).toBeUndefined();
    expect(body.values.botToken).toBeUndefined();
    expect(body.values.adminId).toBeUndefined();
  });

  it("reports the observed proxy candidate as suggestedProxy (never auto-trusted)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const { getClientIp, getSuggestedProxy, resetObservedProxies } = await import("@/shared/giltza");
    const cookies = await adminCookies();
    resetObservedProxies();
    const fwd = new Request("http://localhost/api/x", { headers: { "x-forwarded-for": "9.9.9.9" } });
    expect(getClientIp(fwd, "172.30.33.9")).toBe("172.30.33.9");
    expect(getSuggestedProxy()).toBe("172.30.33.9");
    const res = (await GET({ request: new Request("http://localhost/api/giltza/setup"), cookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.values.suggestedProxy).toBe("172.30.33.9");
    // The candidate is only a hint: headers from it are still ignored.
    expect(getClientIp(fwd, "172.30.33.9")).toBe("172.30.33.9");
    resetObservedProxies();
  });
});

describe("PUT /api/giltza/setup", () => {
  it("returns 403 without admin auth", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ haUrl: "https://ha.test" }),
    });
    const res = (await PUT({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
  });

  it("returns 400 invalid_body for a bad haUrl and saves nothing", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ haUrl: "not-a-url" }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.code).toBe("invalid_body");
    expect(await getConfig("ha_url")).toBe("");
  });

  it("dryRun validates without saving", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }),
    );
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ haUrl: "https://ha.test", haToken: "tok", dryRun: true }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).haVersion).toBe("2026.1.0");
    expect(await getConfig("ha_url")).toBe("");
  });

  it("saves HA + public URL and reports complete", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    await createTestAccount();
    globalThis.fetch = mock(async (url: any) => {
      if (String(url).includes("/api/config")) {
        return new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 });
      }
      throw new Error("unexpected fetch: " + String(url));
    });
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({
        haUrl: "https://ha.test",
        haToken: "tok",
        externalUrl: "https://puertas.example.com/",
      }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.complete).toBe(true);
    expect(body.missing).toEqual([]);
    expect(body.restartNeeded).toBeUndefined();
    expect(await getConfig("ha_url")).toBe("https://ha.test");
    expect(await getConfig("external_url")).toBe("https://puertas.example.com");
    await clearSetupKeys();
  });

  it("saves trustedProxies and reports them back, applying instantly", async () => {
    const { PUT, GET } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    const { getClientIp } = await import("@/shared/giltza");
    await clearSetupKeys();
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ trustedProxies: "10.9.9.9, proxy.lan" }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    expect(await getConfig("trusted_proxies")).toBe("10.9.9.9, proxy.lan");
    const getRes = (await GET({ request: new Request("http://localhost/api/giltza/setup"), cookies } as any)) as Response;
    const body = (await getRes.json()) as any;
    expect(body.values.trustedProxies).toBe("10.9.9.9, proxy.lan");
    // In-memory limiter set must have picked it up without a restart.
    const fwd = new Request("http://localhost/api/x", { headers: { "x-forwarded-for": "1.2.3.4" } });
    expect(getClientIp(fwd, "10.9.9.9")).toBe("1.2.3.4");
    expect(getClientIp(fwd, "10.9.9.8")).toBe("10.9.9.8");
    // Restore + refresh the in-memory set for the rest of the suite.
    const resetReq = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ trustedProxies: "" }),
    });
    expect(((await PUT({ request: resetReq, cookies } as any)) as Response).status).toBe(200);
    await clearSetupKeys();
  });

  it("marks setup seen on any save, even with an empty URL (skip)", async () => {
    const { PUT, GET } = await import("@/web/pages/api/giltza/setup");
    const { getConfig, setConfig } = await import("@/db");
    await clearSetupKeys();
    await createTestAccount();
    await setConfig("ha_url", "https://ha.test");
    await setConfig("ha_token", "tok");
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ externalUrl: "" }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    expect(await getConfig("setup_seen")).toBe("1");
    // ...and the setup now reports complete.
    const getRes = (await GET({ request: new Request("http://localhost/api/giltza/setup"), cookies } as any)) as Response;
    const body = (await getRes.json()) as any;
    expect(body.complete).toBe(true);
    expect(body.missing).toEqual([]);
    await clearSetupKeys();
  });

  it("step 2 HA save requires a session: unauthenticated PUT is 403 and saves nothing", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    const { hasLocalAccount } = await import("@/db/local-account");
    await clearSetupKeys();
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }));
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ haUrl: "https://ha.test", haToken: "tok", externalUrl: "" }),
    });
    const res = (await PUT({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
    expect(await getConfig("ha_url")).toBe("");
    expect(await hasLocalAccount()).toBe(false);
    await clearSetupKeys();
  });

  it("authenticated PUT saves HA but never creates the local account (step 1 owns that)", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    const { hasLocalAccount } = await import("@/db/local-account");
    await clearSetupKeys();
    globalThis.fetch = mock(async (url: any) => {
      if (String(url).includes("/api/config")) {
        return new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 });
      }
      throw new Error("unexpected fetch: " + String(url));
    });
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        haUrl: "https://ha.test",
        haToken: "tok-once",
        externalUrl: "",
      }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.localAccountCreated).toBeUndefined();
    expect(body.values.haToken).toBeUndefined();
    expect(body.values.localAccountSet).toBe(false);
    // Setup stays incomplete until step 1 created the account.
    expect(body.complete).toBe(false);
    expect(body.missing).toEqual(["localAccount"]);
    expect(await getConfig("ha_url")).toBe("https://ha.test");
    expect(await getConfig("ha_token")).toBe("tok-once");
    expect(await hasLocalAccount()).toBe(false);
    await clearSetupKeys();
  });

  it("PUT rejects local-account fields outright (creation only via create-local-account)", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    const { hasLocalAccount } = await import("@/db/local-account");
    await clearSetupKeys();
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }));
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        haUrl: "https://ha.test",
        haToken: "tok",
        externalUrl: "",
        localUsername: "Owner",
        localPassword: STRONG,
      }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).field).toBe("localUsername");
    expect(await getConfig("ha_url")).toBe("");
    expect(await hasLocalAccount()).toBe(false);
    await clearSetupKeys();
  });

  it("unauthenticated dryRun is also 403 (the HA step only runs under a session)", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }));
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ haUrl: "https://ha.test", haToken: "tok", dryRun: true }),
    });
    const res = (await PUT({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
    expect(await getConfig("ha_url")).toBe("");
    await clearSetupKeys();
  });
});
