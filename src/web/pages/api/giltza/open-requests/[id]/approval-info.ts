import type { APIRoute } from "astro";
import { getApprovalInfo, approvalLinkInvalidResponse } from "@/shared/open-request-service";

/**
 * Sanitized info for the public approval page (`/approval/<id>`).
 * Authenticated ONLY by the per-request approval token (Bearer), while
 * the request is pending and unexpired. Wrong/expired/used tokens —
 * and unknown ids — all get the same generic 403 with no guest or
 * entity details. The token travels in the URL fragment (never the
 * query string), so it is not sent to servers or logs; the page reads
 * it client-side and presents it here as a Bearer header.
 */
export const GET: APIRoute = async ({ request, params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return approvalLinkInvalidResponse();
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  const service = (request.headers.get("x-approval-service") ?? "").trim() || null;
  const info = await getApprovalInfo(id, bearer, service).catch(() => null);
  if (!info) return approvalLinkInvalidResponse();
  return new Response(JSON.stringify(info), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
};
