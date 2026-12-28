import { describe, it, expect, afterAll } from "bun:test";

// Same DB file as the rest of the suite (process-wide singleton connection).
// App modules are imported dynamically (below) so DATABASE_URL is set before
// `@/env` first evaluates — same pattern as health.test.ts.
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = "test.sqlite";

// Pin the explicit env value aside so the DB value under test is what the
// resolver actually serves (explicitEntry reads process.env live).
const savedExternal = process.env.EXTERNAL_URL;
delete process.env.EXTERNAL_URL;

afterAll(async () => {
  if (savedExternal === undefined) delete process.env.EXTERNAL_URL;
  else process.env.EXTERNAL_URL = savedExternal;
  try {
    const { setConfig } = await import("@/db");
    await setConfig("external_url", "");
    const { invalidateEffectiveHttpsCache } = await import("@/shared/security-headers");
    invalidateEffectiveHttpsCache();
  } catch {}
});

describe("securityRouteClass (T12)", () => {
  it("classifies API and MCP paths regardless of content type", async () => {
    const { securityRouteClass } = await import("@/shared/security-headers");
    expect(securityRouteClass("/api/giltza/health", "application/json")).toBe("api");
    expect(securityRouteClass("/api/v1/guests", "application/json")).toBe("api");
    expect(securityRouteClass("/api/giltza/guests/abc/access", "text/html")).toBe("api");
    expect(securityRouteClass("/mcp", "text/event-stream")).toBe("api");
  });

  it("classifies HTML documents by content type or extensionless path", async () => {
    const { securityRouteClass } = await import("@/shared/security-headers");
    expect(securityRouteClass("/", "text/html; charset=utf-8")).toBe("html");
    expect(securityRouteClass("/login", "text/html")).toBe("html");
    expect(securityRouteClass("/docs", "text/html")).toBe("html");
    expect(securityRouteClass("/guest/slug-123", "text/html")).toBe("html");
    expect(securityRouteClass("/login", null)).toBe("html");
  });

  it("classifies static assets (file extension) as other", async () => {
    const { securityRouteClass } = await import("@/shared/security-headers");
    expect(securityRouteClass("/_astro/entry.a1b2.js", "text/javascript")).toBe("other");
    expect(securityRouteClass("/sw.js", "text/javascript")).toBe("other");
    expect(securityRouteClass("/icons/icon-192.png", "image/png")).toBe("other");
    expect(securityRouteClass("/guest/abc/manifest.webmanifest", "application/manifest+json")).toBe("other");
    expect(securityRouteClass("/giltza.svg", "image/svg+xml")).toBe("other");
  });
});

