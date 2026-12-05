import { describe, it, expect, beforeAll, afterAll, afterEach, mock } from "bun:test";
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

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
  if (savedHaUrl === undefined) delete process.env.HA_URL; else process.env.HA_URL = savedHaUrl;
  if (savedHaToken === undefined) delete process.env.HA_TOKEN; else process.env.HA_TOKEN = savedHaToken;
  if (savedSessionSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = savedSessionSecret;
  (globalThis as any).WebSocket = RealWebSocket;
  const { setConfig } = await import("@/db");
  for (const k of ["ha_url", "ha_token", "external_url"]) {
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

async function login(body: unknown, url = "http://localhost/api/giltza/auth/login") {
  const { POST } = await import("@/web/pages/api/giltza/auth/login");
  const request = new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = (await POST({ request, cookies: noCookies } as any)) as Response;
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

describe("auth sessions (shared/auth)", () => {
  it("creates and verifies a session, rejects tampered and expired ones", async () => {
    const { createSession, verifySession } = await import("@/shared/auth");
    const token = createSession("ha-admin", "secret");
    expect(verifySession(token, "secret")).toMatchObject({ subject: "ha-admin" });
    expect(verifySession(token + "x", "secret")).toBeNull();
    expect(verifySession(token, "other")).toBeNull();
    expect(verifySession("not-a-token", "secret")).toBeNull();
    const expired = createSession("ha-admin", "secret", -1000);
    expect(verifySession(expired, "secret")).toBeNull();
  });

  it("persists one session secret across calls", async () => {
    const { getSessionSecret } = await import("@/shared/auth");
    const a = await getSessionSecret();
    const b = await getSessionSecret();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });
});

describe("POST /api/giltza/auth/login", () => {
  it("returns 400 when url+token are missing and nothing is stored", async () => {
    const { setConfig } = await import("@/db");
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
    const r = await login({});
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_body");
  });

  it("returns 401 for an invalid HA token (REST probe fails)", async () => {
    mockHaConfig("", 401);
    const r = await login({ haUrl: "https://ha.test", haToken: "bad" });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("invalid_credentials");
    expect(r.setCookie).toBeNull();
  });

  it("emits a Secure cookie when login arrives over HTTPS (M2)", async () => {
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    const r = await login(
      { haUrl: "https://ha.test", haToken: "good" },
      "https://casa.local/api/giltza/auth/login",
    );
    expect(r.status).toBe(200);
    expect(r.setCookie).toContain("; Secure");
    // ...but plain http LAN logins keep working without it.
    const plain = await login({ haUrl: "https://ha.test", haToken: "good" });
    expect(plain.status).toBe(200);
    expect(plain.setCookie).not.toContain("Secure");
  });

  it("emits a session cookie for a valid admin token", async () => {
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    const r = await login({ haUrl: "https://ha.test", haToken: "good" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    const session = sessionFromSetCookie(r.setCookie);
    expect(session.split(":").length).toBe(3);
    // The cookie authenticates admin APIs.
    const { getAdminUserId } = await import("@/shared/admin-auth");
    const request = new Request("http://localhost/api/giltza/status");
    expect(await getAdminUserId(request, cookiesWith(session))).toBe("session");
    expect(await getAdminUserId(request, noCookies)).toBeNull();
  });

  it("returns 403 for a valid non-admin HA user", async () => {
    wsBehavior = { isAdmin: false };
    mockHaConfig();
    const r = await login({ haUrl: "https://ha.test", haToken: "user-token" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("not_admin");
    expect(r.setCookie).toBeNull();
  });

  it("accepts a valid token when the admin role cannot be checked (documented limitation)", async () => {
    wsBehavior = { resultSuccess: false };
    mockHaConfig();
    const r = await login({ haUrl: "https://ha.test", haToken: "good" });
    expect(r.status).toBe(200);
    expect(r.body.adminRestricted).toBe(true);
  });

  it("falls back to the stored config when fields are omitted", async () => {
    const { setConfig } = await import("@/db");
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    await setConfig("ha_url", "https://ha.stored");
    await setConfig("ha_token", "stored-tok");
    const r = await login({});
    expect(r.status).toBe(200);
    // The probe hit the stored URL.
    expect(wsUrls[wsUrls.length - 1]).toContain("wss://ha.stored/api/websocket");
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
  });
});

describe("session-gated admin APIs", () => {
  it("accepts the login cookie on /setup once setup is complete", async () => {
    const { setConfig } = await import("@/db");
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    await setConfig("ha_url", "https://ha.test");
    await setConfig("ha_token", "tok");
    await setConfig("setup_seen", "1");
    const r = await login({ haUrl: "https://ha.test", haToken: "tok" });
    expect(r.status).toBe(200);
    const cookies = cookiesWith(sessionFromSetCookie(r.setCookie));
    const { GET } = await import("@/web/pages/api/giltza/setup");
    const request = new Request("http://localhost/api/giltza/setup");
    const res = (await GET({ request, cookies } as any)) as Response;
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).complete).toBe(true);
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
    await setConfig("setup_seen", "");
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
    const { GET } = await import("@/web/pages/api/giltza/auth/status");
    wsBehavior = { isAdmin: true };
    mockHaConfig();
    const r = await login({ haUrl: "https://ha.test", haToken: "tok" });
    const request = new Request("http://localhost/api/giltza/auth/status");
    const authed = (await GET({ request, cookies: cookiesWith(sessionFromSetCookie(r.setCookie)) } as any)) as Response;
    expect(((await authed.json()) as any).admin).toBe(true);
    const anon = (await GET({ request, cookies: noCookies } as any)) as Response;
    expect(((await anon.json()) as any).admin).toBe(false);
  });
});
