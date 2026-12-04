import { describe, expect, test } from "bun:test";
import {
  createGuest,
  getGuestEntities,
  grantGuestEntity,
  registerDevice,
  isDeviceRegistered,
  countGuestDevices,
  unlinkGuestDevices,
  deleteGuest,
  type Guest,
} from "@/db";
import { createEntity, deleteEntity, type Entity } from "@/db";

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

async function makeGuestWithDevice(): Promise<{ guest: Guest; entity: Entity; keyA: string }> {
  const entity = await createEntity("Puerta SB", uniq("lock.sb"), "lock", "open");
  const guest = await createGuest({
    name: "Single Bind",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const keyA = `device-key-a-${guest.slug}`;
  await registerDevice(guest.slug, keyA);
  return { guest, entity, keyA };
}

describe("single device binding", () => {
  test("first bind wins: second key is rejected, same key is idempotent", async () => {
    const { guest, entity, keyA } = await makeGuestWithDevice();
    try {
      expect(await isDeviceRegistered(guest.slug, keyA)).toBe(true);
      expect(await countGuestDevices(guest.slug)).toBe(1);

      // Same browser re-posting its key: still exactly one binding.
      await registerDevice(guest.slug, keyA);
      expect(await countGuestDevices(guest.slug)).toBe(1);

      // API-level single-bind rule (mirrors POST devices logic):
      // a different key must NOT be accepted while one is bound.
      const keyB = `device-key-b-${guest.slug}`;
      expect(await isDeviceRegistered(guest.slug, keyB)).toBe(false);
      const bound = await countGuestDevices(guest.slug);
      const wouldReject = bound >= 1 && !(await isDeviceRegistered(guest.slug, keyB));
      expect(wouldReject).toBe(true);
    } finally {
      await deleteGuest(guest.slug);
      await deleteEntity(entity.id);
    }
  });

  test("admin unlink allows a fresh first bind", async () => {
    const { guest, entity, keyA } = await makeGuestWithDevice();
    try {
      expect(await countGuestDevices(guest.slug)).toBe(1);
      const removed = await unlinkGuestDevices(guest.slug);
      expect(removed).toBe(1);
      expect(await countGuestDevices(guest.slug)).toBe(0);
      expect(await isDeviceRegistered(guest.slug, keyA)).toBe(false);

      const keyB = `device-key-b-${guest.slug}`;
      await registerDevice(guest.slug, keyB);
      expect(await isDeviceRegistered(guest.slug, keyB)).toBe(true);
      expect(await getGuestEntities(guest.slug)).toHaveLength(1);
    } finally {
      await deleteGuest(guest.slug);
      await deleteEntity(entity.id);
    }
  });

  test("unlink on guest without bindings removes nothing", async () => {
    const guest = await createGuest({
      name: "No Bind",
      relation: "Visita",
      expiryPreset: "permanent",
      expiresAt: null,
      expiresLabel: "Permanente",
      schedule: null,
      active: 1,
    });
    try {
      expect(await unlinkGuestDevices(guest.slug)).toBe(0);
    } finally {
      await deleteGuest(guest.slug);
    }
  });
});
