import type { APIRoute } from "astro";
import {
  getOpenRequestById,
  expireOpenRequest,
  isOpenRequestExpired,
  verifyPollToken,
} from "@/db";
import { getClientIp, json } from "@/shared/giltza";
import { openRequestPollRateLimiter } from "@/shared/rate-limit";
import { cancelOpenRequestForGuest, openRequestPollingStatus, openRequestResultView } from "@/shared/open-request-service";

/**
 * Guest polling for an approval request. Authenticated ONLY by the
 * per-request polling token issued at creation (Authorization: Bearer …
 * or X-Polling-Token header); the stored value is its SHA-256 hash.
 * GET returns the derived guest-polling status: pending / executing
 * (approved, HA actuation in flight, `result` still null — in progress,
 * never terminal) / approved (with stored open result) / denied /
 * expired / cancelled, lazily expiring stale pending rows on read.
 * `executing` is additive on this surface only (the stored/admin status
 * stays `approved`); the current guest client defensively also treats a
 * legacy `approved`+null poll as executing, so an older server paired
 * with the current client degrades to the same keep-waiting behaviour
 * instead of a false failure.
 * DELETE (Phase 4B) cancels the guest's own pending request; approval
 * tokens die with it and nothing is executed.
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
    status: openRequestPollingStatus(req),
    expiresAt: req.expiresAt,
    decidedAt: req.decidedAt,
    result: openRequestResultView(req),
  });
};

export const DELETE: APIRoute = async ({ request, params, clientAddress }) => {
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
  const req = await getOpenRequestById(id);
  if (!req) {
    return json({ error: "Open request not found", code: "request_not_found" }, 404);
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  const token = bearer || (request.headers.get("x-polling-token") ?? "").trim();
  if (!verifyPollToken(token, req.pollTokenHash)) {
    return json({ error: "Invalid polling token", code: "request_token_invalid" }, 401);
  }

  const result = await cancelOpenRequestForGuest(id, {
    kind: "guest_polling",
    id: `request:${id}`,
    label: "guest polling",
    scope: null,
    ip,
  });
  return json(result.body, result.status);
};
