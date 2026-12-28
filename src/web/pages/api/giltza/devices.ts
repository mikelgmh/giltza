import type { APIRoute } from "astro";
import { createEntity, validateEntityPayload } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import { listDevicesWithState } from "@/shared/device-api";

async function requireAdmin(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<boolean> {
  return (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
}

// Thin session-authenticated wrapper over `@/shared/device-api` (also backs
// the token-authenticated `/api/v1/devices`).
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  return json(await listDevicesWithState());
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const { name, entity_id, domain, service } = body ?? {};

  if (!entity_id || !domain || !service) {
    return json({ error: "entity_id, domain, service required", code: "invalid_body" }, 400);
  }
  // B10: optional payload, validated AT SAVE (never at open). Invalid
  // payload rejects the whole create and persists nothing.
  const payloadCheck = validateEntityPayload((body as any)?.payload);
  if (!payloadCheck.ok) {
    return json({ error: `invalid payload: ${payloadCheck.error}`, code: "invalid_body" }, 400);
  }
  try {
    const entity = await createEntity(name || entity_id, entity_id, domain, service, payloadCheck.value);
    return json(entity, 201);
  } catch (e) {
    const msg = (e as Error).message || "";
    if (msg.includes("UNIQUE") || msg.includes("unique") || msg.includes("duplicate")) {
      return json({ error: "entity_id already linked", code: "conflict" }, 409);
    }
    throw e;
  }
};
