import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { createAdminSession } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { getAdminCredentialByCredentialId, touchAdminCredential } from "@/db/admin-passkeys";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import {
  isValidCeremonyId,
  verifyAdminAuthentication,
  WebAuthnError,
} from "@/shared/webauthn";

/**
 * PUBLIC endpoint (the /login page): verifies a passkey assertion and,
 * on success, issues the ordinary admin session cookie — the same
 * session a password login mints. Attempts share the login brute-force
 * buckets under the `passkey` identity (per-IP + global), so passkey
 * guessing is braked together with password guessing; a success
 * resets its bucket like a password login.
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Passkeys are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  await ensureTrustedProxies().catch(() => {});
  const ip = getClientIp(request, clientAddress);
  const key = `${ip}:passkey`;
  const globalKey = "global:passkey";
  const gate = loginRateLimiter.check(key);
  const globalGate = loginGlobalRateLimiter.check(globalKey);
  const blocked = !gate.allowed ? gate : !globalGate.allowed ? globalGate : null;
  if (blocked) {
    return json(
      { error: "Too many sign-in attempts. Try again later.", code: "rate_limited", retryAfter: blocked.retryAfter },
      429,
    );
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const ceremonyId = body?.ceremonyId;
  const response = body?.response ?? body?.webauthn;
  if (!isValidCeremonyId(ceremonyId)) {
    return json({ error: "ceremonyId required", code: "invalid_body" }, 400);
  }
  if (!response || typeof response !== "object") {
    return json({ error: "Passkey assertion required", code: "passkey_required" }, 403);
  }

  const credentialId = typeof response.id === "string" ? response.id : "";
  const credential = credentialId ? await getAdminCredentialByCredentialId(credentialId) : null;
  if (!credential) {
    return json({ error: "Passkey invalid", code: "passkey_invalid" }, 403);
  }

  try {
    const { newCounter } = await verifyAdminAuthentication({ ceremonyId, response, credential });
    await touchAdminCredential(credential.credentialId, newCounter);
  } catch (e) {
    const code = e instanceof WebAuthnError ? e.code : "passkey_invalid";
    return json({ error: "Passkey assertion could not be verified", code }, 403);
  }

  loginRateLimiter.reset(key); // successes never count toward the limit
  loginGlobalRateLimiter.reset(globalKey);
  const session = await createAdminSession();
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Set-Cookie": sessionCookieHeader(session, request) },
  });
};
