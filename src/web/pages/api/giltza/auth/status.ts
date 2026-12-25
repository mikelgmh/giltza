import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { hasLocalAccount } from "@/db/local-account";
import { json } from "@/shared/giltza";

/**
 * GET /api/giltza/auth/status — `{ admin, needsLocalAccount }` for the
 * console login gate. `needsLocalAccount` (standalone only) means a legacy
 * install has no local administrator account yet and the session holder
 * must create one before the console opens.
 */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  const admin = (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
  const needsLocalAccount = !IS_ADDON && !(await hasLocalAccount().catch(() => true));
  return json({ admin, needsLocalAccount });
};
