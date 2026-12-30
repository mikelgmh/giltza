import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, resetGuestUsesCore } from "@/shared/guest-api";

/**
 * Reset one door use counter (scope `write`, Phase 2D): sets that grant's
 * `uses` to 0 and `usesResetAt` to today. `{entityId}` accepts the numeric
 * door id (as in `entityIds` grants) or the HA `entity_id` string.
 */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const entityId = params.entityId;
  if (!entityId) {
    return json({ error: "Missing entityId", code: "invalid_body" }, 400);
  }

  const result = await resetGuestUsesCore(slug, entityId, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
