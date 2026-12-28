import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, mock } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

// Isolate from other test files sharing this process: HA/session env vars
// would leak into the effective config and the session secret.
const savedHaUrl = process.env.HA_URL;
const savedHaToken = process.env.HA_TOKEN;
delete process.env.HA_URL;
delete process.env.HA_TOKEN;
const savedSessionSecret = process.env.SESSION_SECRET;
delete process.env.SESSION_SECRET;
const savedSetupToken = process.env.SETUP_TOKEN;
delete process.env.SETUP_TOKEN;
const savedGiltzaSetupToken = process.env.GILTZA_SETUP_TOKEN;
delete process.env.GILTZA_SETUP_TOKEN;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
  if (savedHaUrl === undefined) delete process.env.HA_URL; else process.env.HA_URL = savedHaUrl;
  if (savedHaToken === undefined) delete process.env.HA_TOKEN; else process.env.HA_TOKEN = savedHaToken;
  if (savedSessionSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = savedSessionSecret;
  if (savedSetupToken === undefined) delete process.env.SETUP_TOKEN; else process.env.SETUP_TOKEN = savedSetupToken;
  if (savedGiltzaSetupToken === undefined) delete process.env.GILTZA_SETUP_TOKEN; else process.env.GILTZA_SETUP_TOKEN = savedGiltzaSetupToken;
  (globalThis as any).WebSocket = RealWebSocket;
  const { setConfig } = await import("@/db");
  for (const k of ["ha_url", "ha_token", "external_url"]) {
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

const STRONG = "ClaveSegura1!";

async function clearState() {
  const { setConfig } = await import("@/db");
  const { deleteAllLocalAccounts } = await import("@/db/local-account");
  await deleteAllLocalAccounts();
  for (const k of ["ha_url", "ha_token", "external_url", "setup_seen"]) {
    await setConfig(k, "");
  }
}

beforeEach(async () => {
  await clearState();
});

type Cookies = { get: (name: string) => { value: string } | undefined };
const noCookies: Cookies = { get: () => undefined };
function cookiesWith(session: string): Cookies {
  return { get: (name: string) => (name === "session" ? { value: session } : undefined) };
}

// ── Fake HA websocket (auth/current_user → is_admin) ──

interface WSBehavior {
  isAdmin?: boolean;
  resultSuccess?: boolean;
  authOk?: boolean;
}
let wsBehavior: WSBehavior = {};
const wsUrls: string[] = [];

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  url: string;
  sent: string[] = [];
  closed = false;
  constructor(url: string) {
    this.url = url;
    wsUrls.push(url);
    FakeWebSocket.instances.push(this);
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "auth_required", ha_version: "2026.1.0" }) }), 0);
  }
  send(data: string) {
    this.sent.push(data);
    const msg = JSON.parse(data);
    setTimeout(() => {
      if (this.closed) return;
      if (msg.type === "auth") {
        if (wsBehavior.authOk === false) {
          this.onmessage?.({ data: JSON.stringify({ type: "auth_invalid", message: "bad token" }) });
        } else {
          this.onmessage?.({ data: JSON.stringify({ type: "auth_ok", ha_version: "2026.1.0" }) });
        }
      } else if (msg.type === "auth/current_user") {
        this.onmessage?.({
          data: JSON.stringify({
            type: "result",
            id: 1,
            success: wsBehavior.resultSuccess !== false,
            result: { is_admin: wsBehavior.isAdmin },
          }),
        });
      }
    }, 0);
  }
  close() {
    this.closed = true;
  }
}

const RealWebSocket = globalThis.WebSocket;

beforeAll(() => {
  (globalThis as any).WebSocket = FakeWebSocket;
  wsBehavior = { isAdmin: true };
});

function mockHaConfig(version = "2026.1.0", status = 200) {
  globalThis.fetch = mock(async (url: any) => {
    if (String(url).includes("/api/config")) {
      return new Response(version ? JSON.stringify({ version }) : "Unauthorized", { status });
    }
    throw new Error("unexpected fetch: " + String(url));
  });
}

async function login(
  body: unknown,
  url = "http://localhost/api/giltza/auth/login",
  clientAddress?: string,
  extraHeaders: Record<string, string> = {},
) {
  const { POST } = await import("@/web/pages/api/giltza/auth/login");
  const request = new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });
  const res = (await POST({ request, cookies: noCookies, clientAddress } as any)) as Response;
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, body: parsed, setCookie: res.headers.get("set-cookie") };
}

function sessionFromSetCookie(setCookie: string | null): string {
  expect(setCookie).toBeString();
  const m = /^session=([^;]+)/.exec(setCookie!);
  expect(m).not.toBeNull();
  return m![1];
}

async function createAccount(username = "owner") {
  const { createLocalAccount } = await import("@/db/local-account");
  await createLocalAccount(username, STRONG);
}

