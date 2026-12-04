import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

/** GET /api/giltza/auth/status — `{ admin: boolean }` for the console login gate. */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  const admin = (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
  return json({ admin });
};
