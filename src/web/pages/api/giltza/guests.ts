import type { APIRoute } from "astro";
import {
  listGuests,
  createGuest,
  getGuestEntities,
  grantGuestEntity,
  getEntity,
  isGuestAccessValid,
} from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import {
  computeGuestExpiry,
  json,
  type ExpiryPreset,
} from "@/shared/giltza";

const PRESETS: ExpiryPreset[] = ["24h", "today22", "7d", "permanent", "custom"];

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const now = new Date();
  const guests = await listGuests();
  const result = await Promise.all(
    guests.map(async (g) => ({
      ...g,
      valid: isGuestAccessValid(g, now),
      entities: await getGuestEntities(g.slug),
    })),
  );
  return json(result);
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return json({ error: "name required", code: "invalid_body" }, 400);
  }
  const relation = typeof body?.relation === "string" && body.relation.trim()
    ? body.relation.trim()
    : "Visita";
  const preset: ExpiryPreset = PRESETS.includes(body?.expiryPreset) ? body.expiryPreset : "permanent";

  let expiry;
  try {
    expiry = computeGuestExpiry(preset, { expiresAt: body?.expiresAt });
  } catch (e) {
    return json({ error: (e as Error).message, code: "invalid_body" }, 400);
  }

  const schedule = body?.schedule ?? null;
  if (schedule !== null && (typeof schedule !== "object" || typeof schedule.mode !== "string")) {
    return json({ error: "Invalid schedule", code: "invalid_body" }, 400);
  }

  const entityIds: number[] = Array.isArray(body?.entityIds) ? body.entityIds : [];
  for (const id of entityIds) {
    if (!Number.isInteger(id)) {
      return json({ error: "entityIds must be integer ids", code: "invalid_body" }, 400);
    }
    const entity = await getEntity(id);
    if (!entity) {
      return json({ error: `Entity ${id} not found`, code: "not_found" }, 400);
    }
  }

  const guest = await createGuest({
    name,
    relation,
    expiresAt: expiry.expiresAt,
    expiresLabel: expiry.expiresLabel,
    expiryPreset: preset,
    schedule,
  });
  for (const id of entityIds) {
    await grantGuestEntity(guest.slug, id);
  }

  return json({ ...guest, valid: isGuestAccessValid(guest), entities: await getGuestEntities(guest.slug) }, 201);
};
