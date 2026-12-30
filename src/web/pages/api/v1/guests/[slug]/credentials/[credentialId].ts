import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, revokeGuestPasskeyCore } from "@/shared/guest-api";

/**
 * Revoke ONE passkey credential (scope `write`, Phase 2C): mirrors the
 * console DELETE /credentials semantics. Requires `confirm: true`.
 */
export const DELETE: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const credentialId = params.credentialId;
  if (!credentialId) {
    return json({ error: "Missing credentialId", code: "invalid_body" }, 400);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  const result = await revokeGuestPasskeyCore(slug, credentialId, {
    actor,
    confirm: body?.confirm === true,
    requireConfirm: true,
  });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
