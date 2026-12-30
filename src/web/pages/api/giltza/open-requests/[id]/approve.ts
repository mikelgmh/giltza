import type { APIRoute } from "astro";
import { json } from "@/shared/giltza";
import { authorizeApprovalDecision, decideOpenRequest } from "@/shared/open-request-service";
import { resolveRequestNotifyLang } from "@/shared/notify-i18n";

/**
 * Approve a pending open request (executes it exactly once through the
 * shared open execution path). Auth: admin session (console fallback,
 * `console`) or the per-request approval token as Bearer
 * (`approval_link`, single-decision while pending/unexpired). Wrong,
 * expired or used tokens get the generic `approval_link_invalid`.
 */
export const POST: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Open request not found", code: "request_not_found" }, 404);
  }
  const auth = await authorizeApprovalDecision(request, cookies, clientAddress, id);
  if (!auth.ok) return auth.response;
  // Open-result notifications from this execution are written in the
  // deciding browser's language (lang cookie / Accept-Language).
  const decided = await decideOpenRequest(
    id,
    "approve",
    auth.decidedBy,
    auth.decidedVia ?? null,
    resolveRequestNotifyLang(request.headers),
  );
  return json(decided.body, decided.status);
};
