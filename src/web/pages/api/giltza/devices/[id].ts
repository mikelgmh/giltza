import type { APIRoute } from "astro";
import { getAdminUserId } from "@/shared/admin-auth";
import { getClientIp, json } from "@/shared/giltza";
import { deleteDeviceCore, renameDeviceFromBody } from "@/shared/device-api";
import { adminSessionActor } from "@/shared/guest-api";

// Thin session-authenticated wrappers over `@/shared/device-api` (also backs
// v1 PATCH and MCP rename_device; door deletion stays console-only).
export const PUT: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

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

export const DELETE: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return json({ error: "Invalid id", code: "invalid_body" }, 400);
  }

  const result = await deleteDeviceCore(id, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
