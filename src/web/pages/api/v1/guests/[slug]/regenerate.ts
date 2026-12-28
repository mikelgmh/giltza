import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { regenerateGuest } from "@/shared/guest-api";

/** Rotate a guest link (scope `write`). Same payload as the admin route. */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const denied = await requireApiToken(request, "write", clientAddress);
  if (denied) return denied;

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const result = await regenerateGuest(slug);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
