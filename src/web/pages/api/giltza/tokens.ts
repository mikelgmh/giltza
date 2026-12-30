import type { APIRoute } from "astro";
import {
  createApiToken,
  listApiTokens,
  parseApiTokenTimestamp,
  DEFAULT_API_TOKEN_TTL_DAYS,
  MAX_API_TOKEN_TTL_DAYS,
  type ApiTokenScope,
} from "@/db";
import { getSoleLocalAccountRow } from "@/db/local-account";
import { getAdminCredentialByCredentialId, touchAdminCredential } from "@/db/admin-passkeys";
import { verifyGuestPassword } from "@/db/guests";
import { getAdminUserId } from "@/shared/admin-auth";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import { isValidCeremonyId, verifyAdminAuthentication, WebAuthnError } from "@/shared/webauthn";

/**
 * Admin (session/ingress) token management for the programmatic v1 API.
 * The plaintext token is returned exactly once, in the POST response;
 * lists only ever expose the display prefix, never hashes or plaintext.
 *
 * T16 hardening:
 * - Expiry: minted tokens always carry an expiry. The body may select it
 *   with `expiresInDays` (integer 1..3650) or an explicit future
 *   `expiresAt`; when neither is sent the default is 90 days.
 * - Step-up: minting a WRITE- or APPROVE-scope token from a standalone
 *   local admin session requires re-authentication — either
 *   `currentPassword` (verified against the sole local account under the
 *   shared login rate-limit buckets, exactly like passkey registration and
 *   OIDC linking) or a fresh admin passkey assertion (`ceremonyId` +
 *   `response`, issued by the existing authentication-options endpoint
 *   and verified like passkey sign-in). Read-scope minting needs no
 *   step-up. (Approve is a door-deciding credential, so it steps up like
 *   write even though it cannot mutate guests/devices.)
 * - Ingress fallback: when the session is ingress-only (add-on mode via
 *   the Home Assistant Supervisor, which already authenticated the HA
 *   user before proxying — or the dev-admin bypass) there is no local
 *   password to re-verify, so write/approve minting is allowed without
 *   step-up.
 *   A standalone SESSION without a local account, by contrast, fails
 *   closed (`step_up_unavailable`): a hijacked session cookie must not
 *   mint write tokens when no credential exists to step up with.
 */
async function requireMode(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<"ingress" | "session" | null> {
  return getAdminUserId(request, cookies, clientAddress);
}

/** Step-up gate for write/approve minting from a local admin session.
 *  Returns a ready Response on denial, or null when the step-up proved
 *  possession of the password / an enrolled passkey. `scopeLabel` keeps
 *  the historical "write" wording for write tokens. */
async function requireWriteStepUp(
  request: Request,
  body: any,
  clientAddress?: string,
  scopeLabel: "write" | "approve" = "write",
): Promise<Response | null> {
  const row = await getSoleLocalAccountRow().catch(() => null);
  if (!row) {
    return json(
      { error: `${scopeLabel === "approve" ? "Approve" : "Write"} tokens require a local administrator account for step-up verification`, code: "step_up_unavailable" },
      403,
    );
  }

  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const ceremonyId = body?.ceremonyId;
  const assertion = body?.response ?? body?.webauthn;

  await ensureTrustedProxies().catch(() => {});
  const ip = getClientIp(request, clientAddress);

  if (currentPassword) {
    // Password step-up: same buckets and errors as passkey registration /
    // OIDC linking (`local:<username>` under the login limiters).
    const key = `${ip}:local:${row.username}`;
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
    if (!verifyGuestPassword(currentPassword, row.passwordHash)) {
      return json(
        { error: "Current password is incorrect", code: "invalid_current_password", field: "currentPassword" },
        401,
      );
    }
    loginRateLimiter.reset(key); // password proven: successes never count
    loginGlobalRateLimiter.reset(globalKey);
    return null;
  }

  if (isValidCeremonyId(ceremonyId) && assertion && typeof assertion === "object") {
    // Passkey step-up: same ceremony machinery + buckets as passkey
    // sign-in (`passkey` identity under the login limiters).
    const key = `${ip}:passkey`;
    const globalKey = "global:passkey";
    const gate = loginRateLimiter.check(key);
    const globalGate = loginGlobalRateLimiter.check(globalKey);
    const blocked = !gate.allowed ? gate : !globalGate.allowed ? globalGate : null;
    if (blocked) {
      return json(
        { error: "Too many attempts. Try again later.", code: "rate_limited", retryAfter: blocked.retryAfter },
        429,
      );
    }
    const credentialId = typeof assertion?.id === "string" ? assertion.id : "";
    const credential = credentialId ? await getAdminCredentialByCredentialId(credentialId) : null;
    if (!credential) {
      return json({ error: "Passkey invalid", code: "passkey_invalid" }, 403);
    }
    try {
      const { newCounter } = await verifyAdminAuthentication({ ceremonyId, response: assertion, credential });
      await touchAdminCredential(credential.credentialId, newCounter);
    } catch (e) {
      const code = e instanceof WebAuthnError ? e.code : "passkey_invalid";
      return json({ error: "Passkey assertion could not be verified", code }, 403);
    }
    loginRateLimiter.reset(key);
    loginGlobalRateLimiter.reset(globalKey);
    return null;
  }

  return json(
    { error: `currentPassword is required to create a ${scopeLabel} token`, code: "invalid_body", field: "currentPassword" },
    400,
  );
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireMode(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  return json(await listApiTokens());
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const mode = await requireMode(request, cookies, clientAddress);
  if (!mode) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) {
    return json({ error: "name required (max 120 chars)", code: "invalid_body" }, 400);
  }
  const scope: ApiTokenScope = body?.scope === undefined ? "read" : body.scope;
  if (scope !== "read" && scope !== "write" && scope !== "approve") {
    return json({ error: "scope must be read, write or approve", code: "invalid_body" }, 400);
  }

  // Expiry selection (default 90 days). `expiresAt` wins when both are sent.
  let expiresAt: string | undefined;
  let expiresInDays: number | undefined;
  if (body?.expiresAt !== undefined && body?.expiresAt !== null) {
    const parsed = typeof body.expiresAt === "string" ? parseApiTokenTimestamp(body.expiresAt) : null;
    if (!parsed || parsed.getTime() <= Date.now()) {
      return json(
        { error: "expiresAt must be a future date-time", code: "invalid_body", field: "expiresAt" },
        400,
      );
    }
    expiresAt = body.expiresAt;
  } else if (body?.expiresInDays !== undefined) {
    const days = body.expiresInDays;
    if (!Number.isInteger(days) || days < 1 || days > MAX_API_TOKEN_TTL_DAYS) {
      return json(
        { error: `expiresInDays must be an integer between 1 and ${MAX_API_TOKEN_TTL_DAYS}`, code: "invalid_body", field: "expiresInDays" },
        400,
      );
    }
    expiresInDays = days;
  } else {
    expiresInDays = DEFAULT_API_TOKEN_TTL_DAYS;
  }

  // Step-up (write/approve scope from a local session only; see header).
  if (scope !== "read" && mode === "session") {
    const denied = await requireWriteStepUp(request, body, clientAddress, scope);
    if (denied) return denied;
  }

  const created = await createApiToken(name, scope, { expiresAt, expiresInDays });
  return json(created, 201);
};
