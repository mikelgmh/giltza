import { describe, it, expect, afterAll, mock } from "bun:test";

// Same DB file as the rest of the suite (process-wide singleton connection).
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = "test.sqlite";

// The explicit env config wins over the DB: pin it aside so the DB value
// under test is what the endpoint actually serves.
const savedExternal = process.env.EXTERNAL_URL;
delete process.env.EXTERNAL_URL;

afterAll(async () => {
  if (savedExternal === undefined) delete process.env.EXTERNAL_URL;
  else process.env.EXTERNAL_URL = savedExternal;
  try {
    const { setConfig } = await import("@/db");
    await setConfig("external_url", "");
  } catch {}
});

const noCookies = { get: () => undefined };

describe("buildHealthPayload (pure)", () => {
  it("reports configured + https for an https URL", async () => {
    const { buildHealthPayload } = await import("@/shared/giltza");
    expect(buildHealthPayload("https://puertas.example.com/", "2.12.4")).toEqual({
      ok: true,
      app: "giltza",
      version: "2.12.4",
      externalUrl: "https://puertas.example.com",
      checks: { externalUrlConfigured: true, https: true },
    });
  });

  it("flags plain http as not-https", async () => {
    const { buildHealthPayload } = await import("@/shared/giltza");
    const p = buildHealthPayload("http://192.168.1.10:8099", "2.12.4");
    expect(p.checks).toEqual({ externalUrlConfigured: true, https: false });
    expect(p.externalUrl).toBe("http://192.168.1.10:8099");
  });

  it("reports unconfigured with a null URL", async () => {
    const { buildHealthPayload } = await import("@/shared/giltza");
    const p = buildHealthPayload("   ", "2.12.4");
    expect(p.checks).toEqual({ externalUrlConfigured: false, https: false });
    expect(p.externalUrl).toBeNull();
  });

  it("isHttpsUrl is whitespace/case tolerant and rejects garbage", async () => {
    const { isHttpsUrl } = await import("@/shared/giltza");
    expect(isHttpsUrl("https://x.example.com")).toBe(true);
    expect(isHttpsUrl("  HTTPS://x.example.com/ ")).toBe(true);
    expect(isHttpsUrl("http://x.example.com")).toBe(false);
    expect(isHttpsUrl("")).toBe(false);
    expect(isHttpsUrl("not a url")).toBe(false);
  });
});

describe("GET /api/giltza/health", () => {
  it("is public (no auth) and returns the minimal shape", async () => {
    const { setConfig } = await import("@/db");
    const { GET } = await import("@/web/pages/api/giltza/health");
    await setConfig("external_url", "https://puertas.example.com");
    const res = (await GET({} as any)) as Response;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.app).toBe("giltza");
    expect(typeof body.version).toBe("string");
    expect(body.version.length).toBeGreaterThan(0);
    expect(body.externalUrl).toBe("https://puertas.example.com");
    expect(body.checks).toEqual({ externalUrlConfigured: true, https: true });
  });

  it("allows cross-origin reads (admin console often lives on another origin)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/health");
    const res = (await GET({} as any)) as Response;
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("exposes no secrets, hashes or tokens", async () => {
    const { setConfig } = await import("@/db");
    await setConfig("ha_token", "super-secret-token");
    await setConfig("external_url", "https://puertas.example.com");
    const { GET } = await import("@/web/pages/api/giltza/health");
    const res = (await GET({} as any)) as Response;
    const raw = await res.text();
    const lower = raw.toLowerCase();
    expect(raw).not.toContain("super-secret-token");
    for (const needle of ["ha_token", "haToken", "session", "secret", "hash", "token", "password", "trusted"]) {
      expect(lower).not.toContain(needle);
    }
    await setConfig("ha_token", "");
  });

  it("reports unconfigured when no public URL is set", async () => {
    const { setConfig } = await import("@/db");
    const { GET } = await import("@/web/pages/api/giltza/health");
    await setConfig("external_url", "");
    const res = (await GET({} as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.externalUrl).toBeNull();
    expect(body.checks).toEqual({ externalUrlConfigured: false, https: false });
  });
});

