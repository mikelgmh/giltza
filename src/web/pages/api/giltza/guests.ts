import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import { createGuestFromBody, listGuestsWithMeta } from "@/shared/guest-api";

// Thin session-authenticated wrapper: the shared cores in `@/shared/guest-api`
// hold the exact list/create contract (response shapes, error codes) and are
// reused verbatim by the Bearer-token `/api/v1/guests` surface.
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  return json(await listGuestsWithMeta());
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await createGuestFromBody(body, { requestOrigin: new URL(request.url).origin });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