describe("buildSecurityHeaders — HTML routes (T12)", () => {
  it("guest page: full set, frame-ancestors 'none', DENY, no-referrer", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({
      pathname: "/guest/slug-123",
      contentType: "text/html; charset=utf-8",
      https: false,
    });
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
    expect(h["Permissions-Policy"]).toContain("geolocation=(self)");
    expect(h["Permissions-Policy"]).toContain("camera=()");
    expect(h["Strict-Transport-Security"]).toBeUndefined();
    const csp = h["Content-Security-Policy"];
    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    // Narrow, verified allowances for what the app actually loads.
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("https://basemaps.cartocdn.com");
    expect(csp).toContain("https://demotiles.maplibre.org");
    expect(csp).toContain("https://photon.komoot.io");
    expect(csp).toContain("worker-src 'self' blob:");
  });

  it("guest page stays 'none' even with an ingress header", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({
      pathname: "/guest/slug-123",
      contentType: "text/html",
      ingress: true,
      https: true,
    });
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");
  });

  it("console root: 'none' direct, 'self'/SAMEORIGIN via ingress (HA panel framing)", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const direct = buildSecurityHeaders({ pathname: "/", contentType: "text/html" });
    expect(direct["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(direct["X-Frame-Options"]).toBe("DENY");
    const ingress = buildSecurityHeaders({ pathname: "/", contentType: "text/html", ingress: true });
    expect(ingress["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
    expect(ingress["X-Frame-Options"]).toBe("SAMEORIGIN");
  });

  it("/docs allows same-origin framing (console embeds it in an iframe)", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({ pathname: "/docs", contentType: "text/html" });
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
    expect(h["Content-Security-Policy"]).toContain("frame-src 'self'");
    expect(h["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
  });

  it("login page gets the full HTML set", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({ pathname: "/login", contentType: "text/html" });
    expect(h["Content-Security-Policy"]).toContain("default-src 'self'");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
  });
});

describe("buildSecurityHeaders — API and static routes (T12)", () => {
  it("guest API: nosniff/DENY/no-referrer, no CSP (not a document)", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({
      pathname: "/api/giltza/guests/slug-123/access",
      contentType: "application/json",
      https: true,
    });
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
    expect(h["Permissions-Policy"]).toContain("geolocation=(self)");
    expect(h["Content-Security-Policy"]).toBeUndefined();
    expect(h["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");
  });

  it("/mcp: API class headers without CSP", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({ pathname: "/mcp", contentType: "application/json" });
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Security-Policy"]).toBeUndefined();
  });

  it("static assets: nosniff (+HSTS when https) only", async () => {
    const { buildSecurityHeaders } = await import("@/shared/security-headers");
    const h = buildSecurityHeaders({
      pathname: "/_astro/entry.a1b2.js",
      contentType: "text/javascript",
      https: true,
    });
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Security-Policy"]).toBeUndefined();
    expect(h["X-Frame-Options"]).toBeUndefined();
    expect(h["Referrer-Policy"]).toBeUndefined();
    expect(h["Strict-Transport-Security"]).toBeTruthy();
  });
});

