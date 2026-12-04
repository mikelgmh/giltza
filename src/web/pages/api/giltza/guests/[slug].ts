import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  setGuestActive,
  updateGuest,
  setGuestEntities,
  getGuestEntities,
  getEntity,
  deleteGuest,
  isGuestAccessValid,
} from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { computeGuestExpiry, json, type ExpiryPreset } from "@/shared/giltza";

const PRESETS: ExpiryPreset[] = ["24h", "today22", "7d", "permanent", "custom"];

export const PATCH: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  if (typeof body?.active !== "boolean") {
    return json({ error: "active (boolean) required", code: "invalid_body" }, 400);
  }

  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  await setGuestActive(slug, body.active);
  return json(await getGuestBySlug(slug));
};

export const PUT: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const existing = await getGuestBySlug(slug);
  if (!existing) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const hasName = body?.name !== undefined;
  const hasRelation = body?.relation !== undefined;
  const hasPreset = body?.expiryPreset !== undefined;
  const hasSchedule = body?.schedule !== undefined;
  const hasEntityIds = body?.entityIds !== undefined;
  const hasActive = body?.active !== undefined;
  if (!hasName && !hasRelation && !hasPreset && !hasSchedule && !hasEntityIds && !hasActive) {
    return json({ error: "Nothing to update", code: "invalid_body" }, 400);
  }

  const patch: Record<string, unknown> = {};

  if (hasName) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return json({ error: "name must be a non-empty string", code: "invalid_body" }, 400);
    }
    (patch as any).name = name;
  }

  if (hasRelation) {
    if (typeof body.relation !== "string" || !body.relation.trim()) {
      return json({ error: "relation must be a non-empty string", code: "invalid_body" }, 400);
    }
    (patch as any).relation = body.relation.trim();
  }

  // Expiry preset recalculation (same rules as POST).
  let preset: ExpiryPreset | null = null;
  if (hasPreset) {
    if (!PRESETS.includes(body.expiryPreset)) {
      return json({ error: "Invalid expiryPreset", code: "invalid_body" }, 400);
    }
    preset = body.expiryPreset as ExpiryPreset;
    let expiry;
    try {
      expiry = computeGuestExpiry(preset, { expiresAt: body?.expiresAt });
    } catch (e) {
      return json({ error: (e as Error).message, code: "invalid_body" }, 400);
    }
    (patch as any).expiryPreset = preset;
    (patch as any).expiresAt = expiry.expiresAt;
    (patch as any).expiresLabel = expiry.expiresLabel;
  }

  // Schedule: only has effect with the 'custom' preset; otherwise store null.
  if (hasSchedule) {
    const effectivePreset = preset ?? existing.expiryPreset;
    if (body.schedule !== null) {
      if (typeof body.schedule !== "object" || typeof body.schedule.mode !== "string") {
        return json({ error: "Invalid schedule", code: "invalid_body" }, 400);
      }
    }
    (patch as any).schedule = effectivePreset === "custom" ? (body.schedule ?? null) : null;
  } else if (hasPreset && preset !== "custom") {
    // Preset changed away from custom without an explicit schedule → clear it.
    (patch as any).schedule = null;
  }

  if (hasEntityIds) {
    if (!Array.isArray(body.entityIds)) {
      return json({ error: "entityIds must be an array of integer ids", code: "invalid_body" }, 400);
    }
    for (const id of body.entityIds) {
      if (!Number.isInteger(id)) {
        return json({ error: "entityIds must be integer ids", code: "invalid_body" }, 400);
      }
      const entity = await getEntity(id);
      if (!entity) {
        return json({ error: `Entity ${id} not found`, code: "not_found" }, 400);
      }
    }
  }

  if (hasActive) {
    if (typeof body.active !== "boolean") {
      return json({ error: "active (boolean) required", code: "invalid_body" }, 400);
    }
    (patch as any).active = body.active;
  }

  await updateGuest(slug, patch as any);
  if (hasEntityIds) {
    await setGuestEntities(slug, body.entityIds as number[]);
  }

  const updated = await getGuestBySlug(slug);
  return json({ ...updated, valid: isGuestAccessValid(updated!), entities: await getGuestEntities(slug) });
};

export const DELETE: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  await deleteGuest(slug);
  return json({ success: true });
};
