import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import {
  SESSION_COOKIE,
  MIGRATION_SUBJECT,
  createAdminSession,
  getSessionSecret,
  revokeSession,
  verifyAdminSession,
  verifySession,
} from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { getSoleLocalAccountRow, updateSoleLocalAccountPassword } from "@/db/local-account";
import { bumpApiTokenEpoch } from "@/db/api-tokens";
import { verifyGuestPassword } from "@/db/guests";
import { isValidLocalPassword } from "@/shared/local-account";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import { json, getClientIp, ensureTrustedProxies } from "@/shared/giltza";

/**
 * POST /api/giltza/auth/change-password — change the standalone local
 * administrator password from Ajustes.
 *
 * Authorization: a valid local admin session (`ha-admin` subject) is
 * required. The scoped migration session (`ha-migration`, only ever
 * valid to create the first account) is refused 403 — by subject, even
 * after an account exists and the migration credential itself is dead.
 * No/invalid session is 401. Add-on mode needs no local account
 * (HA ingress is the identity) and answers 400 `not_needed`, like the
 * other local-account routes.
 *
 * Checks, in order: the current password must verify against the
 * stored scrypt hash (401 `invalid_current_password`, field
 * `currentPassword` — nothing else is revealed), then the new password
 * must satisfy the same strong policy as the wizard
 * (`isValidLocalPassword`) and match its confirmation (400
 * `weak_password` / `password_mismatch`, each with its field). Every
 * attempt first passes the shared login rate limiter keyed
 * `${clientIp}:local:${username}` (`getClientIp` trusted-proxy
 * resolution, exactly as login), so current-password guessing is
 * braked together with login guessing; a successful change resets
 * the bucket like a successful login. Passwords are never logged or
 * returned.
 *
 * T16: on success the API-token epoch is bumped (config
 * `api_token_epoch`), so every API/MCP token minted before this change
 * stops authenticating (`token_epoch_mismatch`); tokens minted after it
 * are stamped with the new epoch and work. The bump runs BEFORE the new
 * password is stored: if it fails, the change aborts and the old
 * password (and the tokens valid under it) remain in effect.
 *
 * Session rotation (PM decision): on success the PRESENTED session
 * token is revoked through the durable denylist (`revokeSession`) and
 * a fresh admin session is minted and set as the cookie, so this
 * browser keeps working without re-logging in while a copied old
 * cookie stops working immediately. HONEST LIMITATION: sessions
 * issued earlier in OTHER browsers are not invalidated by a password
 * change — tokens carry no version/issued-at claim to cut off against
 * (subject:expiry:hmac), so they live until their TTL, their own
 * logout, or the presented-token revocation above. No token-version
 * system was invented for this change.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json(
      { error: "Password change is not needed in add-on mode (open via Ingress)", code: "not_needed" },
      400,
    );
  }

  const token = cookies.get(SESSION_COOKIE)?.value;
  // A migration-subject credential is never an admin session here: 403
  // by subject, regardless of its (already dead) state-bound validity.
  const secret = token ? await getSessionSecret().catch(() => "") : "";
  const parsed = token && secret ? verifySession(token, secret) : null;
  if (parsed?.subject === MIGRATION_SUBJECT) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  if (!(await verifyAdminSession(token).catch(() => false))) {
    return json({ error: "Your session has expired. Sign in again.", code: "unauthorized" }, 401);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
  const confirmPassword = typeof body?.confirmPassword === "string" ? body.confirmPassword : "";
  if (!currentPassword) {
    return json({ error: "currentPassword is required", code: "invalid_body", field: "currentPassword" }, 400);
  }
  if (!newPassword) {
    return json({ error: "newPassword is required", code: "invalid_body", field: "newPassword" }, 400);
  }
  if (!confirmPassword) {
    return json({ error: "confirmPassword is required", code: "invalid_body", field: "confirmPassword" }, 400);
  }

  const row = await getSoleLocalAccountRow().catch(() => null);
  if (!row) {
    return json({ error: "No local administrator account exists", code: "not_needed" }, 400);
  }

  // Same brake as login, same bucket key: failures here and at login
  // accumulate together per client IP + account username.
  await ensureTrustedProxies().catch(() => {});
  const key = `${getClientIp(request, clientAddress)}:local:${row.username}`;
  const globalKey = `global:local:${row.username}`;
  const gate = loginRateLimiter.check(key);
  const globalGate = loginGlobalRateLimiter.check(globalKey);
  const blocked = !gate.allowed ? gate : !globalGate.allowed ? globalGate : null;
  if (blocked) {
    return json(
      { error: "Too many attempts. Try again later.", code: "rate_limited", retryAfter: blocked.retryAfter },
      429,
    );
  }

  // 1) Current password first: a wrong one learns nothing else.
  if (!verifyGuestPassword(currentPassword, row.passwordHash)) {
    return json(
      { error: "Current password is incorrect", code: "invalid_current_password", field: "currentPassword" },
      401,
    );
  }
  // 2) New-password policy (identical to the wizard's step 1).
  if (!isValidLocalPassword(newPassword)) {
    return json(
      {
        error: "password must be 8+ characters with upper, lower, number and symbol",
        code: "weak_password",
        field: "newPassword",
      },
      400,
    );
  }
  // 3) Confirmation must match.
  if (confirmPassword !== newPassword) {
    return json(
      { error: "Passwords do not match", code: "password_mismatch", field: "confirmPassword" },
      400,
    );
  }

  // T16: invalidate previously minted API tokens first (see header).
  await bumpApiTokenEpoch();

  let updated = false;
  try {
    updated = await updateSoleLocalAccountPassword(newPassword);
  } catch {
    // hashGuestPassword refuses weak passwords; unreachable after the
    // check above, but never store anything on that path.
    return json(
      {
        error: "password must be 8+ characters with upper, lower, number and symbol",
        code: "weak_password",
        field: "newPassword",
      },
      400,
    );
  }
  if (!updated) {
    return json({ error: "No local administrator account exists", code: "not_needed" }, 400);
  }

  // Rotate: revoke the presented token, then mint its replacement.
  // The replacement must differ from the revoked token (same-ms expiry
  // would otherwise re-issue the denied string), so re-mint briefly
  // if the clock has not ticked yet.
  loginRateLimiter.reset(key); // successes never count toward the limit
  loginGlobalRateLimiter.reset(globalKey);
  await revokeSession(token);
  let fresh = await createAdminSession();
  for (let i = 0; fresh === token && i < 5; i++) {
    await new Promise((r) => setTimeout(r, 3));
    fresh = await createAdminSession();
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Set-Cookie": sessionCookieHeader(fresh, request) },
  });
};
