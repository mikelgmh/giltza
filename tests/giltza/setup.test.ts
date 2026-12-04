import { describe, it, expect, beforeAll, afterAll, afterEach, mock } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;
process.env.ADMIN_ID = "999999";

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
  const { setConfig } = await import("@/db");
  for (const k of ["bot_token", "telegram_enabled", "admin_id", "ha_url", "ha_token", "external_url"]) {
    try { await setConfig(k, ""); } catch {}
  }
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
  const { createSession } = await import("@/shared/auth");
  const { SESSION_SECRET, ADMIN_ID } = await import("@/env");
  const token = createSession(ADMIN_ID, SESSION_SECRET);
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

const noCookies: Cookies = { get: () => undefined };

function explicit(over: Record<string, string> = {}) {
  return {
    botToken: "",
    botTokenSource: "none" as const,
    adminId: "",
    adminIdSource: "none" as const,
    haUrl: "",
    haUrlSource: "none" as const,
    haToken: "",
    haTokenSource: "none" as const,
    externalUrl: "",
    externalUrlSource: "none" as const,
    telegramEnabled: "",
    telegramEnabledSource: "none" as const,
    managedByAddon: false,
    ...over,
  };
}

async function clearSetupKeys() {
  const { setConfig } = await import("@/db");
  for (const k of ["bot_token", "telegram_enabled", "admin_id", "ha_url", "ha_token", "external_url"]) {
    await setConfig(k, "");
  }
}

describe("validateSetupInput", () => {
  it("accepts telegramEnabled:false alone (web-only skip)", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    const r = validateSetupInput({ telegramEnabled: false });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.telegramEnabled).toBe(false);
  });

  it("accepts a full body and normalizes externalUrl", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    const r = validateSetupInput({
      botToken: "  123:ABC  ",
      adminId: "12345",
      haUrl: "https://ha.test:8123/",
      haToken: "tok",
      externalUrl: "https://puertas.example.com///",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.botToken).toBe("123:ABC");
      expect(r.value.adminId).toBe(12345);
      expect(r.value.haUrl).toBe("https://ha.test:8123");
      expect(r.value.externalUrl).toBe("https://puertas.example.com");
    }
  });

  it("rejects non-numeric or non-positive adminId", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    for (const adminId of ["abc", "", 0, -5, "   ", {}]) {
      const r = validateSetupInput({ adminId });
      expect(r.ok).toBe(false);
    }
  });

  it("rejects invalid URLs and empty updates", async () => {
    const { validateSetupInput } = await import("@/shared/setup");
    expect(validateSetupInput({}).ok).toBe(false);
    expect(validateSetupInput(null).ok).toBe(false);
    expect(validateSetupInput({ haUrl: "not-a-url" }).ok).toBe(false);
    expect(validateSetupInput({ externalUrl: "ftp://x" }).ok).toBe(false);
    expect(validateSetupInput({ telegramEnabled: "yes" }).ok).toBe(false);
    expect(validateSetupInput({ botToken: "   " }).ok).toBe(false);
  });
});

describe("computeSetupStatus (Telegram optional)", () => {
  it("is complete with adminId only (bot token never required)", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(
      computeSetupStatus({ adminId: 123, haUrl: "http://supervisor/core", haToken: "t", managedByAddon: true }),
    ).toEqual({ complete: true, missing: [] });
  });

  it("reports missing adminId", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(
      computeSetupStatus({ adminId: null, haUrl: "http://supervisor/core", haToken: "t", managedByAddon: true }),
    ).toEqual({ complete: false, missing: ["adminId"] });
  });

  it("requires HA url+token outside the add-on", async () => {
    const { computeSetupStatus } = await import("@/shared/setup");
    expect(computeSetupStatus({ adminId: 1, haUrl: "", haToken: "", managedByAddon: false })).toEqual({
      complete: false,
      missing: ["haUrl", "haToken"],
    });
  });
});

describe("getEffectiveConfig", () => {
  it("fills gaps from DB and tracks sources", async () => {
    const { setConfig } = await import("@/db");
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    await setConfig("admin_id", "424242");
    await setConfig("ha_url", "https://ha.test");
    const eff = await getEffectiveConfig(explicit());
    expect(eff.adminId).toBe(424242);
    expect(eff.haUrl).toBe("https://ha.test");
    expect(eff.botToken).toBe("");
    expect(eff.sources.adminId).toBe("db");
    expect(eff.sources.haUrl).toBe("db");
    expect(eff.sources.botToken).toBe("none");
    expect(eff.telegramEnabled).toBe(true);
  });

  it("explicit values win over DB", async () => {
    const { setConfig } = await import("@/db");
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    await setConfig("admin_id", "111");
    const eff = await getEffectiveConfig(explicit({ adminId: "222", adminIdSource: "env" }));
    expect(eff.adminId).toBe(222);
    expect(eff.sources.adminId).toBe("env");
  });

  it("invalid adminId resolves to null", async () => {
    const { setConfig } = await import("@/db");
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    await setConfig("admin_id", "not-a-number");
    expect((await getEffectiveConfig(explicit())).adminId).toBeNull();
  });

  it("telegram flag: explicit token enables, DB can disable", async () => {
    const { setConfig } = await import("@/db");
    const { getEffectiveConfig } = await import("@/shared/setup");
    await clearSetupKeys();
    expect((await getEffectiveConfig(explicit())).telegramEnabled).toBe(true);
    await setConfig("telegram_enabled", "0");
    const disabled = await getEffectiveConfig(explicit());
    expect(disabled.telegramEnabled).toBe(false);
    expect(disabled.sources.telegramEnabled).toBe("db");
    await setConfig("telegram_enabled", "1");
    const withToken = await getEffectiveConfig(explicit({ botToken: "tok", botTokenSource: "options" }));
    expect(withToken.telegramEnabled).toBe(true);
  });
});

