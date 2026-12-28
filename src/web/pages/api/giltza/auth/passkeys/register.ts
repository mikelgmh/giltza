import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { requireLocalAdminSession } from "@/shared/admin-auth";
import { getSoleLocalAccountRow } from "@/db/local-account";
import { createAdminCredential, getAdminCredentialByCredentialId } from "@/db/admin-passkeys";
import { verifyGuestPassword } from "@/db/guests";
import { parseUserAgent } from "@/shared/user-agent";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import { verifyAdminRegistration, WebAuthnError } from "@/shared/webauthn";

/**
 * POST /api/giltza/auth/passkeys/register — verify a passkey attestation
 * and store its public key for the local administrator. Requires a valid
 * local admin session (standalone only) PLUS the current password
 * (step-up, shared login rate-limit bucket `local:<username>`):
 * enrolling a passkey creates a permanent credential, so a hijacked or
 * merely unlocked session must not be enough — same rule as Pocket ID
 * linking and change-password. Only the public key is stored.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Passkeys are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const guard = await requireLocalAdminSession(cookies, request, clientAddress);
  if (guard) return guard;

  const row = await getSoleLocalAccountRow().catch(() => null);
  if (!row) {
    return json({ error: "No local administrator account exists", code: "not_needed" }, 400);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const response = body?.response ?? body?.webauthn;
  if (!response || typeof response !== "object") {
    return json({ error: "Passkey registration required", code: "passkey_required" }, 403);
  }

  // Step-up: the current password, checked BEFORE the attestation (a
  // wrong password neither stores anything nor burns the challenge).
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  if (!currentPassword) {
    return json({ error: "currentPassword is required", code: "invalid_body", field: "currentPassword" }, 400);
  }
  await ensureTrustedProxies().catch(() => {});
  const ip = getClientIp(request, clientAddress);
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
  loginRateLimiter.reset(key); // password proven: successes never count toward the limit
  loginGlobalRateLimiter.reset(globalKey);

  let verified;
  try {
    verified = await verifyAdminRegistration({ username: row.username, response });
  } catch (e) {
    const code = e instanceof WebAuthnError ? e.code : "passkey_invalid";
    return json({ error: "Passkey registration could not be verified", code }, 403);
  }

  if (await getAdminCredentialByCredentialId(verified.credentialId)) {
    return json({ error: "This passkey is already registered", code: "passkey_already_registered" }, 409);
  }

  const customLabel = typeof body?.label === "string" ? body.label.trim().slice(0, 120) : "";
  const { browser, os } = parseUserAgent(request.headers.get("user-agent") ?? "");
  const label = customLabel || (`${browser} · ${os}`.trim().slice(0, 120) || null);

  try {
    await createAdminCredential({
      username: row.username,
      credentialId: verified.credentialId,
      publicKey: verified.publicKey,
      counter: verified.counter,
      transports: verified.transports,
      deviceType: verified.deviceType,
      backedUp: verified.backedUp,
      label,
    });
  } catch (e) {
    if (/unique/i.test(e instanceof Error ? `${e.message} ${(e as { cause?: unknown }).cause ?? ""}` : "")) {
      return json({ error: "This passkey is already registered", code: "passkey_already_registered" }, 409);
    }
    throw e;
  }
  return json({ success: true, credentialId: verified.credentialId }, 201);
};
