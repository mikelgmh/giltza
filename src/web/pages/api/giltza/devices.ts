import type { APIRoute } from "astro";
import { getAllEntities, createEntity, validateEntityPayload } from "@/db";
import { getDb, guestEntitiesTable } from "@/db/connection";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { resolveHaConfig, fetchHaStates, json } from "@/shared/giltza";

async function requireAdmin(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<boolean> {
  return (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const entities = await getAllEntities();

  // Live state from HA (graceful: 'unknown' when HA is unreachable)
  const { url, token } = await resolveHaConfig();
  const states = await fetchHaStates(url, token);
  const stateMap = new Map((states ?? []).map((s) => [s.entity_id, s.state]));

  // Guest count per entity
  const db = await getDb();
  const grants = await db.select().from(guestEntitiesTable);
  const guestCount = new Map<number, number>();
  for (const g of grants as any[]) {
    guestCount.set(g.entityId, (guestCount.get(g.entityId) ?? 0) + 1);
  }

  return json(
    entities.map((e) => ({
      ...e,
      state: stateMap.get(e.entity_id) ?? "unknown",
      guestCount: guestCount.get(e.id) ?? 0,
    })),
  );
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
