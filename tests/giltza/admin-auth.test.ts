import { afterEach, describe, expect, test } from "bun:test";
import { getAdminUserId, hasAdminSession, isFromHa, isLoopbackPeer, isSameOriginRequest, isTrustedIngressPeer } from "@/shared/admin-auth";

// T14/T15: these suites toggle process.env (ALLOW_DEV_ADMIN / NODE_ENV /
// TRUSTED_PROXIES); snapshot the ambient values and restore after each test
// so nothing leaks into sibling suites sharing the process.
const envKeys = ["ALLOW_DEV_ADMIN", "NODE_ENV", "TRUSTED_PROXIES"] as const;
const savedEnv: Record<string, string | undefined> = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function reqWithIngress(extraHeaders: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/giltza/status", {
    headers: { "X-Ingress-Path": "/api/hassio_ingress/abc", ...extraHeaders },
  });
}

const noCookies = { get: () => undefined };

describe("admin-auth", () => {
  test("sin cabecera de ingress nunca es admin", async () => {
    delete process.env.ALLOW_DEV_ADMIN;
    const plain = new Request("http://localhost/api/giltza/status");
    expect(await isFromHa(plain, "127.0.0.1")).toBe(false);
    expect(await isFromHa(plain, "192.168.1.50")).toBe(false);
    expect(await isFromHa(plain)).toBe(false);
  });

  test("isLoopbackPeer cubre 127.0.0.1, ::1 y mapeadas IPv6", () => {
    expect(isLoopbackPeer("127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("::1")).toBe(true);
    expect(isLoopbackPeer("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("192.168.1.50")).toBe(false);
    expect(isLoopbackPeer(undefined)).toBe(false);
  });

  test("modo no-addon/dev: cabecera + loopback efectivo autentica; peer público no", async () => {
    // T15: the loopback shortcut survives only outside add-on mode. The old
    // expectation (loopback + header === false) contradicted the documented
    // dev/standalone fallback and the wizard test (2) flow, so it is updated
    // here: effective loopback trusts, a public peer never does.
    delete process.env.ALLOW_DEV_ADMIN;
    delete process.env.NODE_ENV;
    expect(await isFromHa(reqWithIngress(), "127.0.0.1")).toBe(true);
    expect(await isFromHa(reqWithIngress(), "203.0.113.10")).toBe(false);
    // Same-host proxy forwarding a public client: forwarded address decides.
    expect(await isFromHa(reqWithIngress({ "x-forwarded-for": "203.0.113.10" }), "127.0.0.1")).toBe(false);
  });

  test("modo no-addon en producción: cabecera + loopback NO autentica", async () => {
    delete process.env.ALLOW_DEV_ADMIN;
    process.env.NODE_ENV = "production";
    expect(await isFromHa(reqWithIngress(), "127.0.0.1")).toBe(false);
  });

  test("isSameOriginRequest: permite mismo origen, curl y EXTERNAL_URL; bloquea cross-site", () => {
    const same = new Request("http://casa.local:8099/api/giltza/guests", {
      method: "POST",
      headers: { Origin: "http://casa.local:8099" },
    });
    expect(isSameOriginRequest(same)).toBe(true);
    const evil = new Request("http://casa.local:8099/api/giltza/guests", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(isSameOriginRequest(evil)).toBe(false);
    // Sin Origin/Referer (curl, clientes no-navegador): se permite.
    expect(isSameOriginRequest(new Request("http://casa.local:8099/api/giltza/guests", { method: "POST" }))).toBe(true);
    // Referer válido también vale.
    const ref = new Request("http://casa.local:8099/api/giltza/guests", {
      method: "POST",
      headers: { Referer: "http://casa.local:8099/console" },
    });
    expect(isSameOriginRequest(ref)).toBe(true);
  });
});

describe("devBypass (T14): ALLOW_DEV_ADMIN sólo desde loopback efectivo", () => {
  function armDevBypass() {
    process.env.ALLOW_DEV_ADMIN = "1";
    delete process.env.NODE_ENV;
    delete process.env.TRUSTED_PROXIES;
  }

  test("loopback sin sesión entra; LAN con NODE_ENV sin fijar, no", async () => {
    armDevBypass();
    const plain = new Request("http://localhost/api/giltza/status");
    expect(await hasAdminSession(noCookies, plain, "127.0.0.1")).toBe(true);
    expect(await hasAdminSession(noCookies, plain, "::1")).toBe(true);
    expect(await isFromHa(plain, "127.0.0.1")).toBe(true);
    expect(await hasAdminSession(noCookies, plain, "192.168.1.50")).toBe(false);
    expect(await isFromHa(plain, "192.168.1.50")).toBe(false);
    expect(await getAdminUserId(plain, noCookies, "192.168.1.50")).toBeNull();
  });

  test("XFF falsificado desde LAN no cuela: el socket manda", async () => {
    armDevBypass();
    const forged = new Request("http://localhost/api/giltza/status", {
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    expect(await hasAdminSession(noCookies, forged, "192.168.1.50")).toBe(false);
  });

  test("proxy loopback: cliente público reenviado no entra; loopback reenviado, sí", async () => {
    armDevBypass();
    const publicClient = new Request("http://localhost/api/giltza/status", {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    expect(await hasAdminSession(noCookies, publicClient, "127.0.0.1")).toBe(false);
    const localClient = new Request("http://localhost/api/giltza/status", {
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    expect(await hasAdminSession(noCookies, localClient, "127.0.0.1")).toBe(true);
  });

  test("proxy de confianza (TRUSTED_PROXIES): decide la XFF; sin confianza, el socket", async () => {
    armDevBypass();
    process.env.TRUSTED_PROXIES = "172.18.0.5";
    const localViaProxy = new Request("http://localhost/api/giltza/status", {
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    expect(await hasAdminSession(noCookies, localViaProxy, "172.18.0.5")).toBe(true);
    const lanViaProxy = new Request("http://localhost/api/giltza/status", {
      headers: { "x-forwarded-for": "192.168.1.50" },
    });
    expect(await hasAdminSession(noCookies, lanViaProxy, "172.18.0.5")).toBe(false);
  });

  test("sin peer probado (undefined/unknown) el bypass no entra, ni con XFF loopback", async () => {
    armDevBypass();
    const plain = new Request("http://localhost/api/giltza/status");
    expect(await hasAdminSession(noCookies, plain)).toBe(false);
    expect(await hasAdminSession(noCookies, plain, "unknown")).toBe(false);
    const forged = new Request("http://localhost/api/giltza/status", {
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    expect(await hasAdminSession(noCookies, forged)).toBe(false);
  });

  test("NODE_ENV=production sigue rechazando el bypass incluso desde loopback", async () => {
    armDevBypass();
    process.env.NODE_ENV = "production";
    const originalError = console.error;
    console.error = () => {};
    try {
      const plain = new Request("http://localhost/api/giltza/status");
      expect(await hasAdminSession(noCookies, plain, "127.0.0.1")).toBe(false);
      expect(await isFromHa(plain, "127.0.0.1")).toBe(false);
    } finally {
      console.error = originalError;
    }
  });

  test("sin ALLOW_DEV_ADMIN ni siquiera loopback entra sin sesión", async () => {
    delete process.env.ALLOW_DEV_ADMIN;
    delete process.env.NODE_ENV;
    const plain = new Request("http://localhost/api/giltza/status");
    expect(await hasAdminSession(noCookies, plain, "127.0.0.1")).toBe(false);
  });
});

describe("isTrustedIngressPeer (T15): loopback ya no vale en add-on", () => {
  const supervisor = new Set(["172.30.32.2"]);

  test("add-on: loopback + cabecera con peer distinto del Supervisor es denegado", () => {
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "127.0.0.1", supervisorIps: supervisor }),
    ).toBe(false);
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "::1", supervisorIps: supervisor }),
    ).toBe(false);
  });

  test("add-on: peer Supervisor + cabecera es permitido (incl. forma ::ffff:)", () => {
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "172.30.32.2", supervisorIps: supervisor }),
    ).toBe(true);
    expect(
      isTrustedIngressPeer({
        isAddon: true,
        hasIngressHeader: true,
        clientAddress: "::ffff:172.30.32.2",
        supervisorIps: supervisor,
      }),
    ).toBe(true);
  });

  test("add-on: fallo DNS (sin IPs resueltas) sigue fail-closed", () => {
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "127.0.0.1", supervisorIps: new Set() }),
    ).toBe(false);
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "172.30.32.2", supervisorIps: new Set() }),
    ).toBe(false);
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "172.30.32.2", supervisorIps: null }),
    ).toBe(false);
    expect(isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "172.30.32.2" })).toBe(false);
  });

  test("add-on: sin cabecera o sin peer nunca confía", () => {
    expect(
      isTrustedIngressPeer({ isAddon: true, hasIngressHeader: false, clientAddress: "172.30.32.2", supervisorIps: supervisor }),
    ).toBe(false);
    expect(isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, supervisorIps: supervisor })).toBe(false);
    expect(isTrustedIngressPeer({ isAddon: true, hasIngressHeader: true, clientAddress: "unknown", supervisorIps: supervisor })).toBe(false);
  });

  test("standalone: solo confía con loopback efectivo y cabecera", () => {
    expect(isTrustedIngressPeer({ isAddon: false, hasIngressHeader: true, effectiveLoopback: true })).toBe(true);
    expect(isTrustedIngressPeer({ isAddon: false, hasIngressHeader: true, effectiveLoopback: false })).toBe(false);
    expect(isTrustedIngressPeer({ isAddon: false, hasIngressHeader: false, effectiveLoopback: true })).toBe(false);
  });
});
