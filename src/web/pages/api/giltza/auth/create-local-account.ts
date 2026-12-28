import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { getAdminUserId, isLoopbackPeer } from "@/shared/admin-auth";
import { createAdminSession, verifyMigrationSession, SESSION_COOKIE } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { getEffectiveConfig } from "@/shared/setup";
import { validateLocalAccountFields, normalizeLocalUsername } from "@/shared/local-account";
import { createLocalAccount, hasLocalAccount } from "@/db/local-account";
import { getClientIp, json } from "@/shared/giltza";
import { isValidSetupToken, presentedSetupToken } from "@/shared/setup-token";

/**
 * POST /api/giltza/auth/create-local-account — persists the standalone
 * local administrator account. This is wizard step 1 (and the legacy
 * migration gate): the account exists on the server before anything else.
 *
 * Authorization, by install state:
 * - Fresh install (no complete HA config anywhere, no account yet): the
 *   first-run wizard may call this with NO session, but ONLY from a
 *   trusted local peer or with the one-time enrollment setup token (T1):
 *   a loopback effective client or HA ingress, or a valid `SETUP_TOKEN`
 *   (env) presented via the `X-Setup-Token` header / `setupToken` body
 *   field. A public peer without the token gets 403 — above all a public
 *   client arriving through a same-host reverse proxy (loopback socket,
 *   public `X-Forwarded-For`) is judged by its forwarded address, not by
 *   the loopback socket. Fail-closed: a missing/unknown client address is
 *   NOT local. The account is created and a `session` cookie is issued
 *   in the same response, so step 2 (HA URL+token via PUT /setup) runs
 *   under that local session.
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

  // Parse the body up front (deferring the 400 below the auth checks, as
  // before) so the enrollment token can be read from it on the fresh path.
  let body: any = {};
  let bodyInvalid = false;
  try {
    body = await request.json();
  } catch {
    bodyInvalid = true;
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
  // T1 gate for that fresh path: trusted local peer (loopback effective
  // client / ingress) or the one-time SETUP_TOKEN. `getClientIp` resolves
  // the effective client: the socket peer wins unless it sits on a trusted
  // path (loopback same-host proxy / TRUSTED_PROXIES), in which case the
  // forwarded address decides — so a public client behind a same-host
  // proxy is NOT mistaken for a local one.
  let freshAuthorized = false;
  if (freshUnauthenticated) {
    const effectiveIp = getClientIp(request, clientAddress);
    const forwardedPresent =
      !!(request.headers.get("x-forwarded-for") ?? "").trim() || !!(request.headers.get("x-real-ip") ?? "").trim();
    // `getClientIp` returns "unknown" for a loopback socket with no
    // forwarding headers, so the bare loopback socket must count on its
    // own; with forwarding headers present (same-host proxy), the
    // forwarded address decides instead.
    const fromTrustedLocalPeer =
      admin === "ingress" ||
      (isLoopbackPeer(clientAddress) && (!forwardedPresent || isLoopbackPeer(effectiveIp)));
    freshAuthorized =
      fromTrustedLocalPeer || isValidSetupToken(presentedSetupToken(request, body));
    if (!freshAuthorized) {
      return json(
        {
          error:
            "First account creation from a non-local address requires the enrollment setup token (SETUP_TOKEN) or a local connection",
          code: "setup_token_required",
        },
        403,
      );
    }
  }
  if (!hasSession && !freshUnauthenticated) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  if (bodyInvalid) {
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
    if (freshAuthorized) {
      // Step 1 just proved local/operator presence on a fresh install —
      // issue the local session so step 2 (HA) runs under it.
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
