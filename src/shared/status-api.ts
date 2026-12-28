import { getAllEntities, getRecentLogs, isGuestAccessValid, listGuests } from "@/db";
import { APP_VERSION } from "@/env";
import { fetchHaVersion, resolveHaConfig } from "@/shared/giltza";
import { checkHaConnection } from "@/shared/ha-client";
import { getEffectiveConfig } from "@/shared/setup";

/**
 * Shared status payload behind `/api/giltza/status` (admin console) and
 * `/api/v1/status` (Home Assistant integration health/coordinator polls).
 */

function utcToday(): string {
  return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
}

export async function buildStatus() {
  const now = new Date();
  const guests = await listGuests();
  const activeGuests = guests.filter((g) => isGuestAccessValid(g, now)).length;
  const devices = await getAllEntities();

  const today = utcToday();
  const logs = await getRecentLogs(1000);
  const todayAccesses = logs.filter((l) => l.createdAt?.startsWith(today)).length;

  const { url, token } = await resolveHaConfig();
  let haVersion: string | null = null;
  let haConnected: boolean;
  if (url) {
    haVersion = await fetchHaVersion(url, token);
    haConnected = haVersion !== null;
  } else {
    haConnected = await checkHaConnection(url, token);
  }

  return {
    haConnected,
    haVersion,
    appVersion: APP_VERSION,
    externalUrl: (await getEffectiveConfig()).externalUrl || null,
    counts: {
      guests: guests.length,
      activeGuests,
      devices: devices.length,
      todayAccesses,
    },
  };
}
