import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import { buildStatus } from "@/shared/status-api";

// Thin session-authenticated wrapper over `@/shared/status-api` (also backs
// the token-authenticated `/api/v1/status` health polls).
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }

  return json(await buildStatus());
};
