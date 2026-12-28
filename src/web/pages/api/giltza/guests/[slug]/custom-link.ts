import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import { setCustomGuestSlug } from "@/shared/guest-api";

/**
 * Admin: set a personalised link slug (/guest/<custom-slug>; 16-50 chars
 * mixing letters and digits — see validateCustomSlug). Grants follow,
 * device bindings are dropped and the 5-minute first-bind window restarts.
 * Body: { slug: string } (also accepts `customSlug`).
 */
export const POST: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await setCustomGuestSlug(slug, body?.slug ?? body?.customSlug);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
