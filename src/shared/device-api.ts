import {
  createEntity,
  deleteEntity,
  getAllEntities,
  getEntity,
  recordAdminAudit,
  updateEntityName,
  updateEntityPayload,
  validateEntityPayload,
  type AuditActor,
} from "@/db";
import { getDb, guestEntitiesTable } from "@/db/connection";
import { DOMAIN_SERVICE_MAP } from "@/shared/ha-client";
import { fetchHaStates, resolveHaConfig } from "@/shared/giltza";
import type { CoreResult } from "@/shared/guest-api";

/**
 * Shared device (door/entity) operations behind the admin console
 * (`/api/giltza/devices*`), the Bearer-token v1 surface (`/api/v1/devices*`)
 * and MCP. Logic was extracted from the console routes with behaviour and
 * error codes preserved exactly; mutations are audited (Phase 2B) with the
 * caller's actor. Door deletion stays console-only but is audited too.
 *
 * `entity_id`/`domain`/`service` of a door are immutable after creation on
 * every surface: rename only accepts `name` (+ optional `payload`); any
 * other field in the body is ignored, exactly as the console PUT did.
 */
async function enrichDevices(entities: Awaited<ReturnType<typeof getAllEntities>>) {
  const { url, token } = await resolveHaConfig();
  const states = await fetchHaStates(url, token);
  const stateMap = new Map((states ?? []).map((s) => [s.entity_id, s.state]));

  const db = await getDb();
  const grants = await db.select().from(guestEntitiesTable);
  const guestCount = new Map<number, number>();
  for (const g of grants as any[]) {
    guestCount.set(g.entityId, (guestCount.get(g.entityId) ?? 0) + 1);
  }

  return entities.map((e) => ({
    ...e,
    state: stateMap.get(e.entity_id) ?? "unknown",
    guestCount: guestCount.get(e.id) ?? 0,
  }));
}

export async function listDevicesWithState() {
  return enrichDevices(await getAllEntities());
}

/**
 * Phase 4A filtered+paged device list. `q` matches name or entity_id
 * (case-insensitive). Filters apply first (existing id order preserved),
 * then the page is enriched with live state/guest counts.
 */
export async function listDevicesPage(query: { limit: number; offset: number; q?: string }) {
  const all = await getAllEntities();
  const needle = query.q?.trim().toLowerCase();
  const matched = needle
    ? all.filter(
        (e) => e.name.toLowerCase().includes(needle) || e.entity_id.toLowerCase().includes(needle),
      )
    : all;
  const page = matched.slice(query.offset, query.offset + query.limit);
  return { rows: await enrichDevices(page), total: matched.length, limit: query.limit, offset: query.offset };
}

async function auditDevice(actor: AuditActor | undefined, action: string, entityRef: string, details: unknown): Promise<void> {
  try {
    await recordAdminAudit({
      actor: actor ?? { kind: "admin_session", id: "unknown", label: null, scope: null, ip: null },
      action,
      entityKind: "device",
      entityRef,
      details,
    });
  } catch (e) {
    console.error(`[audit] failed to record ${action} for ${entityRef}:`, e instanceof Error ? e.message : String(e));
  }
}

export async function createDeviceFromBody(body: any, actor?: AuditActor): Promise<CoreResult<any>> {
  const fail = (error: string, code: string, status = 400): CoreResult<any> => ({ ok: false, status, error, code });
  const { name, entity_id, domain, service } = body ?? {};

  if (!entity_id || !domain || !service) {
    return fail("entity_id, domain, service required", "invalid_body");
  }
  // B10: optional payload, validated AT SAVE (never at open). Invalid
  // payload rejects the whole create and persists nothing.
  const payloadCheck = validateEntityPayload((body as any)?.payload);
  if (!payloadCheck.ok) {
    return fail(`invalid payload: ${payloadCheck.error}`, "invalid_body");
  }
  let entity: Awaited<ReturnType<typeof createEntity>>;
  try {
    entity = await createEntity(name || entity_id, entity_id, domain, service, payloadCheck.value);
  } catch (e) {
    const msg = (e as Error).message || "";
    if (msg.includes("UNIQUE") || msg.includes("unique") || msg.includes("duplicate")) {
      return fail("entity_id already linked", "conflict", 409);
    }
    throw e;
  }
  // Payload content is operator service-call data: audit only its presence,
  // never the raw value (Phase 1 redaction also strips secret-looking keys).
  await auditDevice(actor, "device.create", entity.entity_id, {
    id: entity.id,
    name: entity.name,
    entity_id: entity.entity_id,
    domain: entity.domain,
    service: entity.service,
    hasPayload: payloadCheck.value !== null,
  });
  return { ok: true, status: 201, body: entity };
}

