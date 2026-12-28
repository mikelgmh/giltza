import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { listDevicesWithState } from "@/shared/device-api";

/** Doors/devices with live HA state (scope `read`). */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const denied = await requireApiToken(request, "read", clientAddress);
  if (denied) return denied;

  return json(await listDevicesWithState());
};
