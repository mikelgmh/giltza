import type { APIRoute } from "astro";
import { listAdminAudit, countAdminAudit, type AdminAuditFilters } from "@/db";
import { getAdminUserId } from "@/shared/admin-auth";
import { ACTIVITY_TOTAL_HEADER } from "@/shared/activity-api";
import { json } from "@/shared/giltza";

/**
 * Console-only read of the Phase 1A admin audit log. Session/ingress admin
 * only (same guard as `/api/giltza/activity`); deliberately NOT exposed via
 * v1/MCP. Bare-array JSON + `X-Total-Count` like activity, newest first.
 * Filters: `action`, `entityKind`, `entity`/`entityRef`, `actorKind`,
 * `actorId`. Pagination: `limit` (default 100, max 500) / `offset`.
 */
function parseCount(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (raw === null || raw === "" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const url = new URL(request.url);
  const filters: AdminAuditFilters = {
    action: url.searchParams.get("action") || null,
    entityKind: url.searchParams.get("entityKind") || null,
    entityRef: url.searchParams.get("entityRef") || url.searchParams.get("entity") || null,
    actorKind: url.searchParams.get("actorKind") || null,
    actorId: url.searchParams.get("actorId") || url.searchParams.get("actor") || null,
  };
  const limit = parseCount(url.searchParams.get("limit"), 100, 1, 500);
  const offset = parseCount(url.searchParams.get("offset"), 0, 0, 1_000_000);

  const entries = await listAdminAudit(filters, limit, offset);
  const total = await countAdminAudit(filters);
  const res = json(entries);
  res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
  return res;
};
