import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import {
  ACTIVITY_DEFAULT_LIMIT,
  ACTIVITY_EXPORT_DEFAULT_LIMIT,
  ACTIVITY_EXPORT_MAX_LIMIT,
  ACTIVITY_MAX_LIMIT,
  ACTIVITY_TOTAL_HEADER,
  activityResponse,
} from "@/shared/activity-api";

export {
  ACTIVITY_DEFAULT_LIMIT,
  ACTIVITY_EXPORT_DEFAULT_LIMIT,
  ACTIVITY_EXPORT_MAX_LIMIT,
  ACTIVITY_MAX_LIMIT,
  ACTIVITY_TOTAL_HEADER,
};

/**
 * B03 diagnosable activity endpoint. The response builder lives in
 * `@/shared/activity-api` so the token-authenticated `/api/v1/activity`
 * returns the identical contract (bare-array JSON + `X-Total-Count` header,
 * or CSV export); this route only adds the session/ingress guard.
 */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }

  return activityResponse(request.url);
};
