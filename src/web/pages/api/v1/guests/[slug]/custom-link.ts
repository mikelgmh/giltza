import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, setCustomGuestSlug } from "@/shared/guest-api";

/** Set a personalised link slug (scope `write`). Body: { slug } — also accepts `customSlug`. */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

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

  const result = await setCustomGuestSlug(slug, body?.slug ?? body?.customSlug, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
