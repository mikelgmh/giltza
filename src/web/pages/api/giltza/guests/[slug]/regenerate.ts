import type { APIRoute } from "astro";
import { getAdminUserId } from "@/shared/admin-auth";
import { getClientIp, json } from "@/shared/giltza";
import { adminSessionActor, regenerateGuest } from "@/shared/guest-api";

/**
 * Admin: rotates a guest link. Mints a fresh unique slug and moves the
 * grants to it; device bindings are dropped so the new link binds once on
 * its first visit. Bumps `updated_at` and returns the full guest (same
 * shape as PUT). Shared core: `@/shared/guest-api` (also backs v1).
 */
export const POST: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const result = await regenerateGuest(slug, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
