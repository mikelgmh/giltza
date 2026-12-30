import type { APIRoute } from "astro";
import { authenticateApiToken, requireApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { ACTIVITY_TOTAL_HEADER } from "@/shared/activity-api";
import { createDeviceFromBody, listDevicesPage, listDevicesWithState } from "@/shared/device-api";
import { apiTokenActor, parseListParams } from "@/shared/guest-api";

/** Doors/devices with live HA state (scope `read`). Phase 4A: optional
 *  limit/offset/q (active/valid are ignored for devices); no params ->
 *  legacy full array. */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const denied = await requireApiToken(request, "read", clientAddress);
  if (denied) return denied;

  const parsed = parseListParams(new URL(request.url).searchParams, { allowActiveValid: false });
  if (!parsed.ok) {
    return json({ error: parsed.error, code: parsed.code }, 400);
  }
  if (!parsed.present) {
    return json(await listDevicesWithState());
  }
  const { rows, total } = await listDevicesPage(parsed.query);
  const res = json(rows);
  res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
  return res;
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
