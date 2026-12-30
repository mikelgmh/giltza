import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { renameDeviceFromBody } from "@/shared/device-api";
import { apiTokenActor } from "@/shared/guest-api";

/**
 * Rename a door (scope `write`): `{name, payload?}` only — entity_id,
 * domain and service are immutable and ignored if sent (console PUT parity).
 * There is deliberately no DELETE on this surface.
 */
export const PATCH: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return json({ error: "Invalid id", code: "invalid_body" }, 400);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await renameDeviceFromBody(id, body, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
