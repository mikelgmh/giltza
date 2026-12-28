import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { isFromHa } from "@/shared/admin-auth";
import { createAdminSession, createMigrationSession, MIGRATION_TTL } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { probeHaAdmin, getEffectiveConfig } from "@/shared/setup";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import { hasLocalAccount, verifyLocalAccount } from "@/db/local-account";
import { json, getClientIp, ensureTrustedProxies } from "@/shared/giltza";

// Basic brute-force brake for every login mode: 10 failed attempts / 10 min
// per real client IP + identity. The IP comes from the project's trusted-
// proxy resolution (`getClientIp`): X-Forwarded-For is honoured only from
// loopback/TRUSTED_PROXIES peers, so an attacker reaching the port directly
// cannot rotate buckets by forging headers — while a real deployment
// behind a configured proxy buckets by the forwarded client IP. Counters
// are in-memory (reset on restart, not shared across instances — see
// src/shared/rate-limit.ts) and a successful login resets its bucket, so
// legitimate use never accumulates toward 429. The limiter instance is
// the shared `loginRateLimiter` (rate-limit.ts): change-password checks
// count toward the same buckets, since they guess the same password.
const loginLimiter = loginRateLimiter;

async function rateGate(request: Request, clientAddress: string | undefined, identity: string) {
  await ensureTrustedProxies().catch(() => {});
  const key = `${getClientIp(request, clientAddress)}:${identity}`;
  const globalKey = `global:${identity}`;
  const gate = loginLimiter.check(key);
  const globalGate = loginGlobalRateLimiter.check(globalKey);
  const blocked = !gate.allowed ? gate : !globalGate.allowed ? globalGate : null;
  return {
    key,
    globalKey,
    limited: blocked
      ? json(
          { error: "Too many sign-in attempts. Try again later.", code: "rate_limited", retryAfter: blocked.retryAfter },
          429,
        )
      : null,
  };
}

function sessionResponse(request: Request, extra: Record<string, unknown>) {
  return createAdminSession().then((session) => {
    const headers = { "Set-Cookie": sessionCookieHeader(session, request) };
    return new Response(JSON.stringify({ ok: true, ...extra }), {
      status: 200,
      headers: { "Content-Type": "application/json", ...headers },
    });
  });
}

/**
 * Migration response: the cookie carries the narrow migration subject
 * (short TTL), NOT a dashboard session — every dashboard endpoint
 * answers 403 to it; only POST /auth/create-local-account accepts it.
 */
function migrationSessionResponse(request: Request) {
  return createMigrationSession().then((session) => {
    const headers = { "Set-Cookie": sessionCookieHeader(session, request, MIGRATION_TTL) };
    return new Response(JSON.stringify({ ok: true, needsLocalAccount: true }), {
      status: 200,
      headers: { "Content-Type": "application/json", ...headers },
    });
  });
}

/**
 * POST /api/giltza/auth/login — standalone admin login.
 *
 * Normal mode (a local administrator account exists): body
 * `{ username, password }` checked against the local scrypt hash. Wrong
 * password and unknown username return the exact same generic 401 (no
 * user-enumeration). Home Assistant credentials are never asked again.
 *
 * Legacy migration mode (no local account yet, HA config already stored by
 * an older install): body `{ haToken }` only. The URL is ALWAYS the stored
 * effective HA URL — a `haUrl` in the body is deliberately ignored, so a
 * caller-supplied URL can never redirect the proof to a fake server. The
 * token is validated live against that stored HA (`GET /api/config` +
 * websocket admin check) and migration additionally requires a PROVEN
 * administrator (`isAdmin === true`): the `null` "role unknown" outcome
 * that the old HA login tolerated is refused here (403), because this
 * one-time step is what claims the first local account. On success a
 * SCOPED migration session is issued (subject `ha-migration`, 10-min
 * TTL, `needsLocalAccount: true`): it authenticates nothing else — the
 * client must then create the local account
 * (POST /auth/create-local-account, the one endpoint that accepts it)
 * before the console opens, and creating the account kills it. Once a
 * local account exists this mode is refused
 * outright, so the HA token is asked exactly once in an install's
 * lifetime: in the first-run wizard (fresh installs) or in this one-time
 * migration (legacy installs).
 *
 * In add-on mode this endpoint is unnecessary (ingress is the admin path)
 * and returns 400.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON || (await isFromHa(request, clientAddress))) {
    return json({ error: "Login is not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const localSet = await hasLocalAccount().catch(() => false);
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const haToken = typeof body?.haToken === "string" ? body.haToken.trim() : "";

  // ── Local account login ──
  if (username || password) {
    const { limited, key, globalKey } = await rateGate(request, clientAddress, `local:${username.toLowerCase()}`);
    if (limited) return limited;
    if (!username || !password) {
      return json({ error: "username and password are required", code: "invalid_body", field: "username" }, 400);
    }
    if (await verifyLocalAccount(username, password)) {
      loginLimiter.reset(key); // successes never count toward the limit
      loginGlobalRateLimiter.reset(globalKey);
      return sessionResponse(request, {});
    }
    // Generic on purpose: never reveal whether the username exists.
    return json({ error: "Invalid username or password", code: "invalid_credentials" }, 401);
  }

  // ── Legacy migration login (HA token, one-time) ──
  if (haToken) {
    if (localSet) {
      return json(
        {
          error: "This installation uses a local administrator account. Sign in with your username and password.",
          code: "local_login_required",
        },
        400,
      );
    }
    const { limited, key: legacyKey, globalKey: legacyGlobalKey } = await rateGate(request, clientAddress, "legacy-ha");
    if (limited) return limited;
    // The stored effective URL is the ONLY Home Assistant ever probed for
    // migration. body.haUrl is ignored on purpose: accepting a
    // caller-supplied URL would let a fake server "prove" admin rights.
    const eff = await getEffectiveConfig();
    const storedUrl = (eff.haUrl ?? "").trim().replace(/\/+$/, "");
    if (!storedUrl) {
      return json({ error: "haUrl and haToken are required", code: "invalid_body", field: "haUrl" }, 400);
    }
    const probe = await probeHaAdmin(storedUrl, haToken);
    if (!probe.ok) {
      return json({ error: probe.error, code: "invalid_credentials" }, 401);
    }
    // Migration claims the first local account, so it requires a PROVEN
    // administrator on the stored HA. Both `false` (non-admin user) and
    // `null` (role could not be checked) are refused — unlike the old
    // HA login, which tolerated `null`.
    if (probe.isAdmin !== true) {
      return json(
        { error: "This Home Assistant user is not a proven administrator", code: "not_admin" },
        403,
      );
    }
    loginLimiter.reset(legacyKey);
    loginGlobalRateLimiter.reset(legacyGlobalKey);
    return migrationSessionResponse(request);
  }

  return json({ error: "username and password are required", code: "invalid_body", field: "username" }, 400);
};
