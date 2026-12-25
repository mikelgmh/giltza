import type { APIRoute } from "astro";
import { listGuests, getAllEntities, getRecentLogs, isGuestAccessValid } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { resolveHaConfig, fetchHaVersion, json } from "@/shared/giltza";
import { checkHaConnection } from "@/shared/ha-client";
import { getEffectiveConfig } from "@/shared/setup";
import { APP_VERSION } from "@/env";

function utcToday(): string {
  return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }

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
    // B07: unified probe on the effective credentials (was the old env-bound
    // client). Empty URL → false without any call; response shape unchanged.
    haConnected = await checkHaConnection(url, token);
  }

  return json({
    haConnected,
    haVersion,
    appVersion: APP_VERSION,
    // Effective URL (DB `external_url` in practice): this is what the
    // console uses to build shareable guest links.
    externalUrl: (await getEffectiveConfig()).externalUrl || null,
    counts: {
      guests: guests.length,
      activeGuests,
      devices: devices.length,
      todayAccesses,
    },
  });
};
