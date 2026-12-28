import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";
import { generateKeyPairSync, createHash } from "node:crypto";
import { SignJWT } from "jose";

// Same DB harness as webauthn.test.ts (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

const savedSupervisor = process.env.SUPERVISOR_TOKEN;
delete process.env.SUPERVISOR_TOKEN;
delete process.env.OIDC_ENABLED;
delete process.env.OIDC_ISSUER_URL;
delete process.env.OIDC_CLIENT_ID;
delete process.env.OIDC_CLIENT_SECRET;
const savedDevAdmin = process.env.ALLOW_DEV_ADMIN;
delete process.env.ALLOW_DEV_ADMIN;

if (existsSync(TEST_DB)) {
  try {
    unlinkSync(TEST_DB);
  } catch {}
}

const realFetch = globalThis.fetch;
const ISSUER = "https://id.test.example";
const IP = "198.51.100.33";
const STRONG = "ClaveSegura1!";

// RS256 test keys: a "provider" signer and an attacker signer.
const provider = generateKeyPairSync("rsa", { modulusLength: 2048 });
const attacker = generateKeyPairSync("rsa", { modulusLength: 2048 });
const providerJwk: any = provider.publicKey.export({ format: "jwk" });
providerJwk.kid = "test-key-1";
providerJwk.use = "sig";
providerJwk.alg = "RS256";

async function signIdToken(opts: {
  nonce: string;
  sub: string;
  email?: string;
  key?: ReturnType<typeof generateKeyPairSync>["privateKey"];
}): Promise<string> {
  return new SignJWT({ nonce: opts.nonce, email: opts.email ?? "", email_verified: true })
    .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
    .setIssuer(ISSUER)
    .setAudience("giltza-client")
    .setSubject(opts.sub)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(opts.key ?? provider.privateKey);
}

