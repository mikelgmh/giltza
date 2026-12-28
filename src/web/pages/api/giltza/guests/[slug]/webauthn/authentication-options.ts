import type { APIRoute } from "astro";
import { getGuestBySlug, getGuestEntities, listGuestCredentials } from "@/db";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { guestAccessRateLimiter } from "@/shared/rate-limit";
import { createAuthenticationOptions, resolveWebAuthnConfig } from "@/shared/webauthn";

/**
 * PUBLIC endpoint: issues per-open authentication options (challenge bound to
 * slug + entity) listing every credential enrolled for the access. The
 * signed assertion is verified inside `POST /api/giltza/open` before any
 * Home Assistant actuation.
 */
export const POST: APIRoute = async ({ params, request, clientAddress }) => {
  await ensureTrustedProxies();
  const ip = getClientIp(request, clientAddress);
  const slug = params.slug ?? "";
  const limited = guestAccessRateLimiter.check(`webauthn-auth:${ip}:${slug}`);
  if (!limited.allowed) {
    return json({ error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter }, 429);
  }

  if (!slug) return json({ error: "Missing slug", code: "invalid_body" }, 400);

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const entityId = typeof body?.entity_id === "string" ? body.entity_id.trim() : "";
  if (!entityId) return json({ error: "entity_id required", code: "invalid_body" }, 400);

  const guest = await getGuestBySlug(slug);
  if (!guest) return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  if (!guest.requirePasskey) {
    return json({ error: "This access does not use passkeys", code: "passkey_not_required" }, 403);
  }

  const credentials = await listGuestCredentials(slug);
  if (credentials.length === 0) {
    return json({ error: "No passkey registered for this access", code: "passkey_not_registered" }, 403);
  }

  const grants = await getGuestEntities(slug);
  if (!grants.some((g) => g.entityId === entityId)) {
    return json({ error: "Entity not granted to this guest", code: "entity_not_granted" }, 403);
  }

  const config = await resolveWebAuthnConfig(request);
  if (!config) {
    return json(
      { error: "Passkeys need an https public URL (a domain, not an IP or plain http)", code: "passkey_not_configured" },
      500,
    );
  }

  const options = await createAuthenticationOptions({ slug, entityId, config, credentials });
  return json(options);
};