describe("applySecurityHeaders (T12)", () => {
  it("sets headers on the response without touching status or body", async () => {
    const { applySecurityHeaders } = await import("@/shared/security-headers");
    const res = new Response("<html>ok</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
    const out = applySecurityHeaders(res, { pathname: "/guest/abc", contentType: "text/html", https: true });
    expect(out.status).toBe(200);
    expect(out.headers.get("x-frame-options")).toBe("DENY");
    expect(out.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(await out.text()).toBe("<html>ok</html>");
  });
});

describe("effective-URL HSTS resolver (T13, injected deps)", () => {
  it("explicit https env wins and never hits the DB", async () => {
    const { createEffectiveHttpsResolver } = await import("@/shared/security-headers");
    let dbCalls = 0;
    const r = createEffectiveHttpsResolver({
      readExplicitExternalUrl: () => "https://puertas.example.com",
      readDbExternalUrl: async () => {
        dbCalls++;
        return "http://db.example.com";
      },
    });
    expect(await r.isHttps()).toBe(true);
    expect(dbCalls).toBe(0);
  });

  it("explicit http env wins over a DB https (no HSTS on http effective URL)", async () => {
    const { createEffectiveHttpsResolver } = await import("@/shared/security-headers");
    let dbCalls = 0;
    const r = createEffectiveHttpsResolver({
      readExplicitExternalUrl: () => "http://192.168.1.10:8099",
      readDbExternalUrl: async () => {
        dbCalls++;
        return "https://puertas.example.com";
      },
    });
    expect(await r.isHttps()).toBe(false);
    expect(dbCalls).toBe(0);
  });

  it("DB https with no env: true, cached within TTL, refetched after expiry", async () => {
    const { createEffectiveHttpsResolver, EFFECTIVE_HTTPS_CACHE_TTL_MS } =
      await import("@/shared/security-headers");
    let dbCalls = 0;
    let now = 1_000_000;
    const r = createEffectiveHttpsResolver({
      readExplicitExternalUrl: () => "",
      readDbExternalUrl: async () => {
        dbCalls++;
        return "https://puertas.example.com";
      },
      now: () => now,
    });
    expect(await r.isHttps()).toBe(true);
    expect(await r.isHttps()).toBe(true);
    expect(await r.isHttps()).toBe(true);
    expect(dbCalls).toBe(1);
    now += EFFECTIVE_HTTPS_CACHE_TTL_MS + 1;
    expect(await r.isHttps()).toBe(true);
    expect(dbCalls).toBe(2);
  });

  it("concurrent calls share a single in-flight DB read", async () => {
    const { createEffectiveHttpsResolver } = await import("@/shared/security-headers");
    let dbCalls = 0;
    const r = createEffectiveHttpsResolver({
      readExplicitExternalUrl: () => "",
      readDbExternalUrl: async () => {
        dbCalls++;
        await new Promise((res) => setTimeout(res, 10));
        return "https://puertas.example.com";
      },
    });
    const results = await Promise.all([r.isHttps(), r.isHttps(), r.isHttps(), r.isHttps()]);
    expect(results).toEqual([true, true, true, true]);
    expect(dbCalls).toBe(1);
  });

  it("DB http or unset: false; invalidate() forces a refetch inside the TTL", async () => {
    const { createEffectiveHttpsResolver } = await import("@/shared/security-headers");
    let dbValue: string | null = "http://192.168.1.10:8099";
    let dbCalls = 0;
    const r = createEffectiveHttpsResolver({
      readExplicitExternalUrl: () => "",
      readDbExternalUrl: async () => {
        dbCalls++;
        return dbValue;
      },
    });
    expect(await r.isHttps()).toBe(false);
    dbValue = "https://puertas.example.com";
    expect(await r.isHttps()).toBe(false); // still cached
    r.invalidate();
    expect(await r.isHttps()).toBe(true);
    expect(dbCalls).toBe(2);
    dbValue = null;
    r.invalidate();
    expect(await r.isHttps()).toBe(false);
  });

  it("DB failure: false and not cached (next call retries)", async () => {
    const { createEffectiveHttpsResolver } = await import("@/shared/security-headers");
    let dbCalls = 0;
    const r = createEffectiveHttpsResolver({
      readExplicitExternalUrl: () => "",
      readDbExternalUrl: async () => {
        dbCalls++;
        throw new Error("db unavailable");
      },
    });
    expect(await r.isHttps()).toBe(false);
    expect(await r.isHttps()).toBe(false);
    expect(dbCalls).toBe(2);
  });
});

describe("effective-URL HSTS with the real DB row (T13)", () => {
  it("DB-saved https with no env emits HSTS; DB http does not", async () => {
    const { setConfig } = await import("@/db");
    const { effectiveHttps, invalidateEffectiveHttpsCache } = await import("@/shared/security-headers");

    await setConfig("external_url", "https://puertas.example.com");
    invalidateEffectiveHttpsCache();
    expect(await effectiveHttps.isHttps()).toBe(true);

    await setConfig("external_url", "http://192.168.1.10:8099");
    invalidateEffectiveHttpsCache();
    expect(await effectiveHttps.isHttps()).toBe(false);

    await setConfig("external_url", "");
    invalidateEffectiveHttpsCache();
    expect(await effectiveHttps.isHttps()).toBe(false);
  });

  it("env https wins over a DB http without touching the cached DB answer", async () => {
    const { setConfig } = await import("@/db");
    const { effectiveHttps, invalidateEffectiveHttpsCache } = await import("@/shared/security-headers");
    await setConfig("external_url", "http://192.168.1.10:8099");
    invalidateEffectiveHttpsCache();
    process.env.EXTERNAL_URL = "https://env.example.com";
    try {
      expect(await effectiveHttps.isHttps()).toBe(true);
    } finally {
      delete process.env.EXTERNAL_URL;
    }
    expect(await effectiveHttps.isHttps()).toBe(false);
  });
});
