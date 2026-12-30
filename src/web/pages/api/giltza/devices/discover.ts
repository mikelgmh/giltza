import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import { discoverDevices } from "@/shared/device-api";

// B09 contract (see discoverDevices in `@/shared/device-api`): candidates
// carry domain+service, total/domainCounts are additive over the returned
// list. Thin session-authenticated wrapper (also backs v1 + MCP).
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  return json(await discoverDevices());
};
