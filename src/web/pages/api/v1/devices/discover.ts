import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { discoverDevices } from "@/shared/device-api";

/** HA candidates not yet linked (scope `read`): same payload as the console discover. */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const auth = await authenticateApiToken(request, "read", clientAddress);
  if (!auth.ok) return auth.response;

  return json(await discoverDevices());
};
