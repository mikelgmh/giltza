import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { decideOpenRequestAudited } from "@/shared/open-request-service";
import { apiTokenActor } from "@/shared/guest-api";

/**
 * Approve a pending open request (Phase 3): `approve` scope ONLY — a
 * generic write token deliberately cannot do this. Requires
 * `confirm: true`; execution is exactly-once via `decideOpenRequest`
 * (decidedBy `api_token`, decidedVia `token:<id>`) and audited.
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

  const result = await decideOpenRequestAudited(id, "approve", actor);
  return json(result.body, result.status);
};
