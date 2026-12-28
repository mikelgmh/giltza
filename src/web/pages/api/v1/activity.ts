import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { activityResponse } from "@/shared/activity-api";

/** Activity feed (scope `read`); identical contract to the console endpoint. */
export const GET: APIRoute = async ({ request }) => {
  const denied = await requireApiToken(request, "read");
  if (denied) return denied;

  return activityResponse(request.url);
};
