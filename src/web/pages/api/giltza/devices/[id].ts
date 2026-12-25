import type { APIRoute } from "astro";
import { deleteEntity, getEntity, updateEntityName, updateEntityPayload, validateEntityPayload } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

export const PUT: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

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
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return json({ error: "name must be a non-empty string", code: "invalid_body" }, 400);
  }

  const existing = await getEntity(id);
  if (!existing) {
    return json({ error: "Device not found", code: "not_found" }, 404);
  }

  // B10: optional payload in the same update; validated at save, null
  // clears it, absent leaves it untouched. Invalid rejects the whole PUT.
  const hasPayload = body !== null && typeof body === "object" && "payload" in body;
  let payloadValue: string | null = null;
  if (hasPayload) {
    const check = validateEntityPayload(body.payload);
    if (!check.ok) {
      return json({ error: `invalid payload: ${check.error}`, code: "invalid_body" }, 400);
    }
    payloadValue = check.value;
  }

  await updateEntityName(id, name);
  if (hasPayload) {
    await updateEntityPayload(id, payloadValue);
  }
  return json(await getEntity(id));
};

export const DELETE: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return json({ error: "Invalid id", code: "invalid_body" }, 400);
  }

  await deleteEntity(id);
  return json({ success: true });
};
