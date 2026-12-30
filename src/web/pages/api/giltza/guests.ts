import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { getClientIp, json } from "@/shared/giltza";
import { ACTIVITY_TOTAL_HEADER } from "@/shared/activity-api";
import { adminSessionActor, createGuestFromBody, listGuestsPage, listGuestsWithMeta, parseListParams } from "@/shared/guest-api";

// Thin session-authenticated wrapper: the shared cores in `@/shared/guest-api`
// hold the exact list/create contract (response shapes, error codes) and are
// reused verbatim by the Bearer-token `/api/v1/guests` surface.
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  // Phase 4A pass-through: params only when supplied; the console default
  // (no params) returns the full list exactly as before.
  const parsed = parseListParams(new URL(request.url).searchParams, { allowActiveValid: true });
  if (!parsed.ok) {
    return json({ error: parsed.error, code: parsed.code }, 400);
  }
  if (!parsed.present) {
    return json(await listGuestsWithMeta());
  }
  const { rows, total } = await listGuestsPage(parsed.query, "full");
  const res = json(rows);
  res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
  return res;
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await createGuestFromBody(body, { requestOrigin: new URL(request.url).origin, actor });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