describe("probes", () => {
  it("probeBotToken returns the username on success", async () => {
    const { probeBotToken } = await import("@/shared/setup");
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ ok: true, result: { username: "giltza_bot" } }), { status: 200 }),
    );
    const r = await probeBotToken("123:ABC");
    expect(r).toEqual({ ok: true, username: "giltza_bot" });
  });

  it("probeBotToken fails on Telegram rejection or network error", async () => {
    const { probeBotToken } = await import("@/shared/setup");
    globalThis.fetch = mock(async () => new Response("Unauthorized", { status: 401 }));
    expect((await probeBotToken("bad")).ok).toBe(false);
    globalThis.fetch = mock(async () => { throw new Error("boom"); });
    expect((await probeBotToken("123:ABC")).ok).toBe(false);
  });

  it("probeHa requires a version string", async () => {
    const { probeHa } = await import("@/shared/setup");
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 }));
    expect(await probeHa("https://ha.test", "tok")).toEqual({ ok: true, version: "2026.1.0" });
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ message: "nope" }), { status: 200 }));
    expect((await probeHa("https://ha.test", "tok")).ok).toBe(false);
    globalThis.fetch = mock(async () => new Response("Unauthorized", { status: 401 }));
    expect((await probeHa("https://ha.test", "tok")).ok).toBe(false);
  });
});

describe("GET /api/giltza/setup", () => {
  it("returns 403 without admin auth", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
  });

  it("returns 200 with the setup shape (no secrets)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(typeof body.complete).toBe("boolean");
    expect(Array.isArray(body.missing)).toBe(true);
    expect(typeof body.values.botTokenSet).toBe("boolean");
    expect(typeof body.values.telegramEnabled).toBe("boolean");
    expect(typeof body.values.adminId).toBe("string");
    expect(typeof body.values.haTokenSet).toBe("boolean");
    expect(typeof body.values.managedByAddon).toBe("boolean");
    expect(body.values.botToken).toBeUndefined();
    expect(body.values.haToken).toBeUndefined();
  });
});

describe("PUT /api/giltza/setup", () => {
  it("returns 403 without admin auth", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ adminId: "123" }),
    });
    const res = (await PUT({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
  });

  it("returns 400 invalid_body for a non-numeric adminId and saves nothing", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ adminId: "abc" }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.code).toBe("invalid_body");
    expect(await getConfig("admin_id")).toBe("");
  });

  it("rejects botToken together with telegramEnabled:false", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ telegramEnabled: false, botToken: "123:ABC" }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("invalid_body");
  });

  it("dryRun validates without saving", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    globalThis.fetch = mock(async (url: any) => {
      if (String(url).startsWith("https://api.telegram.org")) {
        return new Response(JSON.stringify({ ok: true, result: { username: "giltza_bot" } }), { status: 200 });
      }
      throw new Error("unexpected fetch to " + String(url));
    });
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({ botToken: "123:ABC", dryRun: true }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).botUsername).toBe("giltza_bot");
    expect(await getConfig("bot_token")).toBe("");
  });

  it("saves a web-only setup (skip Telegram) and reports complete", async () => {
    const { PUT } = await import("@/web/pages/api/giltza/setup");
    const { getConfig } = await import("@/db");
    await clearSetupKeys();
    globalThis.fetch = mock(async (url: any) => {
      if (String(url).includes("/api/config")) {
        return new Response(JSON.stringify({ version: "2026.1.0" }), { status: 200 });
      }
      throw new Error("unexpected fetch (Telegram must not be probed on skip): " + String(url));
    });
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup", {
      method: "PUT",
      body: JSON.stringify({
        telegramEnabled: false,
        adminId: "12345",
        haUrl: "https://ha.test",
        haToken: "tok",
      }),
    });
    const res = (await PUT({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.complete).toBe(true);
    expect(body.missing).toEqual([]);
    expect(body.restartNeeded).toBe(true);
    expect(await getConfig("telegram_enabled")).toBe("0");
    expect(await getConfig("admin_id")).toBe("12345");
    expect(await getConfig("ha_url")).toBe("https://ha.test");
    await clearSetupKeys();
  });
});

describe("POST /api/giltza/setup/restart", () => {
  it("returns 403 without admin auth", async () => {
    const { POST } = await import("@/web/pages/api/giltza/setup/restart");
    const request = new Request("http://localhost/api/giltza/setup/restart", { method: "POST" });
    const res = (await POST({ request, cookies: noCookies } as any)) as Response;
    expect(res.status).toBe(403);
  });

  it("returns manual_restart outside the add-on", async () => {
    const { POST } = await import("@/web/pages/api/giltza/setup/restart");
    const cookies = await adminCookies();
    const request = new Request("http://localhost/api/giltza/setup/restart", { method: "POST" });
    const res = (await POST({ request, cookies } as any)) as Response;
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("manual_restart");
  });
});