describe("auth sessions (shared/auth)", () => {
  const LONG_SECRET = "0123456789abcdef0123456789abcdef0123"; // >= 32 chars (T2)
  const OTHER_LONG_SECRET = "fedcba9876543210fedcba9876543210fedc";

  it("creates and verifies a session, rejects tampered and expired ones", async () => {
    const { createSession, verifySession } = await import("@/shared/auth");
    const token = createSession("ha-admin", LONG_SECRET);
    expect(verifySession(token, LONG_SECRET)).toMatchObject({ subject: "ha-admin" });
    expect(verifySession(token + "x", LONG_SECRET)).toBeNull();
    expect(verifySession(token, OTHER_LONG_SECRET)).toBeNull();
    expect(verifySession("not-a-token", LONG_SECRET)).toBeNull();
    const expired = createSession("ha-admin", LONG_SECRET, -1000);
    expect(verifySession(expired, LONG_SECRET)).toBeNull();
  });

  it("T2: rejects short secrets and known placeholders (.env.example / ha-test)", async () => {
    const { createSession, verifySession, isUsableSessionSecret, KNOWN_PLACEHOLDER_SESSION_SECRETS, MIN_SESSION_SECRET_LENGTH } =
      await import("@/shared/auth");
    expect(MIN_SESSION_SECRET_LENGTH).toBe(32);
    expect(KNOWN_PLACEHOLDER_SESSION_SECRETS).toContain("cambia-esto-en-produccion");
    expect(KNOWN_PLACEHOLDER_SESSION_SECRETS).toContain("cambia-esto-en-prod");
    for (const bad of ["secret", "short", "a".repeat(31), "cambia-esto-en-produccion", "cambia-esto-en-prod", "change-me-in-production"]) {
      expect(isUsableSessionSecret(bad)).toBe(false);
      expect(() => createSession("ha-admin", bad)).toThrow();
      expect(verifySession("ha-admin:9999999999999:deadbeef", bad)).toBeNull();
    }
    // Exactly 32 chars and not a known placeholder: usable.
    expect(isUsableSessionSecret("a".repeat(32))).toBe(true);
    expect(isUsableSessionSecret(LONG_SECRET)).toBe(true);
    // Placeholder env values are never honoured as the effective secret.
    for (const bad of ["cambia-esto-en-produccion", "cambia-esto-en-prod", "a".repeat(20)]) {
      const saved = process.env.SESSION_SECRET;
      process.env.SESSION_SECRET = bad;
      try {
        const { getSessionSecret } = await import("@/shared/auth");
        const effective = await getSessionSecret();
        expect(effective).not.toBe(bad);
        expect(effective).toMatch(/^[0-9a-f]{64}$/);
      } finally {
        if (saved === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = saved;
      }
    }
  });

  it("T1 helpers: setup-token matching is fail-closed and timing-safe shaped", async () => {
    const { isValidSetupToken, getConfiguredSetupToken, presentedSetupToken } = await import("@/shared/setup-token");
    expect(isValidSetupToken("tok-123", "tok-123")).toBe(true);
    expect(isValidSetupToken("tok-123", "tok-124")).toBe(false);
    expect(isValidSetupToken("", "tok-123")).toBe(false);
    expect(isValidSetupToken("tok-123", "")).toBe(false);
    expect(isValidSetupToken("tok-123", undefined)).toBe(false);
    expect(getConfiguredSetupToken({ SETUP_TOKEN: " env-tok " } as any)).toBe("env-tok");
    expect(getConfiguredSetupToken({ GILTZA_SETUP_TOKEN: "alias-tok" } as any)).toBe("alias-tok");
    expect(getConfiguredSetupToken({} as any)).toBe("");
    const req = new Request("http://localhost/api/giltza/auth/create-local-account", {
      method: "POST",
      headers: { "x-setup-token": "header-tok" },
    });
    expect(presentedSetupToken(req, { setupToken: "body-tok" })).toBe("header-tok");
    expect(presentedSetupToken(new Request("http://localhost/x"), { setupToken: "body-tok" })).toBe("body-tok");
    expect(presentedSetupToken(new Request("http://localhost/x"), { username: "owner" })).toBe("");
  });

  it("persists one session secret across calls", async () => {
    const { getSessionSecret } = await import("@/shared/auth");
    const a = await getSessionSecret();
    const b = await getSessionSecret();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  it("fail-closed: placeholder/empty secrets verify nothing and mint nothing (b1)", async () => {
    const { createHmac } = await import("node:crypto");
    const { createSession, verifySession, verifyAdminSession, PLACEHOLDER_SESSION_SECRET } = await import("@/shared/auth");
    // A token forged with the publicly-known placeholder signing key.
    const data = `ha-admin:${Date.now() + 60_000}`;
    const forged = `${data}:${createHmac("sha256", PLACEHOLDER_SESSION_SECRET).update(data).digest("hex")}`;
    expect(verifySession(forged, PLACEHOLDER_SESSION_SECRET)).toBeNull();
    expect(verifySession(forged, "")).toBeNull();
    expect(verifySession(forged, "   ")).toBeNull();
    expect(() => createSession("ha-admin", PLACEHOLDER_SESSION_SECRET)).toThrow();
    expect(() => createSession("ha-admin", "")).toThrow();
    // With the placeholder in env, verification must not accept the forged
    // cookie (the effective secret is the DB-generated random one).
    const saved = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = PLACEHOLDER_SESSION_SECRET;
    try {
      expect(await verifyAdminSession(forged)).toBe(false);
      const { getSessionSecret } = await import("@/shared/auth");
      const effective = await getSessionSecret();
      expect(effective).not.toBe(PLACEHOLDER_SESSION_SECRET);
      expect(effective).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      if (saved === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = saved;
    }
  });

  it("fail-closed: a placeholder stored in the DB is replaced, never returned (b1)", async () => {
    const { setConfig } = await import("@/db");
    const { getSessionSecret, PLACEHOLDER_SESSION_SECRET } = await import("@/shared/auth");
    const saved = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    try {
      await setConfig("session_secret", PLACEHOLDER_SESSION_SECRET);
      const fresh = await getSessionSecret();
      expect(fresh).not.toBe(PLACEHOLDER_SESSION_SECRET);
      expect(fresh).toMatch(/^[0-9a-f]{64}$/);
      // …and the replacement persisted (stable across calls).
      expect(await getSessionSecret()).toBe(fresh);
    } finally {
      if (saved === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = saved;
    }
  });
});

describe("POST /api/giltza/auth/login (local account)", () => {
  it("returns 400 when the body carries no credentials at all", async () => {
    const r = await login({});
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_body");
  });

  it("emits a Secure cookie when login arrives over HTTPS (M2)", async () => {
    await createAccount("owner");
    const r = await login({ username: "owner", password: STRONG }, "https://casa.local/api/giltza/auth/login");
    expect(r.status).toBe(200);
    expect(r.setCookie).toContain("; Secure");
    // ...but plain http LAN logins keep working without it.
    const plain = await login({ username: "owner", password: STRONG });
    expect(plain.status).toBe(200);
    expect(plain.setCookie).not.toContain("Secure");
  });

  it("emits a session cookie for correct local credentials", async () => {
    await createAccount("owner");
    const r = await login({ username: "owner", password: STRONG });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.needsLocalAccount).toBeUndefined();
    const session = sessionFromSetCookie(r.setCookie);
    expect(session.split(":").length).toBe(3);
    const { getAdminUserId } = await import("@/shared/admin-auth");
    const request = new Request("http://localhost/api/giltza/status");
    expect(await getAdminUserId(request, cookiesWith(session))).toBe("session");
    expect(await getAdminUserId(request, noCookies)).toBeNull();
  });

  it("gives the exact same generic error for wrong password and unknown user", async () => {
    await createAccount("owner");
    const wrongPw = await login({ username: "owner", password: "WrongPass1!" });
    const unknown = await login({ username: "ghost-user", password: STRONG });
    expect(wrongPw.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrongPw.body).toEqual(unknown.body);
    expect(wrongPw.body.code).toBe("invalid_credentials");
    expect(wrongPw.setCookie).toBeNull();
    expect(unknown.setCookie).toBeNull();
  });

  it("refuses the HA-token login once a local account exists", async () => {
    await createAccount("owner");
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    const r = await login({ haUrl: "https://ha.test", haToken: "good" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("local_login_required");
    expect(r.setCookie).toBeNull();
  });

  it("rate-limits repeated local failures per IP+user (429)", async () => {
    await createAccount("limited");
    let last: Awaited<ReturnType<typeof login>> | null = null;
    for (let i = 0; i < 11; i++) {
      last = await login({ username: "limited", password: "WrongPass1!" }, undefined, "203.0.113.7");
    }
    expect(last!.status).toBe(429);
    expect(last!.body.code).toBe("rate_limited");
  });

  it("global per-account budget caps attempts across distinct IPs (botnet)", async () => {
    await createAccount("distributed");
    let last: Awaited<ReturnType<typeof login>> | null = null;
    for (let i = 1; i <= 11; i++) {
      last = await login({ username: "distributed", password: "WrongPass1!" }, undefined, `203.0.113.${100 + i}`);
      if (i < 11) expect(last.status).toBe(401); // each IP has a fresh per-IP bucket
    }
    expect(last!.status).toBe(429); // …but the global per-account budget is spent
    expect(last!.body.code).toBe("rate_limited");
  });

  it("forged X-Forwarded-For from a direct peer does not rotate the bucket", async () => {
    await createAccount("xff-direct");
    let last: Awaited<ReturnType<typeof login>> | null = null;
    for (let i = 0; i < 11; i++) {
      last = await login(
        { username: "xff-direct", password: "WrongPass1!" },
        undefined,
        "198.51.100.9",
        { "x-forwarded-for": `203.0.113.${i}` },
      );
    }
    // Same direct peer throughout: the forged header is ignored, so the
    // 11th failure still hits the one shared bucket.
    expect(last!.status).toBe(429);
  });

  it("via a TRUSTED_PROXY peer the forwarded IP buckets separately", async () => {
    await createAccount("proxied");
    const saved = process.env.TRUSTED_PROXIES;
    process.env.TRUSTED_PROXIES = "10.9.9.9";
    try {
      let last: Awaited<ReturnType<typeof login>> | null = null;
      for (let i = 0; i < 11; i++) {
        last = await login(
          { username: "proxied", password: "WrongPass1!" },
          undefined,
          "10.9.9.9",
          { "x-forwarded-for": "203.0.113.50" },
        );
      }
      expect(last!.status).toBe(429);
      // A different forwarded client behind the same proxy: fresh PER-IP
      // bucket, but the global per-account budget is already exhausted by
      // the 11 proxied attempts — distributed IPs do not multiply it.
      const other = await login(
        { username: "proxied", password: "WrongPass1!" },
        undefined,
        "10.9.9.9",
        { "x-forwarded-for": "203.0.113.51" },
      );
      expect(other.status).toBe(429);
      expect(other.body.code).toBe("rate_limited");
    } finally {
      if (saved === undefined) delete process.env.TRUSTED_PROXIES;
      else process.env.TRUSTED_PROXIES = saved;
    }
  });

  it("successful logins do not count (reset): 12 in a row never 429, and success clears failures", async () => {
    await createAccount("steady");
    for (let i = 0; i < 12; i++) {
      const r = await login({ username: "steady", password: STRONG }, undefined, "192.0.2.77");
      expect(r.status).toBe(200);
    }
    // Same (single) local account, fresh IP bucket: 9 failures, a
    // success (resets), then 9 more failures — never 429.
    for (let i = 0; i < 9; i++) {
      const r = await login({ username: "steady", password: "WrongPass1!" }, undefined, "192.0.2.78");
      expect(r.status).toBe(401);
    }
    const ok = await login({ username: "steady", password: STRONG }, undefined, "192.0.2.78");
    expect(ok.status).toBe(200);
    for (let i = 0; i < 9; i++) {
      const r = await login({ username: "steady", password: "WrongPass1!" }, undefined, "192.0.2.78");
      expect(r.status).toBe(401); // bucket was reset by the success
    }
  });

  it("keeps the session valid when the stored HA token rotates", async () => {
    await createAccount("rotate-owner");
    const { setConfig } = await import("@/db");
    await setConfig("ha_token", "token-before-rotation");
    const r = await login({ username: "rotate-owner", password: STRONG });
    expect(r.status).toBe(200);
    const session = sessionFromSetCookie(r.setCookie);
    await setConfig("ha_token", "token-after-rotation");
    const { verifyAdminSession } = await import("@/shared/auth");
    expect(await verifyAdminSession(session)).toBe(true);
    const { getAdminUserId } = await import("@/shared/admin-auth");
    expect(await getAdminUserId(new Request("http://localhost/api/giltza/status"), cookiesWith(session))).toBe("session");
  });
});

describe("POST /api/giltza/auth/login (legacy HA migration, no local account)", () => {
  async function seedStoredHa(url = "https://ha.test", token = "stored-tok") {
    const { setConfig } = await import("@/db");
    await setConfig("ha_url", url);
    await setConfig("ha_token", token);
  }

  it("returns 401 for an invalid HA token against the stored HA (REST probe fails)", async () => {
    await seedStoredHa();
    mockHaConfig("", 401);
    const r = await login({ haToken: "bad" });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("invalid_credentials");
    expect(r.setCookie).toBeNull();
  });

  it("emits a scoped migration session (not admin, short TTL) for a proven admin token", async () => {
    await seedStoredHa();
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    const r = await login({ haToken: "stored-tok" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.needsLocalAccount).toBe(true);
    // Cookie Max-Age reflects the short migration TTL (10 min), not 12h.
    expect(r.setCookie).toContain("Max-Age=600");
    const session = sessionFromSetCookie(r.setCookie);
    const parts = session.split(":");
    expect(parts[0]).toBe("ha-migration");
    const expiresAt = Number(parts[1]);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    expect(expiresAt - Date.now()).toBeGreaterThan(0);
    // Indistinguishable from anonymous for every admin purpose…
    const { getAdminUserId, hasAdminSession } = await import("@/shared/admin-auth");
    const request = new Request("http://localhost/api/giltza/status");
    expect(await getAdminUserId(request, cookiesWith(session))).toBeNull();
    expect(await hasAdminSession(cookiesWith(session))).toBe(false);
    const { verifyAdminSession, verifyMigrationSession } = await import("@/shared/auth");
    expect(await verifyAdminSession(session)).toBe(false);
    // …but valid for its single purpose while no account exists.
    expect(await verifyMigrationSession(session)).toBe(true);
  });

  it("returns 403 for a valid non-admin HA user", async () => {
    await seedStoredHa();
    wsBehavior = { isAdmin: false };
    mockHaConfig();
    const r = await login({ haToken: "user-token" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("not_admin");
    expect(r.setCookie).toBeNull();
  });

  it("refuses migration when the admin role cannot be checked (isAdmin null is never enough)", async () => {
    await seedStoredHa();
    wsBehavior = { resultSuccess: false };
    mockHaConfig();
    const r = await login({ haToken: "stored-tok" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("not_admin");
    expect(r.setCookie).toBeNull();
    const { hasLocalAccount } = await import("@/db/local-account");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("ignores a caller-supplied haUrl: a fake server returning a version never proves anything", async () => {
    await seedStoredHa("https://ha.stored", "stored-tok");
    wsBehavior = { isAdmin: true };
    const probed: string[] = [];
    globalThis.fetch = mock(async (url: any) => {
      probed.push(String(url));
      if (String(url).startsWith("https://evil.test")) {
        return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
      }
      // Real stored HA rejects the attacker's token.
      return new Response("Unauthorized", { status: 401 });
    });
    const r = await login({ haUrl: "https://evil.test", haToken: "fake-tok" });
    expect(r.status).toBe(401);
    expect(r.setCookie).toBeNull();
    expect(probed.length).toBeGreaterThan(0);
    expect(probed.every((u) => u.startsWith("https://ha.stored"))).toBe(true);
    const { hasLocalAccount } = await import("@/db/local-account");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("returns 401 without cookie when the stored HA is unreachable", async () => {
    await seedStoredHa();
    wsBehavior = { isAdmin: true };
    globalThis.fetch = mock(async () => { throw new Error("connect ECONNREFUSED"); });
    const r = await login({ haToken: "stored-tok" });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("invalid_credentials");
    expect(r.setCookie).toBeNull();
  });

  it("falls back to the stored URL when only the token is sent", async () => {
    const { setConfig } = await import("@/db");
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    await setConfig("ha_url", "https://ha.stored");
    await setConfig("ha_token", "stored-tok");
    const r = await login({ haToken: "stored-tok" });
    expect(r.status).toBe(200);
    expect(wsUrls[wsUrls.length - 1]).toContain("wss://ha.stored/api/websocket");
  });

  it("migrates: legacy session creates the local account, then local login takes over", async () => {
    const { setConfig } = await import("@/db");
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    await setConfig("ha_url", "https://ha.stored");
    await setConfig("ha_token", "stored-tok");
    await setConfig("setup_seen", "1");

    const legacy = await login({ haToken: "stored-tok" });
    expect(legacy.status).toBe(200);
    expect(legacy.body.needsLocalAccount).toBe(true);
    const migrationToken = sessionFromSetCookie(legacy.setCookie);
    const cookies = cookiesWith(migrationToken);

    // The migration cookie opens NOTHING on the dashboard: GET and PUT
    // of protected endpoints answer 403 (indistinguishable from anon).
    const { GET: statusGet } = await import("@/web/pages/api/giltza/status");
    const dashGet = (await statusGet({
      request: new Request("http://localhost/api/giltza/status"),
      cookies,
    } as any)) as Response;
    expect(dashGet.status).toBe(403);
    const { PUT: setupPut } = await import("@/web/pages/api/giltza/setup");
    const dashPut = (await setupPut({
      request: new Request("http://localhost/api/giltza/setup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ externalUrl: "https://x.example.com" }),
      }),
      cookies,
    } as any)) as Response;
    expect(dashPut.status).toBe(403);

    const { POST: createAccountPost } = await import("@/web/pages/api/giltza/auth/create-local-account");

    // Without the session: forbidden.
    const anonRes = (await createAccountPost({
      request: new Request("http://localhost/api/giltza/auth/create-local-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "owner", password: STRONG }),
      }),
      cookies: noCookies,
    } as any)) as Response;
    expect(anonRes.status).toBe(403);

    // Weak password: field-level 400, nothing created.
    const weakRes = (await createAccountPost({
      request: new Request("http://localhost/api/giltza/auth/create-local-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "owner", password: "weak" }),
      }),
      cookies,
    } as any)) as Response;
    expect(weakRes.status).toBe(400);
    expect(((await weakRes.json()) as any).field).toBe("localPassword");

    // Strong password: created once.
    const okRes = (await createAccountPost({
      request: new Request("http://localhost/api/giltza/auth/create-local-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "Owner", password: STRONG }),
      }),
      cookies,
    } as any)) as Response;
    expect(okRes.status).toBe(200);
    expect(((await okRes.json()) as any).username).toBe("owner");
    // Creation upgraded the browser to a full session cookie…
    const upgraded = sessionFromSetCookie(okRes.headers.get("set-cookie"));
    const { getAdminUserId } = await import("@/shared/admin-auth");
    const { verifyMigrationSession } = await import("@/shared/auth");
    expect(await getAdminUserId(new Request("http://localhost/api/giltza/status"), cookiesWith(upgraded))).toBe("session");
    // …and the presented migration cookie is now dead everywhere.
    expect(await verifyMigrationSession(migrationToken)).toBe(false);
    const afterGet = (await statusGet({
      request: new Request("http://localhost/api/giltza/status"),
      cookies,
    } as any)) as Response;
    expect(afterGet.status).toBe(403);

    // Second creation attempt: 409.
    const againRes = (await createAccountPost({
      request: new Request("http://localhost/api/giltza/auth/create-local-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "other", password: STRONG }),
      }),
      cookies,
    } as any)) as Response;
    expect(againRes.status).toBe(409);

    // From now on: local login works, HA login is refused.
    const local = await login({ username: "owner", password: STRONG });
    expect(local.status).toBe(200);
    const haAgain = await login({ haToken: "stored-tok" });
    expect(haAgain.status).toBe(400);
    expect(haAgain.body.code).toBe("local_login_required");
  });
});

describe("POST /api/giltza/auth/create-local-account (wizard step 1)", () => {
  // T1: the legitimate wizard flow arrives from loopback in tests; public
  // peers are exercised explicitly below.
  async function postCreate(
    body: unknown,
    cookies: Cookies = noCookies,
    opts: { clientAddress?: string; headers?: Record<string, string> } = {},
  ) {
    const { POST } = await import("@/web/pages/api/giltza/auth/create-local-account");
    const res = (await POST({
      request: new Request("http://localhost/api/giltza/auth/create-local-account", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(opts.headers ?? {}) },
        body: JSON.stringify(body),
      }),
      cookies,
      clientAddress: "clientAddress" in opts ? opts.clientAddress : "127.0.0.1",
    } as any)) as Response;
    let parsed: any = null;
    try { parsed = await res.json(); } catch {}
    return { status: res.status, body: parsed, setCookie: res.headers.get("set-cookie") };
  }

  it("fresh install: unauthenticated step 1 creates the account and issues the local session", async () => {
    const { getLocalAccountRow, verifyLocalAccount, hasLocalAccount } = await import("@/db/local-account");
    expect(await hasLocalAccount()).toBe(false);
    const r = await postCreate({ username: "Owner", password: STRONG });
    expect(r.status).toBe(200);
    expect(r.body.username).toBe("owner");
    const session = sessionFromSetCookie(r.setCookie);
    const row = await getLocalAccountRow("owner");
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain(STRONG);
    expect(await verifyLocalAccount("owner", STRONG)).toBe(true);
    // The issued cookie is a real local session (step 2 runs under it).
    const { getAdminUserId } = await import("@/shared/admin-auth");
    expect(await getAdminUserId(new Request("http://localhost/api/giltza/setup"), cookiesWith(session))).toBe("session");
    // Second creation attempt (even with that session): 409.
    const again = await postCreate({ username: "other", password: STRONG }, cookiesWith(session));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("account_exists");
  });

  it("fresh install: weak password is field-level 400 and creates nothing", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate({ username: "owner", password: "weak" });
    expect(r.status).toBe(400);
    expect(r.body.field).toBe("localPassword");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("concurrent step-1 creates with different usernames: exactly one 200, one 409, one row", async () => {
    const { countLocalAccounts } = await import("@/db/local-account");
    const [a, b] = await Promise.all([
      postCreate({ username: "alice", password: STRONG }),
      postCreate({ username: "bob", password: STRONG }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(await countLocalAccounts()).toBe(1);
  });

  it("legacy install (complete HA config): unauthenticated step 1 is refused 403", async () => {
    const { setConfig } = await import("@/db");
    const { hasLocalAccount } = await import("@/db/local-account");
    await setConfig("ha_url", "https://ha.stored");
    await setConfig("ha_token", "stored-tok");
    const r = await postCreate({ username: "owner", password: STRONG });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("forbidden");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("T1: fresh install from a public peer without the setup token is refused 403", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate({ username: "owner", password: STRONG }, noCookies, { clientAddress: "203.0.113.10" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("setup_token_required");
    expect(r.setCookie).toBeNull();
    expect(await hasLocalAccount()).toBe(false);
  });

  it("T1: fresh install with a missing client address fails closed (not local)", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate({ username: "owner", password: STRONG }, noCookies, { clientAddress: undefined });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("setup_token_required");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("T1: public client behind a same-host proxy (loopback socket, public XFF) is refused", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate(
      { username: "owner", password: STRONG },
      noCookies,
      { clientAddress: "127.0.0.1", headers: { "x-forwarded-for": "203.0.113.99" } },
    );
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("setup_token_required");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("T1: public peer with a wrong setup token is refused 403", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    process.env.SETUP_TOKEN = "correct-enrollment-token-0123456789";
    try {
      const r = await postCreate(
        { username: "owner", password: STRONG, setupToken: "wrong-token" },
        noCookies,
        { clientAddress: "203.0.113.10" },
      );
      expect(r.status).toBe(403);
      expect(await hasLocalAccount()).toBe(false);
    } finally {
      delete process.env.SETUP_TOKEN;
    }
  });

  it("T1: public peer with the correct SETUP_TOKEN (header) creates the account and gets the session", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    process.env.SETUP_TOKEN = "correct-enrollment-token-0123456789";
    try {
      const r = await postCreate(
        { username: "owner", password: STRONG },
        noCookies,
        { clientAddress: "203.0.113.10", headers: { "x-setup-token": "correct-enrollment-token-0123456789" } },
      );
      expect(r.status).toBe(200);
      expect(r.body.username).toBe("owner");
      const session = sessionFromSetCookie(r.setCookie);
      const { getAdminUserId } = await import("@/shared/admin-auth");
      expect(await getAdminUserId(new Request("http://localhost/api/giltza/setup"), cookiesWith(session))).toBe("session");
      expect(await hasLocalAccount()).toBe(true);
    } finally {
      delete process.env.SETUP_TOKEN;
    }
  });

  it("T1: public peer with the correct SETUP_TOKEN (body field) creates the account", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    process.env.SETUP_TOKEN = "correct-enrollment-token-0123456789";
    try {
      const r = await postCreate(
        { username: "owner", password: STRONG, setupToken: "correct-enrollment-token-0123456789" },
        noCookies,
        { clientAddress: "198.51.100.7" },
      );
      expect(r.status).toBe(200);
      expect(await hasLocalAccount()).toBe(true);
    } finally {
      delete process.env.SETUP_TOKEN;
    }
  });

  it("T1: loopback wizard flow still works with no token configured", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    expect(process.env.SETUP_TOKEN).toBeUndefined();
    const r = await postCreate({ username: "owner", password: STRONG }, noCookies, { clientAddress: "::1" });
    expect(r.status).toBe(200);
    expect(await hasLocalAccount()).toBe(true);
  });

  // ── Owner re-verification (follow-up): exact legitimate-peer cases ──

  it("re-verify (1): loopback step 1 (no token) creates the account and emits a session usable as admin", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate({ username: "owner", password: STRONG }, noCookies, { clientAddress: "127.0.0.1" });
    expect(r.status).toBe(200);
    expect(await hasLocalAccount()).toBe(true);
    const session = sessionFromSetCookie(r.setCookie);
    const { verifyAdminSession } = await import("@/shared/auth");
    expect(await verifyAdminSession(session)).toBe(true);
    // The issued cookie opens a protected endpoint (what wizard step 2 /
    // the dashboard need next) — not merely a well-formed token.
    const { GET: statusGet } = await import("@/web/pages/api/giltza/status");
    const res = (await statusGet({
      request: new Request("http://localhost/api/giltza/status"),
      cookies: cookiesWith(session),
      clientAddress: "127.0.0.1",
    } as any)) as Response;
    expect(res.status).toBe(200);
  });

  it("re-verify (2): ingress header from a loopback peer creates the account without a token", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate(
      { username: "owner", password: STRONG },
      noCookies,
      { clientAddress: "127.0.0.1", headers: { "x-ingress-path": "/api/hassio_ingress/abc" } },
    );
    expect(r.status).toBe(200);
    expect(await hasLocalAccount()).toBe(true);
  });

  it("re-verify (2b): ingress header alone from a public peer does NOT authenticate in standalone", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate(
      { username: "owner", password: STRONG },
      noCookies,
      { clientAddress: "203.0.113.10", headers: { "x-ingress-path": "/api/hassio_ingress/abc" } },
    );
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("setup_token_required");
    expect(await hasLocalAccount()).toBe(false);
  });

  it("re-verify (3): LAN peer without token gets 403, with SETUP_TOKEN (body) succeeds", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const denied = await postCreate({ username: "owner", password: STRONG }, noCookies, { clientAddress: "192.168.1.50" });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("setup_token_required");
    expect(await hasLocalAccount()).toBe(false);
    process.env.SETUP_TOKEN = "correct-enrollment-token-0123456789";
    try {
      const ok = await postCreate(
        { username: "owner", password: STRONG, setupToken: "correct-enrollment-token-0123456789" },
        noCookies,
        { clientAddress: "192.168.1.50" },
      );
      expect(ok.status).toBe(200);
      expect(await hasLocalAccount()).toBe(true);
    } finally {
      delete process.env.SETUP_TOKEN;
    }
  });

  it("re-verify (4): same-host proxy forwarding a loopback client still succeeds without token", async () => {
    const { hasLocalAccount } = await import("@/db/local-account");
    const r = await postCreate(
      { username: "owner", password: STRONG },
      noCookies,
      { clientAddress: "127.0.0.1", headers: { "x-forwarded-for": "127.0.0.1" } },
    );
    expect(r.status).toBe(200);
    expect(await hasLocalAccount()).toBe(true);
  });

  it("re-verify (5): legacy install + valid admin session from a public IP creates the account (no token)", async () => {
    const { setConfig } = await import("@/db");
    const { hasLocalAccount } = await import("@/db/local-account");
    await setConfig("ha_url", "https://ha.stored");
    await setConfig("ha_token", "stored-tok");
    const { createAdminSession } = await import("@/shared/auth");
    const session = await createAdminSession();
    const r = await postCreate({ username: "owner", password: STRONG }, cookiesWith(session), { clientAddress: "203.0.113.10" });
    expect(r.status).toBe(200);
    expect(await hasLocalAccount()).toBe(true);
  });
});

describe("session-gated admin APIs", () => {
  it("accepts the local-login cookie on /setup once setup is complete", async () => {
    const { setConfig } = await import("@/db");
    await createAccount("setup-owner");
    await setConfig("ha_url", "https://ha.test");
    await setConfig("ha_token", "tok");
    await setConfig("setup_seen", "1");
    const r = await login({ username: "setup-owner", password: STRONG });
    expect(r.status).toBe(200);
    const cookies = cookiesWith(sessionFromSetCookie(r.setCookie));
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).complete).toBe(true);
  });

  it("revokes the session at logout: a copied cookie gets 403 on a protected endpoint (b2)", async () => {
    await createAccount("logout-owner");
    const r = await login({ username: "logout-owner", password: STRONG });
    expect(r.status).toBe(200);
    const session = sessionFromSetCookie(r.setCookie);
    const cookies = cookiesWith(session);

    const { GET: statusGet } = await import("@/web/pages/api/giltza/status");
    const okRes = (await statusGet({
      request: new Request("http://localhost/api/giltza/status"),
      cookies,
    } as any)) as Response;
    expect(okRes.status).toBe(200);

    const { POST } = await import("@/web/pages/api/giltza/auth/logout");
    const out = (await POST({
      request: new Request("http://localhost/api/giltza/auth/logout", { method: "POST" }),
      cookies,
    } as any)) as Response;
    expect(out.status).toBe(200);

    // The copied cookie is now worthless everywhere.
    const { verifyAdminSession } = await import("@/shared/auth");
    expect(await verifyAdminSession(session)).toBe(false);
    const afterRes = (await statusGet({
      request: new Request("http://localhost/api/giltza/status"),
      cookies,
    } as any)) as Response;
    expect(afterRes.status).toBe(403);

    // A fresh login mints a new working session (distinct expiry ms).
    await new Promise((res) => setTimeout(res, 5));
    const again = await login({ username: "logout-owner", password: STRONG });
    expect(again.status).toBe(200);
    expect(await verifyAdminSession(sessionFromSetCookie(again.setCookie))).toBe(true);
  });

  it("clears the session on logout", async () => {
    const { POST } = await import("@/web/pages/api/giltza/auth/logout");
    const res = (await POST({} as any)) as Response;
    expect(res.status).toBe(200);
    const cleared = res.headers.get("set-cookie") ?? "";
    expect(cleared).toContain("session=;");
    expect(cleared).toContain("Max-Age=0");
  });

  it("reports admin status via /auth/status", async () => {
    await createAccount("status-owner");
    const r = await login({ username: "status-owner", password: STRONG });
    const request = new Request("http://localhost/api/giltza/auth/status");
    const { GET } = await import("@/web/pages/api/giltza/auth/status");
    const authed = (await GET({ request, cookies: cookiesWith(sessionFromSetCookie(r.setCookie)) } as any)) as Response;
    const authedBody = (await authed.json()) as any;
    expect(authedBody.admin).toBe(true);
    expect(authedBody.needsLocalAccount).toBe(false);
    const anon = (await GET({ request, cookies: noCookies } as any)) as Response;
    const anonBody = (await anon.json()) as any;
    expect(anonBody.admin).toBe(false);
    expect(anonBody.needsLocalAccount).toBe(false);
  });

  it("reports needsLocalAccount on a legacy install without a local account", async () => {
    const { GET } = await import("@/web/pages/api/giltza/auth/status");
    const request = new Request("http://localhost/api/giltza/auth/status");
    const anon = (await GET({ request, cookies: noCookies } as any)) as Response;
    const body = (await anon.json()) as any;
    expect(body.admin).toBe(false);
    expect(body.needsLocalAccount).toBe(true);
  });
});
