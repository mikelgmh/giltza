import type { APIRoute } from "astro";
import { authenticateApiTokenForScopes } from "@/shared/api-auth";
import { ACTIVITY_TOTAL_HEADER } from "@/shared/activity-api";
import { json } from "@/shared/giltza";
import { listOpenRequestsForApi } from "@/shared/open-request-service";
import type { OpenRequestListStatus } from "@/db";

/**
 * Read-only open-request listing (Phase 1C; Phase 3 adds the `approve`
 * scope). Every scope may list: `read` gets the sanitised public view (no
 * slug/IP/user-agent/geo); `write` and `approve` get the write-level view
 * (IP + user-agent, geo ONLY when the access has geofencing enabled).
 * Deciding is NOT here — approve/deny live at /{id}/approve|deny under the
 * dedicated `approve` scope. Bare-array JSON + `X-Total-Count`, like
 * `/api/v1/activity`. Defaults: `status=pending` (the console queue shape).
 */
const STATUSES: OpenRequestListStatus[] = ["pending", "approved", "denied", "expired", "cancelled", "all"];

function parseCount(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (raw === null || raw === "" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const auth = await authenticateApiTokenForScopes(request, ["read", "write", "approve"], clientAddress);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status") ?? "pending";
  if (!STATUSES.includes(statusParam as OpenRequestListStatus)) {
    return json({ error: "Invalid status filter (pending|approved|denied|expired|cancelled|all)", code: "invalid_body" }, 400);
  }
  const limit = parseCount(url.searchParams.get("limit"), 50, 1, 100);
  const offset = parseCount(url.searchParams.get("offset"), 0, 0, 1_000_000);

  const { rows, total } = await listOpenRequestsForApi({
    status: statusParam as OpenRequestListStatus,
    limit,
    offset,
    scope: auth.scope === "read" ? "read" : "write",
  });
  const res = json(rows);
  res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
  return res;
};
