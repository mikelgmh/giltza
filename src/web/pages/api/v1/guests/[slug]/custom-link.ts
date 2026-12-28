import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { setCustomGuestSlug } from "@/shared/guest-api";

/** Set a personalised link slug (scope `write`). Body: { slug } — also accepts `customSlug`. */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const denied = await requireApiToken(request, "write", clientAddress);
  if (denied) return denied;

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
