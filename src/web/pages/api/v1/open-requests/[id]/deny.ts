import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { decideOpenRequestAudited } from "@/shared/open-request-service";
import { apiTokenActor } from "@/shared/guest-api";

/**
 * Deny a pending open request (Phase 3): `approve` scope ONLY (a generic
 * write token deliberately cannot decide requests). Requires
 * `confirm: true`; never actuates the door. Audited.
 */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "approve", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Invalid id", code: "invalid_body" }, 400);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (body?.confirm !== true) {
    return json({ error: "confirm: true is required for this operation", code: "confirm_required" }, 400);
  }

  const result = await decideOpenRequestAudited(id, "deny", actor);
  return json(result.body, result.status);
};
