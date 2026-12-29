import type { APIRoute } from "astro";
import { json } from "@/shared/giltza";
import { authorizeApprovalDecision, decideOpenRequest } from "@/shared/open-request-service";

/** Deny a pending open request (terminal, never actuates). Same auth as approve. */
export const POST: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const auth = await authorizeApprovalDecision(request, cookies, clientAddress);
  if (!auth.ok) return auth.response;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Open request not found", code: "request_not_found" }, 404);
  }
  const decided = await decideOpenRequest(id, "deny", auth.decidedBy);
  return json(decided.body, decided.status);
};
