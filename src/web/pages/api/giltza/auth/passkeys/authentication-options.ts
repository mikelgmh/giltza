import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { listAdminCredentials } from "@/db/admin-passkeys";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { deviceBindRateLimiter } from "@/shared/rate-limit";
import {
  createAdminAuthenticationOptions,
  isValidCeremonyId,
  resolveWebAuthnConfig,
} from "@/shared/webauthn";

/**
 * PUBLIC endpoint (the /login page): issues discoverable authentication
 * options for administrator passkey sign-in. The client supplies a
 * `ceremonyId` that keys the single-use challenge slot. Possession of
 * an enrolled authenticator + user verification is the login proof;
 * verified inside `POST .../passkeys/authenticate`.
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Passkeys are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  await ensureTrustedProxies().catch(() => {});
  const ip = getClientIp(request, clientAddress);
  const limited = deviceBindRateLimiter.check(`admin-passkey-auth:${ip}`);
  if (!limited.allowed) {
    return json({ error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter }, 429);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const ceremonyId = body?.ceremonyId;
  if (!isValidCeremonyId(ceremonyId)) {
    return json({ error: "ceremonyId required", code: "invalid_body" }, 400);
  }

  const credentials = await listAdminCredentials();
  if (credentials.length === 0) {
    return json({ error: "No passkey registered for the administrator", code: "passkey_not_registered" }, 403);
  }

  const config = await resolveWebAuthnConfig(request);
  if (!config) {
    return json(
      { error: "Passkeys need an https public URL (a domain, not an IP or plain http)", code: "passkey_not_configured" },
      500,
    );
  }

  const options = await createAdminAuthenticationOptions({ ceremonyId, config, credentials });
  return json(options);
};
