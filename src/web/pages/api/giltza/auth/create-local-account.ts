import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { getAdminUserId } from "@/shared/admin-auth";
import { createAdminSession, verifyMigrationSession, SESSION_COOKIE } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { getEffectiveConfig } from "@/shared/setup";
import { validateLocalAccountFields, normalizeLocalUsername } from "@/shared/local-account";
import { createLocalAccount, hasLocalAccount } from "@/db/local-account";
import { json } from "@/shared/giltza";

/**
 * POST /api/giltza/auth/create-local-account — persists the standalone
 * local administrator account. This is wizard step 1 (and the legacy
 * migration gate): the account exists on the server before anything else.
 *
 * Authorization, by install state:
 * - Fresh install (no complete HA config anywhere, no account yet): the
 *   first-run wizard may call this with NO session. The account is
 *   created and a `session` cookie is issued in the same response, so
 *   step 2 (HA URL+token via PUT /setup) runs under that local session.
 * - Legacy install (complete HA config stored by the old flow, no
 *   account yet): an admin-capable credential is required — either a
 *   live pre-update session or the scoped migration session from the
 *   one-time HA-token login. The migration session is accepted ONLY
 *   here (every dashboard endpoint 403s it), carries a 10-min TTL, and
 *   is upgraded to a full session cookie in this response — by then the
 *   account exists, which kills the migration credential itself.
 * - Any account already exists: 409, never overwrite.
 * - Add-on mode: 400 (ingress needs no local account).
 *
 * The password is stored only as a scrypt hash; it is never logged.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Local accounts are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  if (await hasLocalAccount().catch(() => false)) {
    return json(
      { error: "A local administrator account already exists", code: "account_exists", field: "localUsername" },
      409,
    );
  }

  const admin = await getAdminUserId(request, cookies, clientAddress);
  const viaMigration = await verifyMigrationSession(cookies.get(SESSION_COOKIE)?.value);
  const hasSession = admin === "session" || viaMigration;
  const eff = await getEffectiveConfig();
  const hasCompleteHaConfig = !!eff.haUrl && !!eff.haToken;
  // Unauthenticated creation is only the fresh-install step 1: once a
  // complete HA config exists (legacy install), claiming the first local
  // account requires proving HA ownership via a session first (full
  // pre-update session or the scoped migration session).
  const freshUnauthenticated = !hasSession && !hasCompleteHaConfig;
  if (!hasSession && !freshUnauthenticated) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const username = typeof body?.username === "string" ? body.username : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const errors = validateLocalAccountFields(username, password);
  if (errors.length > 0) {
    const first = errors[0]!;
    return json({ error: first.message, code: "invalid_body", field: first.field, detail: errors }, 400);
  }
  try {
    const acc = await createLocalAccount(username, password);
    const payload = { ok: true, username: acc.username || normalizeLocalUsername(username) };
    if (viaMigration) {
      // Upgrade in place: the browser gets a full admin session now that
      // the account exists (which also instantly kills the presented
      // migration credential for any other holder of a copy).
      const session = await createAdminSession();
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json", "Set-Cookie": sessionCookieHeader(session, request) },
      });
    }
    if (freshUnauthenticated) {
      // Step 1 just proved nothing yet beyond being first on a fresh
      // install — issue the local session so step 2 (HA) runs under it.
      const session = await createAdminSession();
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json", "Set-Cookie": sessionCookieHeader(session, request) },
      });
    }
    return json(payload);
  } catch (e) {
    const err = e as Error & { code?: string; field?: string };
    if (err.code === "account_exists") {
      return json({ error: err.message, code: "account_exists", field: "localUsername" }, 409);
    }
    return json({ error: err.message || "Could not create the local account", code: "invalid_body", field: err.field ?? "localUsername" }, 400);
  }
};
