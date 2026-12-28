/**
 * T17: expiry-cron heartbeat shared between the two processes.
 *
 * The cron (`src/cron.ts`) and the web server are separate processes (see
 * run.sh), so the heartbeat cannot live in web-process memory: after every
 * successful tick the cron persists `cron_last_run_at` (ISO timestamp) in
 * the `config` table, and the authenticated status surface reads it back
 * through the normal in-process DB helpers (`@/db/config`). A missing or
 * stale heartbeat means the cron is dead or wedged — exactly what the
 * readiness probe needs to report.
 */

/** Cron tick cadence (keep in sync with `startExpiryCron`'s default). */
export const CRON_INTERVAL_MS = 60_000;

/**
 * Heartbeat staleness budget: three missed ticks. Past this, the readiness
 * probe reports the cron as not ok (the supervisor in run.sh normally
 * restarts/exits long before this, so this is the belt-and-braces signal
 * for standalone `bun run src/cron.ts` deployments).
 */
export const CRON_HEARTBEAT_STALE_MS = 3 * CRON_INTERVAL_MS;

/** `config` key holding the last successful cron tick (ISO string). */
export const CRON_HEARTBEAT_KEY = "cron_last_run_at";

export interface CronHeartbeatAssessment {
  /** Last successful tick as ISO string, or null when never recorded. */
  lastRunAt: string | null;
  /** Milliseconds since `lastRunAt` (clamped at 0 for clock skew), or null. */
  ageMs: number | null;
  /** Staleness budget applied to `ageMs`. */
  staleAfterMs: number;
  /** True when a heartbeat exists and is fresher than the budget. */
  ok: boolean;
}

/** Pure assessment of a stored heartbeat against `nowMs` (test seam). */
export function assessCronHeartbeat(
  lastRunAtIso: string | null | undefined,
  nowMs: number = Date.now(),
  staleAfterMs: number = CRON_HEARTBEAT_STALE_MS,
): CronHeartbeatAssessment {
  const raw = typeof lastRunAtIso === "string" ? lastRunAtIso.trim() : "";
  const ts = raw ? Date.parse(raw) : Number.NaN;
  if (!raw || Number.isNaN(ts)) {
    return { lastRunAt: null, ageMs: null, staleAfterMs, ok: false };
  }
  const ageMs = Math.max(0, nowMs - ts);
  return { lastRunAt: raw, ageMs, staleAfterMs, ok: ageMs <= staleAfterMs };
}

/**
 * Persist a successful tick. Best effort by contract: a failed write is
 * logged and reported as `false`, never thrown (the tick itself already
 * succeeded; readiness will simply see the older heartbeat).
 */
export async function recordCronHeartbeatSuccess(at: Date = new Date()): Promise<boolean> {
  try {
    const { setConfig } = await import("@/db/config");
    await setConfig(CRON_HEARTBEAT_KEY, at.toISOString());
    return true;
  } catch (e) {
    console.warn(
      `⚠️  Cron heartbeat write failed: ${(e as Error).message || e}`,
    );
    return false;
  }
}

/**
 * Read + assess the stored heartbeat. Never throws: any DB failure reads
 * as "no heartbeat" (ok=false) so the status surface can still answer.
 */
export async function readCronHeartbeat(nowMs: number = Date.now()): Promise<CronHeartbeatAssessment> {
  try {
    const { getConfig } = await import("@/db/config");
    return assessCronHeartbeat(await getConfig(CRON_HEARTBEAT_KEY), nowMs);
  } catch {
    return assessCronHeartbeat(null, nowMs);
  }
}
