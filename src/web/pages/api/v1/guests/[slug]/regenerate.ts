import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, regenerateGuest } from "@/shared/guest-api";

/** Rotate a guest link (scope `write`). Same payload as the admin route. */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const result = await regenerateGuest(slug, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
