import type { APIRoute } from "astro";
import { json } from "@/shared/giltza";
import { authorizeApprovalDecision, decideOpenRequest } from "@/shared/open-request-service";

/**
 * Approve a pending open request (executes it exactly once through the
 * shared open execution path). Auth: admin session (console fallback),
 * the dedicated HA-automation callback secret, or a write-scope API
 * token (mobile_automation). Read tokens are rejected.
 */
export const POST: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const auth = await authorizeApprovalDecision(request, cookies, clientAddress);
  if (!auth.ok) return auth.response;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Open request not found", code: "request_not_found" }, 404);
  }
  const decided = await decideOpenRequest(id, "approve", auth.decidedBy);
  return json(decided.body, decided.status);
};
