import { getAllEntities } from "@/db";
import { getDb, guestEntitiesTable } from "@/db/connection";
import { fetchHaStates, resolveHaConfig } from "@/shared/giltza";

/**
 * Shared device list (entities + live HA state + guest count per device)
 * behind `/api/giltza/devices` (admin console) and `/api/v1/devices`.
 */
export async function listDevicesWithState() {
  const entities = await getAllEntities();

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
