import { getAllEntities, getRecentLogs, isGuestAccessValid, listGuests, pingDb } from "@/db";
import { APP_VERSION } from "@/env";
import { fetchHaVersion, resolveHaConfig } from "@/shared/giltza";
import { checkHaConnection } from "@/shared/ha-client";
import { getEffectiveConfig } from "@/shared/setup";
import {
  assessCronHeartbeat,
  readCronHeartbeat,
  type CronHeartbeatAssessment,
} from "@/shared/cron-status";

/**
 * Shared status payload behind `/api/giltza/status` (admin console) and
 * `/api/v1/status` (Home Assistant integration health/coordinator polls).
 * Both wrappers are authenticated, so the readiness detail below never
 * reaches anonymous callers (the public `/api/giltza/health` stays a cheap
 * liveness-only payload with an unchanged contract).
 */

function utcToday(): string {
  return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
}

export interface Readiness {
  /**
   * True only when every check passes: the database answers the probe,
   * the expiry cron heartbeat is fresh, and Home Assistant is reachable.
   * A fresh install without HA configured therefore reports not-ready —
   * doors cannot open until HA is connected.
   */
  ready: boolean;
  /** Database answered `SELECT 1` within the short ping budget. */
  db: boolean;
  /** Home Assistant reachable (same probe as `haConnected`). */
  ha: boolean;
  /** Expiry-cron heartbeat freshness (persisted by the cron process). */
  cron: CronHeartbeatAssessment;
}

/** Pure readiness combination (test seam for status-api). */
export function assessReadiness(
  dbOk: boolean,
  haOk: boolean,
  cron: CronHeartbeatAssessment,
): Readiness {
  return { ready: dbOk && haOk && cron.ok, db: dbOk, ha: haOk, cron };
}

export interface BuildStatusDeps {
  /** Test seam: replace the DB probe (contract: never throws). */
  pingDb?: () => Promise<boolean>;
  /** Test seam: replace the cron-heartbeat read. */
  readCronHeartbeat?: () => Promise<CronHeartbeatAssessment>;
}

const EMPTY_COUNTS = { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 };

export async function buildStatus(deps: BuildStatusDeps = {}) {
  const ping = deps.pingDb ?? pingDb;
  const readHeartbeat = deps.readCronHeartbeat ?? (() => readCronHeartbeat());

  // T17 readiness starts with the database: when it is down the payload
  // still answers (ready:false, zeroed counters) instead of 500ing, so
  // operators and HA polls can tell "DB down" apart from "server down".
  let dbOk = false;
  try {
    dbOk = await ping();
  } catch {
    dbOk = false;
  }

  let counts = { ...EMPTY_COUNTS };
  if (dbOk) {
    try {
      const now = new Date();
      const guests = await listGuests();
      const activeGuests = guests.filter((g) => isGuestAccessValid(g, now)).length;
      const devices = await getAllEntities();
      const today = utcToday();
      const logs = await getRecentLogs(1000);
      const todayAccesses = logs.filter((l) => l.createdAt?.startsWith(today)).length;
      counts = { guests: guests.length, activeGuests, devices: devices.length, todayAccesses };
    } catch {
      // DB died between the ping and the reads: report not-ready below.
      dbOk = false;
      counts = { ...EMPTY_COUNTS };
    }
  }

  let cron: CronHeartbeatAssessment;
  try {
    cron = await readHeartbeat();
  } catch {
    cron = assessCronHeartbeat(null);
  }

  const { url, token } = await resolveHaConfig();
  let haVersion: string | null = null;
  let haConnected: boolean;
  if (url) {
    haVersion = await fetchHaVersion(url, token);
    haConnected = haVersion !== null;
  } else {
    haConnected = await checkHaConnection(url, token);
  }

  let externalUrl: string | null = null;
  try {
    externalUrl = (await getEffectiveConfig()).externalUrl || null;
  } catch {
    externalUrl = null; // DB down: readiness still answers without it.
  }

  const readiness = assessReadiness(dbOk, haConnected, cron);
  return {
    haConnected,
    haVersion,
    appVersion: APP_VERSION,
    externalUrl,
    counts,
    ready: readiness.ready,
    readiness,
  };
}
