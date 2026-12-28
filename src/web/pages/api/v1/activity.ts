import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { activityResponse } from "@/shared/activity-api";

/**
 * Activity feed (scope `read`); identical contract to the console endpoint.
 * T16: read-scope tokens do not receive `guestSlug` (see GuestView).
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const auth = await authenticateApiToken(request, "read", clientAddress);
  if (!auth.ok) return auth.response;

  return activityResponse(request.url, { omitGuestSlug: auth.scope !== "write" });
};