describe("public-health client logic (pure)", () => {
  it("pins the README doc anchor (no leading dash)", async () => {
    const { PUBLIC_HEALTH_DOC_URL } = await import("@/web/lib/public-health");
    expect(PUBLIC_HEALTH_DOC_URL).toBe("https://github.com/mikelgmh/giltza#exposing-the-console-publicly");
    expect(PUBLIC_HEALTH_DOC_URL.endsWith("#exposing-the-console-publicly")).toBe(true);
    expect(PUBLIC_HEALTH_DOC_URL).not.toContain("#-exposing");
  });

  it("joins the health path without double slashes", async () => {
    const { publicHealthUrl } = await import("@/web/lib/public-health");
    expect(publicHealthUrl("https://puertas.example.com/")).toBe("https://puertas.example.com/api/giltza/health");
    expect(publicHealthUrl("https://puertas.example.com")).toBe("https://puertas.example.com/api/giltza/health");
  });

  it("interpretHealthPayload accepts ok, flags version drift, rejects garbage", async () => {
    const { interpretHealthPayload } = await import("@/web/lib/public-health");
    expect(
      interpretHealthPayload({ ok: true, app: "giltza", version: "2.12.4" }, "2.12.4").state,
    ).toBe("ok");
    const drift = interpretHealthPayload({ ok: true, app: "giltza", version: "1.0.0" }, "2.12.4");
    expect(drift.state).toBe("version-mismatch");
    expect(drift.version).toBe("1.0.0");
    expect(interpretHealthPayload({ ok: true, app: "other", version: "2.12.4" }).state).toBe("unreachable");
    expect(interpretHealthPayload(null).state).toBe("unreachable");
    expect(interpretHealthPayload("<html>").state).toBe("unreachable");
  });

  it("isPublicWebUrl classifies only genuine public https addresses as public", async () => {
    const { isPublicWebUrl } = await import("@/web/lib/public-health");
    // Genuinely public: https DNS name with a dot, and routable public IPs.
    expect(isPublicWebUrl("https://puertas.example.com")).toBe(true);
    expect(isPublicWebUrl("https://puertas.example.com:8099/path")).toBe(true);
    expect(isPublicWebUrl("https://93.184.216.34")).toBe(true);
    expect(isPublicWebUrl("https://[2606:4700:4700::1111]")).toBe(true);
    // http is never public-classified, whatever the host.
    expect(isPublicWebUrl("http://puertas.example.com")).toBe(false);
    expect(isPublicWebUrl("http://93.184.216.34")).toBe(false);
    // .local / localhost, incl. trailing-dot forms.
    expect(isPublicWebUrl("https://giltza.local")).toBe(false);
    expect(isPublicWebUrl("https://giltza.local.")).toBe(false);
    expect(isPublicWebUrl("https://localhost")).toBe(false);
    expect(isPublicWebUrl("https://localhost:8099")).toBe(false);
    expect(isPublicWebUrl("https://sub.localhost")).toBe(false);
    // Private / loopback / link-local / shared / documentation IPv4.
    expect(isPublicWebUrl("https://192.168.1.10:8099")).toBe(false);
    expect(isPublicWebUrl("https://10.0.0.5")).toBe(false);
    expect(isPublicWebUrl("https://172.16.0.5")).toBe(false);
    expect(isPublicWebUrl("https://172.31.255.255")).toBe(false);
    expect(isPublicWebUrl("https://172.32.0.5")).toBe(true);
    expect(isPublicWebUrl("https://127.0.0.1")).toBe(false);
    expect(isPublicWebUrl("https://127.5.0.1")).toBe(false);
    expect(isPublicWebUrl("https://169.254.1.1")).toBe(false);
    expect(isPublicWebUrl("https://0.0.0.0")).toBe(false);
    expect(isPublicWebUrl("https://100.64.1.1")).toBe(false);
    expect(isPublicWebUrl("https://198.51.100.10")).toBe(false);
    // Private / loopback / link-local IPv6 (and IPv4-mapped private).
    expect(isPublicWebUrl("https://[::1]")).toBe(false);
    expect(isPublicWebUrl("https://[fe80::1]")).toBe(false);
    expect(isPublicWebUrl("https://[fd00::1]")).toBe(false);
    expect(isPublicWebUrl("https://[::ffff:192.168.1.1]")).toBe(false);
    // Bare single-label hosts and garbage are never public.
    expect(isPublicWebUrl("https://giltza")).toBe(false);
    expect(isPublicWebUrl("https://giltza:8099")).toBe(false);
    expect(isPublicWebUrl("not a url")).toBe(false);
    expect(isPublicWebUrl("")).toBe(false);
    expect(isPublicWebUrl("   ")).toBe(false);
    expect(isPublicWebUrl("ftp://example.com")).toBe(false);
  });

  it("checkPublicHealth short-circuits without a URL", async () => {
    const { checkPublicHealth } = await import("@/web/lib/public-health");
    const fetchFn = mock(async () => new Response("{}", { status: 200 }));
    expect((await checkPublicHealth("  ", { fetchFn: fetchFn as any })).state).toBe("not-configured");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("checkPublicHealth maps ok / http-error / html / timeout to states", async () => {
    const { checkPublicHealth } = await import("@/web/lib/public-health");
    const okFetch = mock(
      async () =>
        new Response(JSON.stringify({ ok: true, app: "giltza", version: "2.12.4" }), { status: 200 }),
    );
    expect(
      (await checkPublicHealth("https://puertas.example.com", { expectedVersion: "2.12.4", fetchFn: okFetch as any })).state,
    ).toBe("ok");

    const errFetch = mock(async () => new Response("nope", { status: 502 }));
    expect((await checkPublicHealth("https://puertas.example.com", { fetchFn: errFetch as any })).state).toBe(
      "unreachable",
    );

    const htmlFetch = mock(async () => new Response("<html>proxy error</html>", { status: 200 }));
    expect((await checkPublicHealth("https://puertas.example.com", { fetchFn: htmlFetch as any })).state).toBe(
      "unreachable",
    );

    const slowFetch = mock(async () => {
      throw new DOMException("aborted", "AbortError");
    });
    expect((await checkPublicHealth("https://puertas.example.com", { fetchFn: slowFetch as any })).state).toBe(
      "unreachable",
    );
  });
});
