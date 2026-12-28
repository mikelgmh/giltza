import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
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

type Cookies = { get: (name: string) => { value: string } | undefined };

async function adminCookies(): Promise<Cookies> {
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

describe("security rate-limit panel endpoint", () => {
  let cookies: Cookies;

  beforeAll(async () => {
    cookies = await adminCookies();
  });

  it("snapshot exposes registered limiters with live bucket counts and stats", async () => {
    const { loginRateLimiter } = await import("@/shared/rate-limit");
    const key = "198.51.100.77:local:sec-panel-user";
    for (let i = 0; i < 3; i++) loginRateLimiter.check(key);

    const { GET } = await import("@/web/pages/api/giltza/security/rate-limits");
    const res = await jsonOf((await GET({ request: new Request("http://localhost/api/giltza/security/rate-limits"), cookies } as any)) as Response);
    expect(res.status).toBe(200);
    const login = res.body.limiters.find((l: any) => l.name === "login-ip");
    expect(login).toBeTruthy();
    expect(login.maxAttempts).toBe(10);
    expect(login.windowMs).toBe(600_000);
    expect(login.stats.checks).toBeGreaterThanOrEqual(3);
    const bucket = login.buckets.find((b: any) => b.key === key);
    expect(bucket).toBeTruthy();
    expect(bucket.ip).toBe("198.51.100.77");
    expect(bucket.identity).toBe("local:sec-panel-user");
    expect(bucket.count).toBe(3);
    expect(bucket.blocked).toBe(false);
    // The global twin is registered and reported too.
    expect(res.body.limiters.some((l: any) => l.name === "login-global")).toBe(true);
  });

  it("POST reset clears a bucket; unknown limiter 404s; unauthenticated 403s", async () => {
    const { loginRateLimiter } = await import("@/shared/rate-limit");
    const key = "198.51.100.78:local:sec-reset-user";
    loginRateLimiter.check(key);
    loginRateLimiter.check(key);

    const { GET, POST } = await import("@/web/pages/api/giltza/security/rate-limits");
    const reset = await jsonOf(
      (await POST({
        request: new Request("http://localhost/api/giltza/security/rate-limits", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limiter: "login-ip", key }),
        }),
        cookies,
      } as any)) as Response,
    );
    expect(reset.status).toBe(200);
    expect(reset.body.success).toBe(true);
    expect(loginRateLimiter.snapshot().some((b) => b.key === key)).toBe(false);

    const unknown = await jsonOf(
      (await POST({
        request: new Request("http://localhost/api/giltza/security/rate-limits", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limiter: "nope", key }),
        }),
        cookies,
      } as any)) as Response,
    );
    expect(unknown.status).toBe(404);

    const denied = await jsonOf(
      (await GET({ request: new Request("http://localhost/api/giltza/security/rate-limits"), cookies: { get: () => undefined } } as any)) as Response,
    );
    expect(denied.status).toBe(403);
  });
});
