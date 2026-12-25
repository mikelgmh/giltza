import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { isFromHa } from "@/shared/admin-auth";
import { createAdminSession } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { probeHaAdmin, getEffectiveConfig } from "@/shared/setup";
import { createRateLimiter } from "@/shared/rate-limit";
import { hasLocalAccount, verifyLocalAccount } from "@/db/local-account";
import { json } from "@/shared/giltza";

// Basic brute-force brake for every login mode: 10 attempts / 10 min per
// client IP + identity (same shape as the multi-device password limiter).
const loginLimiter = createRateLimiter(10, 10 * 60_000);

function rateLimited(request: Request, clientAddress: string | undefined, identity: string) {
  const key = `${clientAddress ?? "unknown"}:${identity}`;
  const gate = loginLimiter.check(key);
  if (gate.allowed) return null;
  return json(
    { error: "Too many sign-in attempts. Try again later.", code: "rate_limited", retryAfter: gate.retryAfter },
    429,
  );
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
 * POST /api/giltza/auth/login — standalone admin login.
 *
 * Normal mode (a local administrator account exists): body
 * `{ username, password }` checked against the local scrypt hash. Wrong
 * password and unknown username return the exact same generic 401 (no
 * user-enumeration). Home Assistant credentials are never asked again.
 *
 * Legacy migration mode (no local account yet, HA config already stored by
 * an older install): body `{ haToken, haUrl? }` — the token alone (URL falls
 * back to the stored config) is validated live against Home Assistant
 * (`GET {haUrl}/api/config` + admin-role websocket check when available).
 * On success a session is issued with `needsLocalAccount: true`; the client
 * must then create the local account (POST /auth/create-local-account)
 * before the console opens. Once a local account exists this mode is
 * refused outright, so the HA token is asked exactly once in an install's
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
    const limited = rateLimited(request, clientAddress, `local:${username.toLowerCase()}`);
    if (limited) return limited;
    if (!username || !password) {
      return json({ error: "username and password are required", code: "invalid_body", field: "username" }, 400);
    }
    if (await verifyLocalAccount(username, password)) {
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
    const limited = rateLimited(request, clientAddress, "legacy-ha");
    if (limited) return limited;
    const eff = await getEffectiveConfig();
    const url = (typeof body?.haUrl === "string" && body.haUrl.trim()) || eff.haUrl;
    if (!url) {
      return json({ error: "haUrl and haToken are required", code: "invalid_body", field: "haUrl" }, 400);
    }
    const probe = await probeHaAdmin(url.trim().replace(/\/+$/, ""), haToken);
    if (!probe.ok) {
      return json({ error: probe.error, code: "invalid_credentials" }, 401);
    }
    if (probe.isAdmin === false) {
      return json({ error: "This Home Assistant user is not an administrator", code: "not_admin" }, 403);
    }
    return sessionResponse(request, { needsLocalAccount: true, adminRestricted: probe.isAdmin === null });
  }

  return json({ error: "username and password are required", code: "invalid_body", field: "username" }, 400);
};