const discoveryDoc = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/api/oidc/token`,
  userinfo_endpoint: `${ISSUER}/api/oidc/userinfo`,
  jwks_uri: `${ISSUER}/.well-known/jwks.json`,
};

/** Mutable provider behaviour for the current scenario. */
const scenario: { sub: string; email: string; signer?: typeof provider.privateKey } = {
  sub: "user-linked-1",
  email: "linked@example.com",
};
let pendingNonce = "";

function installFakeProviderFetch() {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/.well-known/jwks.json")) return json({ keys: [providerJwk] });
    if (url.endsWith("/.well-known/openid-configuration")) return json(discoveryDoc);
    if (url.endsWith("/api/oidc/token")) {
      const auth = String(init?.headers?.Authorization ?? init?.headers?.authorization ?? "");
      const expected = `Basic ${Buffer.from("giltza-client:s3cr3t-value").toString("base64")}`;
      if (auth !== expected) return json({ error: "invalid_client" }, 401);
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("grant_type") !== "authorization_code" || !body.get("code") || !body.get("code_verifier")) {
        return json({ error: "invalid_request" }, 400);
      }
      const idToken = await signIdToken({
        nonce: pendingNonce,
        sub: scenario.sub,
        email: scenario.email,
        key: scenario.signer,
      });
      return json({ access_token: "access-token-1", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
    }
    if (url.endsWith("/api/oidc/userinfo")) {
      return json({ sub: scenario.sub, email: scenario.email, email_verified: true });
    }
    return json({ error: "not_found" }, 404);
  }) as typeof fetch;
}

const OIDC_KEYS = [
  "oidc_enabled",
  "oidc_issuer_url",
  "oidc_client_id",
  "oidc_client_secret",
  "oidc_linked_sub",
  "oidc_linked_email",
  "external_url",
];

async function seedOidcConfig(db: typeof import("@/db"), linkedSub = "user-linked-1") {
  await db.setConfig("oidc_enabled", "1");
  await db.setConfig("oidc_issuer_url", ISSUER);
  await db.setConfig("oidc_client_id", "giltza-client");
  await db.setConfig("oidc_client_secret", "s3cr3t-value");
  await db.setConfig("oidc_linked_sub", linkedSub);
  await db.setConfig("oidc_linked_email", "linked@example.com");
  await db.setConfig("external_url", "https://puertas.example.com");
  (await import("@/shared/oidc")).resetOidcStates();
}

type Cookies = { get: (name: string) => { value: string } | undefined };
const noCookies: Cookies = { get: () => undefined };
const cookiesWith = (session: string): Cookies => ({
  get: (name: string) => (name === "session" ? { value: session } : undefined),
});

describe("OIDC pure helpers", () => {
  it("issuer normalization accepts the bare issuer and the discovery URL", async () => {
    const { normalizeOidcIssuer, oidcDiscoveryUrl } = await import("@/shared/oidc");
    expect(normalizeOidcIssuer("https://id.example.com")).toBe("https://id.example.com");
    expect(normalizeOidcIssuer("https://id.example.com/")).toBe("https://id.example.com");
    expect(normalizeOidcIssuer("https://id.example.com/.well-known/openid-configuration")).toBe("https://id.example.com");
    expect(normalizeOidcIssuer("  https://id.example.com/.well-known/openid-configuration  ")).toBe("https://id.example.com");
    expect(oidcDiscoveryUrl("https://id.example.com/.well-known/openid-configuration")).toBe(
      "https://id.example.com/.well-known/openid-configuration",
    );
  });

  it("config completeness and linked-only allowance", async () => {
    const { isOidcConfigComplete, isOidcLoginAllowed } = await import("@/shared/oidc");
    const base = { enabled: true, issuerUrl: ISSUER, clientId: "c", clientSecret: "s", linkedSub: "sub-1", linkedEmail: "" };
    expect(isOidcConfigComplete(base)).toBe(true);
    expect(isOidcConfigComplete({ ...base, enabled: false })).toBe(false);
    expect(isOidcConfigComplete({ ...base, clientSecret: "" })).toBe(false);
    expect(isOidcConfigComplete({ ...base, issuerUrl: " " })).toBe(false);

    expect(isOidcLoginAllowed(base, { sub: "sub-1" })).toBe(true);
    expect(isOidcLoginAllowed(base, { sub: "someone-else" })).toBe(false);
    expect(isOidcLoginAllowed({ ...base, linkedSub: "" }, { sub: "sub-1" })).toBe(false);
    expect(isOidcLoginAllowed({ ...base, enabled: false }, { sub: "sub-1" })).toBe(false);
  });

  it("callback URL derives from the configured public URL first, request origin second", async () => {
    const { deriveOidcRedirectUri } = await import("@/shared/oidc");
    expect(deriveOidcRedirectUri("https://puertas.example.com/", "http://localhost:8099/x")).toBe(
      "https://puertas.example.com/api/giltza/auth/oidc/callback",
    );
    expect(deriveOidcRedirectUri("", "http://localhost:8099/api/giltza/auth/oidc/login")).toBe(
      "http://localhost:8099/api/giltza/auth/oidc/callback",
    );
    expect(deriveOidcRedirectUri("", undefined)).toBeNull();
  });

  it("PKCE pair: S256 challenge of the verifier", async () => {
    const { createPkcePair } = await import("@/shared/oidc");
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toHaveLength(43);
    const expected = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);
  });

  it("authorize URL carries code flow + PKCE + state/nonce (prompt only for linking)", async () => {
    const { buildAuthorizeUrl } = await import("@/shared/oidc");
    const discovery = {
      issuer: ISSUER,
      authorizationEndpoint: `${ISSUER}/authorize`,
      tokenEndpoint: `${ISSUER}/api/oidc/token`,
      userinfoEndpoint: `${ISSUER}/api/oidc/userinfo`,
      jwksUri: `${ISSUER}/.well-known/jwks.json`,
    };
    const url = new URL(buildAuthorizeUrl({
      discovery,
      clientId: "giltza-client",
      redirectUri: "https://puertas.example.com/api/giltza/auth/oidc/callback",
      state: "state-1",
      nonce: "nonce-1",
      codeChallenge: "challenge-1",
    }));
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toContain("openid");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBeNull();

    const linkUrl = new URL(buildAuthorizeUrl({
      discovery,
      clientId: "giltza-client",
      redirectUri: "https://puertas.example.com/api/giltza/auth/oidc/callback",
      state: "state-2",
      nonce: "nonce-2",
      codeChallenge: "challenge-2",
      promptLogin: true,
    }));
    expect(linkUrl.searchParams.get("prompt")).toBe("login");
  });

  it("state store is single-use", async () => {
    const { putOidcState, takeOidcState, resetOidcStates } = await import("@/shared/oidc");
    resetOidcStates();
    putOidcState("state-x", { nonce: "n", codeVerifier: "v", redirectUri: "https://x/cb", intent: "login" });
    expect(takeOidcState("state-x")?.intent).toBe("login");
    expect(takeOidcState("state-x")).toBeNull();
    expect(takeOidcState("never-issued")).toBeNull();
  });
});

describe("Pocket ID flow (routes, fake provider)", () => {
  let db: typeof import("@/db");
  let adminSessionCookies: Cookies;

  beforeAll(async () => {
    db = await import("@/db");
    await db.deleteAllLocalAccounts();
    for (const k of OIDC_KEYS) await db.setConfig(k, "");
    await seedOidcConfig(db);
    await db.createLocalAccount("oidcadmin", STRONG);
    const { createAdminSession } = await import("@/shared/auth");
    adminSessionCookies = cookiesWith(await createAdminSession());
    installFakeProviderFetch();
    scenario.sub = "user-linked-1";
    scenario.email = "linked@example.com";
    scenario.signer = undefined;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (savedSupervisor === undefined) delete process.env.SUPERVISOR_TOKEN;
    else process.env.SUPERVISOR_TOKEN = savedSupervisor;
    if (savedDevAdmin === undefined) delete process.env.ALLOW_DEV_ADMIN;
    else process.env.ALLOW_DEV_ADMIN = savedDevAdmin;
    try {
      for (const k of OIDC_KEYS) await db.setConfig(k, "");
      await db.deleteAllLocalAccounts();
    } catch {}
    const { closeDb } = await import("@/db/connection");
    await closeDb();
    try {
      for (const p of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
        if (existsSync(p)) unlinkSync(p);
      }
    } catch {}
  });

  async function startLogin(): Promise<{ state: string; nonce: string }> {
    const { GET } = await import("@/web/pages/api/giltza/auth/oidc/login");
    const res = (await GET({
      request: new Request("http://localhost/api/giltza/auth/oidc/login"),
      clientAddress: IP,
    } as any)) as Response;
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(`${ISSUER}/authorize`);
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://puertas.example.com/api/giltza/auth/oidc/callback",
    );
    const state = location.searchParams.get("state")!;
    pendingNonce = location.searchParams.get("nonce")!;
    expect(state).toBeString();
    expect(pendingNonce).toBeString();
    return { state, nonce: pendingNonce };
  }

  async function callback(code: string, state: string, cookies: Cookies = noCookies) {
    const { GET } = await import("@/web/pages/api/giltza/auth/oidc/callback");
    return (await GET({
      request: new Request(`http://localhost/api/giltza/auth/oidc/callback?code=${code}&state=${state}`),
      cookies,
      clientAddress: IP,
    } as any)) as Response;
  }

  it("login happy path: linked identity gets a session cookie and lands on /; state is single-use", async () => {
    const { state } = await startLogin();
    const res = await callback("good-code", state);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie.startsWith("session=")).toBe(true);
    const token = /^session=([^;]+)/.exec(setCookie)![1]!;
    const { verifyAdminSession } = await import("@/shared/auth");
    expect(await verifyAdminSession(token)).toBe(true);

    const replay = await callback("good-code", state);
    expect(replay.headers.get("location")).toBe("/login?authError=oidc_failed");
    expect(replay.headers.get("set-cookie")).toBeNull();
  });

  it("a different Pocket ID account is refused even though the provider authenticated it", async () => {
    scenario.sub = "user-other";
    try {
      const { state } = await startLogin();
      const res = await callback("good-code", state);
      expect(res.headers.get("location")).toBe("/login?authError=oidc_failed");
      expect(res.headers.get("set-cookie")).toBeNull();
    } finally {
      scenario.sub = "user-linked-1";
    }
  });

  it("an ID token signed by the wrong key is refused", async () => {
    scenario.signer = attacker.privateKey;
    try {
      const { state } = await startLogin();
      const res = await callback("good-code", state);
      expect(res.headers.get("location")).toBe("/login?authError=oidc_failed");
      expect(res.headers.get("set-cookie")).toBeNull();
    } finally {
      scenario.signer = undefined;
    }
  });

  it("status reports Pocket ID login availability only when enabled + linked", async () => {
    const { GET } = await import("@/web/pages/api/giltza/auth/status");
    const res = (await GET({
      request: new Request("http://localhost/api/giltza/auth/status"),
      cookies: noCookies,
      clientAddress: IP,
    } as any)) as Response;
    const body = await res.json();
    expect(body.oidcLoginAvailable).toBe(true);
    expect(body.passkeyLoginAvailable).toBe(false);
  });

  it("linking requires the current password (step-up), then stores the Pocket ID identity", async () => {
    const { POST } = await import("@/web/pages/api/giltza/auth/oidc/link");
    const call = (body: unknown, cookies: Cookies) =>
      POST({
        request: new Request("http://localhost/api/giltza/auth/oidc/link", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        cookies,
        clientAddress: IP,
      } as any);

    const anon = await (await call({ currentPassword: STRONG }, noCookies)) as Response;
    expect(anon.status).toBe(401);

    const wrong = await (await call({ currentPassword: "WrongPass1!" }, adminSessionCookies)) as Response;
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).code).toBe("invalid_current_password");

    const okRes = await (await call({ currentPassword: STRONG }, adminSessionCookies)) as Response;
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    const authorize = new URL(okBody.authorizeUrl);
    expect(authorize.searchParams.get("prompt")).toBe("login");
    const state = authorize.searchParams.get("state")!;
    pendingNonce = authorize.searchParams.get("nonce")!;

    // The provider answers with a NEW identity; the callback (same
    // browser, admin session still present) links it.
    scenario.sub = "user-newly-linked";
    scenario.email = "new@example.com";
    const linked = await callback("good-code", state, adminSessionCookies);
    expect(linked.headers.get("location")).toBe("/?oidcLinked=1");
    const { getEffectiveConfig } = await import("@/shared/setup");
    const eff = await getEffectiveConfig();
    expect(eff.oidcLinkedSub).toBe("user-newly-linked");
    expect(eff.oidcLinkedEmail).toBe("new@example.com");
    scenario.sub = "user-linked-1";
    scenario.email = "linked@example.com";
  });

  it("link callback without an admin session is refused and stores nothing", async () => {
    const { state } = await startLogin();
    // startLogin minted a LOGIN intent; emulate a link intent instead:
    const { POST } = await import("@/web/pages/api/giltza/auth/oidc/link");
    const okRes = await (await POST({
      request: new Request("http://localhost/api/giltza/auth/oidc/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: STRONG }),
      }),
      cookies: adminSessionCookies,
      clientAddress: IP,
    } as any)) as Response;
    const authorize = new URL((await okRes.json()).authorizeUrl);
    pendingNonce = authorize.searchParams.get("nonce")!;
    const linkState = authorize.searchParams.get("state")!;
    void state;

    const res = await callback("good-code", linkState, noCookies);
    expect(res.headers.get("location")).toBe("/?authError=oidc_link_failed");
    const { getEffectiveConfig } = await import("@/shared/setup");
    expect((await getEffectiveConfig()).oidcLinkedSub).toBe("user-newly-linked");
  });

  it("unlink requires a session and clears the linked identity (login unavailable again)", async () => {
    const { POST } = await import("@/web/pages/api/giltza/auth/oidc/unlink");
    const call = (cookies: Cookies) =>
      POST({
        request: new Request("http://localhost/api/giltza/auth/oidc/unlink", { method: "POST" }),
        cookies,
        clientAddress: IP,
      } as any);

    expect(((await (await call(noCookies)) as Response).status)).toBe(401);

    const ok = await (await call(adminSessionCookies)) as Response;
    expect(ok.status).toBe(200);
    const { getEffectiveConfig } = await import("@/shared/setup");
    const eff = await getEffectiveConfig();
    expect(eff.oidcLinkedSub).toBe("");

    const { GET } = await import("@/web/pages/api/giltza/auth/status");
    const statusRes = (await GET({
      request: new Request("http://localhost/api/giltza/auth/status"),
      cookies: noCookies,
      clientAddress: IP,
    } as any)) as Response;
    expect((await statusRes.json()).oidcLoginAvailable).toBe(false);
  });

  it("setup PUT: enabling Pocket ID without the full trio is refused; with secret it saves (secret never returned)", async () => {
    const { PUT, GET } = await import("@/web/pages/api/giltza/setup");
    const put = (body: unknown) =>
      PUT({
        request: new Request("http://localhost/api/giltza/setup", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        cookies: adminSessionCookies,
        clientAddress: IP,
      } as any);

    // Clear the secret first: enabling now must fail (no secret anywhere).
    await db.setConfig("oidc_client_secret", "");
    await db.setConfig("oidc_enabled", "0");
    const refused = await (await put({ oidcEnabled: true })) as Response;
    expect(refused.status).toBe(400);
    expect((await refused.json()).field).toBe("oidcClientSecret");

    const saved = await (await put({
      oidcEnabled: true,
      oidcIssuerUrl: `${ISSUER}/.well-known/openid-configuration`,
      oidcClientId: "giltza-client",
      oidcClientSecret: "s3cr3t-value",
    })) as Response;
    expect(saved.status).toBe(200);
    const body = await saved.json();
    expect(body.values.oidcEnabled).toBe(true);
    expect(body.values.oidcIssuerUrl).toBe(ISSUER);
    expect(body.values.oidcClientSecretSet).toBe(true);
    expect(body.values.oidcClientSecret).toBeUndefined();

    const getRes = await (await GET({
      request: new Request("http://localhost/api/giltza/setup"),
      cookies: adminSessionCookies,
      clientAddress: IP,
    } as any)) as Response;
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.values.oidcClientSecret).toBeUndefined();
    expect(JSON.stringify(getBody.values)).not.toContain("s3cr3t-value");
  });
});
