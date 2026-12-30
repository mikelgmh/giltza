import type { APIRoute } from "astro";
import { authenticateApiToken, requireApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { createDeviceFromBody, listDevicesWithState } from "@/shared/device-api";
import { apiTokenActor } from "@/shared/guest-api";

/** Doors/devices with live HA state (scope `read`). */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const denied = await requireApiToken(request, "read", clientAddress);
  if (denied) return denied;

  return json(await listDevicesWithState());
};

/**
 * Link a door (scope `write`): same validation as the console POST
 * (required entity_id/domain/service, B10 payload rules, 409 on duplicate).
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await createDeviceFromBody(body, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
