import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, unlinkGuestDevicesCore } from "@/shared/guest-api";

/**
 * Binding recovery (scope `write`, Phase 2C): unlink ALL linked devices
 * (and passkey credentials) so the link can bind again — mirrors the
 * console DELETE semantics exactly. Requires `confirm: true`.
 */
export const DELETE: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  const result = await unlinkGuestDevicesCore(slug, { actor, confirm: body?.confirm === true, requireConfirm: true });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
