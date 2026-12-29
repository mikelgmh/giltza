import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  updateGuest,
  setGuestEntities,
  setGuestEntityLimits,
  getGuestEntities,
  getEntity,
  deleteGuest,
  isGuestAccessValid,
  getGuestPasswordHash,
  hashGuestPassword,
  normalizeEntityGrants,
  validateEntityLimits,
  validateEntityResets,
  validateGuestSchedule,
} from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { computeGuestExpiry, json, type ExpiryPreset } from "@/shared/giltza";
import { patchGuestActive } from "@/shared/guest-api";
import { isStrongGuestPassword } from "@/shared/guest-password";
import { isValidGeo } from "@/shared/geo";
import { getEffectiveConfig } from "@/shared/setup";
import { isWebAuthnExternalUrlUsable } from "@/shared/webauthn";
import { validateApprovalNotifyServices } from "@/shared/ha-client";
import { syncApprovalAutomationOnSave, type ApprovalAutomationSyncResult } from "@/shared/ha-automation";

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

  const result = await patchGuestActive(slug, body);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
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
  const hasEntityLimits = body?.entityLimits !== undefined;
  const hasEntityResets = body?.entityResets !== undefined;
  const hasActive = body?.active !== undefined;
  const hasMulti = body?.allowMultiDevice !== undefined;
  const hasPasskey = body?.requirePasskey !== undefined;
  const hasPasskeyToOpen = body?.requirePasskeyToOpen !== undefined;
  const hasApproval = body?.requireApproval !== undefined;
  const hasApprovalNotify = body?.approvalNotifyService !== undefined || body?.approvalNotifyServices !== undefined;
  const hasPassword = body?.password !== undefined;
  const hasGeo = body?.geoLat !== undefined || body?.geoLng !== undefined || body?.geoRadiusM !== undefined;
  if (!hasName && !hasRelation && !hasPreset && !hasSchedule && !hasEntityIds && !hasEntityLimits && !hasEntityResets && !hasActive && !hasMulti && !hasPasskey && !hasPasskeyToOpen && !hasPassword && !hasGeo && !hasApproval && !hasApprovalNotify) {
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
      const checked = validateGuestSchedule(body.schedule);
      if (!checked.ok) {
        return json({ error: checked.error, code: "invalid_schedule" }, 400);
      }
    }
    (patch as any).schedule = effectivePreset === "custom" ? (body.schedule ?? null) : null;
  } else if (hasPreset && preset !== "custom") {
    // Preset changed away from custom without an explicit schedule → clear it.
    (patch as any).schedule = null;
  }

  let entityLimits: Record<number, number | null> = {};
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
  if (hasEntityLimits) {
    const parsed = validateEntityLimits(body.entityLimits);
    if (!parsed.ok) {
      return json({ error: "entityLimits must map entity ids to integer >= 1 or null", code: "invalid_body" }, 400);
    }
    entityLimits = parsed.limits;
    for (const [idRaw, maxUses] of Object.entries(entityLimits)) {
      const id = Number(idRaw);
      if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
        return json({ error: "entityLimits values must be integer >= 1 or null", code: "invalid_body" }, 400);
      }
      if (hasEntityIds) {
        if (!(body.entityIds as number[]).includes(id)) {
          return json({ error: `entityLimits id ${id} is not granted`, code: "invalid_body" }, 400);
        }
      } else {
        const grants = await getGuestEntities(slug);
        if (!grants.some((g) => g.id === id)) {
          return json({ error: `entityLimits id ${id} is not granted`, code: "invalid_body" }, 400);
        }
      }
      const entity = await getEntity(id);
      if (!entity) {
        return json({ error: `Entity ${id} not found`, code: "not_found" }, 400);
      }
    }
  }

  let entityResets: Record<number, "daily" | "weekly" | null> = {};
  if (hasEntityResets) {
    const parsed = validateEntityResets(body.entityResets);
    if (!parsed.ok) {
      return json({ error: "entityResets must map entity ids to daily, weekly or null", code: "invalid_body" }, 400);
    }
    entityResets = parsed.resets;
    for (const idRaw of Object.keys(entityResets)) {
      const id = Number(idRaw);
      if (hasEntityIds) {
        if (!(body.entityIds as number[]).includes(id)) {
          return json({ error: `entityResets id ${id} is not granted`, code: "invalid_body" }, 400);
        }
      } else {
        const grants = await getGuestEntities(slug);
        if (!grants.some((g) => g.id === id)) {
          return json({ error: `entityResets id ${id} is not granted`, code: "invalid_body" }, 400);
        }
      }
    }
  }

  if (hasActive) {
    if (typeof body.active !== "boolean") {
      return json({ error: "active (boolean) required", code: "invalid_body" }, 400);
    }
    (patch as any).active = body.active;
  }

  // Passkey mode replaces device binding AND the multi-device password:
  // whenever the resulting access requires a passkey, multi-password is
  // forced off (hash cleared) regardless of what the body asks for.
  const effectivePasskey =
    typeof body?.requirePasskey === "boolean" ? body.requirePasskey : Boolean(existing.requirePasskey);
  // Per-open verification: explicit field wins; turning the master switch on
  // from off defaults it to ON; otherwise keep the stored effective value.
  const effectivePasskeyToOpen = !effectivePasskey
    ? false
    : hasPasskeyToOpen
      ? body.requirePasskeyToOpen === true
      : hasPasskey && body.requirePasskey === true && !existing.requirePasskey
        ? true
        : Boolean(existing.requirePasskeyToOpen);

  // Multi-device + password: activar exige password fuerte salvo que ya tenga hash.
  // Desactivar limpia el hash y mantiene los devices vinculados.
  if (hasMulti) {
    if (typeof body.allowMultiDevice !== "boolean") {
      return json({ error: "allowMultiDevice must be boolean", code: "invalid_body" }, 400);
    }
    if (effectivePasskey) {
      (patch as any).allowMultiDevice = false;
      (patch as any).passwordHash = null;
    } else {
      (patch as any).allowMultiDevice = body.allowMultiDevice;
      if (body.allowMultiDevice === false) {
        (patch as any).passwordHash = null;
      }
    }
  }
  if (hasPasskey) {
    if (typeof body.requirePasskey !== "boolean") {
      return json({ error: "requirePasskey must be boolean", code: "invalid_body" }, 400);
    }
    if (body.requirePasskey) {
      let externalUrl = "";
      try {
        externalUrl = (await getEffectiveConfig()).externalUrl;
      } catch {
        externalUrl = "";
      }
      if (!isWebAuthnExternalUrlUsable(externalUrl)) {
        return json(
          { error: "Passkeys require an https public URL with a domain (not an IP or plain http)", code: "passkey_not_configured" },
          400,
        );
      }
    }
    (patch as any).requirePasskey = body.requirePasskey;
    if (body.requirePasskey) {
      (patch as any).allowMultiDevice = false;
      (patch as any).passwordHash = null;
    }
  }
  if (hasPasskeyToOpen && typeof body.requirePasskeyToOpen !== "boolean") {
    return json({ error: "requirePasskeyToOpen must be boolean", code: "invalid_body" }, 400);
  }
  if (hasPasskey || hasPasskeyToOpen) {
    (patch as any).requirePasskeyToOpen = effectivePasskeyToOpen;
  }
  // Approval mode: turning it off clears the stored notify choices; every
  // chosen target must look like domain/service (max 10, deduped). The
  // plural list wins when present; the legacy singular string (or a list
  // under the old name) keeps working. When only the targets are sent, the
  // stored flag decides (targets cleared when flag is off).
  const effectiveApproval =
    typeof body?.requireApproval === "boolean" ? body.requireApproval : Boolean(existing.requireApproval);
  if (hasApproval) {
    if (typeof body.requireApproval !== "boolean") {
      return json({ error: "requireApproval must be boolean", code: "invalid_body" }, 400);
    }
    (patch as any).requireApproval = body.requireApproval;
    if (!body.requireApproval) {
      (patch as any).approvalNotifyService = null;
      (patch as any).approvalNotifyServices = [];
    }
  }
  if (hasApprovalNotify) {
    const input = body.approvalNotifyServices !== undefined ? body.approvalNotifyServices : body.approvalNotifyService;
    if (input === null || (typeof input === "string" && input.trim() === "") || (Array.isArray(input) && input.length === 0)) {
      (patch as any).approvalNotifyService = null;
      (patch as any).approvalNotifyServices = [];
    } else {
      const checked = validateApprovalNotifyServices(input);
      if (!checked.ok) {
        return json({ error: checked.error, code: "invalid_body" }, 400);
      }
      (patch as any).approvalNotifyServices = effectiveApproval ? checked.list : [];
      (patch as any).approvalNotifyService = effectiveApproval ? (checked.list[0] ?? null) : null;
    }
  }
  if (hasPassword && !effectivePasskey) {
    const pw = typeof body.password === "string" ? body.password : "";
    if (pw === "") {
      // Vacío = conservar hash actual (edición sin cambio de contraseña).
      // Si se está activando multi sin hash previo, es error (se valida abajo).
    } else {
      if (!isStrongGuestPassword(pw)) {
        return json({ error: "password must be 8+ chars with upper, lower, number and symbol", code: "weak_password" }, 400);
      }
      try {
        (patch as any).passwordHash = hashGuestPassword(pw);
      } catch {
        return json({ error: "weak password", code: "weak_password" }, 400);
      }
    }
  }
  // Si el resultado final es multi=true, debe quedar un hash (existente o nuevo).
  {
    const effectiveMulti =
      (patch as any).allowMultiDevice !== undefined
        ? Boolean((patch as any).allowMultiDevice)
        : Boolean(existing.allowMultiDevice);
    if (effectiveMulti && !effectivePasskey) {
      const newHash = (patch as any).passwordHash as string | null | undefined;
      if (newHash === null) {
        return json({ error: "password required when multi-device is enabled", code: "weak_password" }, 400);
      }
      if (newHash === undefined) {
        const currentHash = await getGuestPasswordHash(slug);
        if (!currentHash) {
          return json({ error: "password required when multi-device is enabled", code: "weak_password" }, 400);
        }
      }
    }
  }

  // Geofencing: null en las 3 = desactivar; si alguna es número, las 3 deben ser válidas
  // (mezclando con los valores existentes cuando el body trae solo parte).
  if (hasGeo) {
    const effLat = body.geoLat !== undefined ? body.geoLat : (existing as any).geoLat;
    const effLng = body.geoLng !== undefined ? body.geoLng : (existing as any).geoLng;
    const effR = body.geoRadiusM !== undefined ? body.geoRadiusM : (existing as any).geoRadiusM;
    const allNull = effLat === null && effLng === null && effR === null;
    const anyNull = effLat === null || effLng === null || effR === null;
    if (anyNull && !allNull) {
      return json({ error: "geo requires lat, lng and radius", code: "invalid_body" }, 400);
    }
    if (allNull) {
      (patch as any).geoLat = null;
      (patch as any).geoLng = null;
      (patch as any).geoRadiusM = null;
    } else {
      const lat = Number(effLat);
      const lng = Number(effLng);
      const r = Number(effR);
      if (!isValidGeo(lat, lng, r)) {
        return json({ error: "invalid geo (lat -90..90, lng -180..180, radius 10..5000)", code: "invalid_body" }, 400);
      }
      (patch as any).geoLat = lat;
      (patch as any).geoLng = lng;
      (patch as any).geoRadiusM = r;
    }
  }

  await updateGuest(slug, patch as any);
  if (hasEntityIds) {
    // Full grant replacement: preserves `uses` for kept entities, resets to 0
    // for newly added ones; removed entities lose their counter.
    await setGuestEntities(slug, normalizeEntityGrants(body.entityIds as number[], entityLimits, entityResets));
  } else if (hasEntityLimits || hasEntityResets) {
    await setGuestEntityLimits(slug, entityLimits, entityResets);
  }

  const updated = await getGuestBySlug(slug);
  // Approval ON: automatically sync the managed HA automation after the
  // save succeeds (idempotent no-op when unchanged). Best-effort: a sync
  // failure never fails the edit; it rides along as `approvalAutomation`.
  let approvalAutomation: ApprovalAutomationSyncResult | undefined;
  if (updated?.requireApproval) {
    try {
      let externalUrl = "";
      try {
        externalUrl = (await getEffectiveConfig()).externalUrl;
      } catch {}
      const base = externalUrl && externalUrl.trim() !== "" ? externalUrl.trim().replace(/\/+$/, "") : new URL(request.url).origin;
      approvalAutomation = await syncApprovalAutomationOnSave({ giltzaBaseUrl: base });
    } catch {
      approvalAutomation = {
        status: "failed",
        automationId: "giltza_open_approvals",
        code: "ha_automation_unsupported",
        error: "Home Assistant automation could not be synced",
        warning: true,
      };
    }
  }
  return json({
    ...updated,
    valid: isGuestAccessValid(updated!),
    entities: await getGuestEntities(slug),
    ...(approvalAutomation ? { approvalAutomation } : {}),
  });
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
