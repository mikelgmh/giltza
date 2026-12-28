import type { APIRoute } from "astro";
import { getGuestBySlug, listGuestCredentials } from "@/db";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { deviceBindRateLimiter } from "@/shared/rate-limit";
import { createRegistrationOptions, resolveWebAuthnConfig } from "@/shared/webauthn";

/**
 * PUBLIC endpoint (no admin auth): issues registration options for the
 * passkey enrollment ceremony. Possessing the link is the only prerequisite
 * to *request* options; authorization to actually store a credential is
 * enforced at verification time (first-bind window / multi-device password).
 */
export const POST: APIRoute = async ({ params, request, clientAddress }) => {
  await ensureTrustedProxies();
  const ip = getClientIp(request, clientAddress);
  const limited = deviceBindRateLimiter.check(`webauthn-reg:${ip}`);
  if (!limited.allowed) {
    return json({ error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter }, 429);
  }

  const slug = params.slug;
  if (!slug) return json({ error: "Missing slug", code: "invalid_body" }, 400);

  const guest = await getGuestBySlug(slug);
  if (!guest) return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  if (!guest.requirePasskey) {
    return json({ error: "This access does not use passkeys", code: "passkey_not_required" }, 403);
  }

  const config = await resolveWebAuthnConfig(request);
  if (!config) {
    return json(
      { error: "Passkeys need an https public URL (a domain, not an IP or plain http)", code: "passkey_not_configured" },
      500,
    );
  }

  const options = await createRegistrationOptions({
    slug,
    guestName: guest.name,
    config,
    existing: await listGuestCredentials(slug),
  });
  return json(options);
};