export async function renameDeviceFromBody(id: number, body: any, actor?: AuditActor): Promise<CoreResult<any>> {
  const fail = (error: string, code: string, status = 400): CoreResult<any> => ({ ok: false, status, error, code });
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return fail("name must be a non-empty string", "invalid_body");
  }

  const existing = await getEntity(id);
  if (!existing) {
    return fail("Device not found", "not_found", 404);
  }

  // B10: optional payload in the same update; validated at save, null
  // clears it, absent leaves it untouched. Invalid rejects the whole PUT.
  const hasPayload = body !== null && typeof body === "object" && "payload" in body;
  let payloadValue: string | null = null;
  if (hasPayload) {
    const check = validateEntityPayload(body.payload);
    if (!check.ok) {
      return fail(`invalid payload: ${check.error}`, "invalid_body");
    }
    payloadValue = check.value;
  }

  await updateEntityName(id, name);
  if (hasPayload) {
    await updateEntityPayload(id, payloadValue);
  }
  const updated = await getEntity(id);
  await auditDevice(actor, "device.rename", existing.entity_id, {
    id: existing.id,
    name: { before: existing.name, after: name },
    ...(hasPayload ? { payloadChanged: payloadValue !== existing.payload } : {}),
  });
  return { ok: true, status: 200, body: updated };
}

/**
 * Console-only door deletion (Phase 2B): audited when a row actually goes.
 * The historical console contract (200 `{success:true}` even for unknown
 * ids) is preserved.
 */
export async function deleteDeviceCore(id: number, actor?: AuditActor): Promise<CoreResult<any>> {
  const existing = await getEntity(id);
  if (existing) {
    await deleteEntity(id);
    await auditDevice(actor, "device.delete", existing.entity_id, {
      id: existing.id,
      name: existing.name,
      entity_id: existing.entity_id,
      domain: existing.domain,
      service: existing.service,
    });
  }
  return { ok: true, status: 200, body: { success: true } };
}

/**
 * HA discovery candidates not yet linked (B09): every candidate carries
 * `domain` + `service` from DOMAIN_SERVICE_MAP; `total`/`domainCounts` are
 * additive over the RETURNED candidates. Area grouping is deliberately not
 * here (GET /api/states carries no area) — same limitation as the console.
 */
export async function discoverDevices() {
  const { url, token } = await resolveHaConfig();
  const states = await fetchHaStates(url, token);
  if (!states) {
    return { candidates: [], haReachable: false, total: 0, domainCounts: {} };
  }

  const existing = await getAllEntities();
  const existingIds = new Set(existing.map((e) => e.entity_id));

  const candidates = states
    .filter((s) => {
      const domain = s.entity_id.split(".")[0];
      return !!domain && !!DOMAIN_SERVICE_MAP[domain] && !existingIds.has(s.entity_id);
    })
    .map((s) => {
      const domain = s.entity_id.split(".")[0]!;
      return {
        entity_id: s.entity_id,
        friendly_name: s.friendly_name ?? s.entity_id,
        domain,
        service: DOMAIN_SERVICE_MAP[domain]!,
        state: s.state,
      };
    })
    .sort((a, b) => {
      if (a.domain === "lock" && b.domain !== "lock") return -1;
      if (a.domain !== "lock" && b.domain === "lock") return 1;
      return a.entity_id.localeCompare(b.entity_id);
    });

  const domainCounts: Record<string, number> = {};
  for (const c of candidates) {
    domainCounts[c.domain] = (domainCounts[c.domain] ?? 0) + 1;
  }

  return { candidates, haReachable: true, total: candidates.length, domainCounts };
}
