import type { APIRoute } from "astro";
import {
  getOpenRequestById,
  expireOpenRequest,
  isOpenRequestExpired,
  verifyPollToken,
} from "@/db";
import { getClientIp, json } from "@/shared/giltza";
import { openRequestPollRateLimiter } from "@/shared/rate-limit";
import { openRequestResultView } from "@/shared/open-request-service";

/**
 * Guest polling for an approval request. Authenticated ONLY by the
 * per-request polling token issued at creation (Authorization: Bearer …
 * or X-Polling-Token header); the stored value is its SHA-256 hash.
 * Returns status pending/approved(with open result)/denied/expired,
 * lazily expiring stale pending rows on read.
 */
export const GET: APIRoute = async ({ request, params, clientAddress }) => {
  const ip = getClientIp(request, clientAddress);
  const limited = openRequestPollRateLimiter.check(ip);
  if (!limited.allowed) {
    return json(
      { error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter },
      429,
    );
  }

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Open request not found", code: "request_not_found" }, 404);
  }
  let req = await getOpenRequestById(id);
  if (!req) {
    return json({ error: "Open request not found", code: "request_not_found" }, 404);
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  const token = bearer || (request.headers.get("x-polling-token") ?? "").trim();
  if (!verifyPollToken(token, req.pollTokenHash)) {
    return json({ error: "Invalid polling token", code: "request_token_invalid" }, 401);
  }

  if (req.status === "pending" && isOpenRequestExpired(req)) {
    await expireOpenRequest(req.id);
    req = (await getOpenRequestById(id)) ?? req;
  }

  return json({
    id: req.id,
    status: req.status,
    expiresAt: req.expiresAt,
    decidedAt: req.decidedAt,
    result: openRequestResultView(req),
  });
};
