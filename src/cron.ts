import { expireExpiredGuests } from "@/shared/giltza";
import { notifyExpiringSoon } from "@/shared/admin-notify";
import {
  CRON_INTERVAL_MS,
  recordCronHeartbeatSuccess,
} from "@/shared/cron-status";
import { APP_VERSION } from "@/env";

export type CronTickOutcome = "ran" | "skipped" | "failed";

export interface CronRunnerDeps {
  /** One expiry pass. Throwing marks the tick failed (no heartbeat). */
  tick: (now: Date) => Promise<void>;
  intervalMs?: number;
  now?: () => Date;
  /** Called with the completion time after every successful tick. */
  onSuccess?: (completedAt: Date) => Promise<void> | void;
  onError?: (e: unknown) => void;
  /** Called when a tick is skipped because the previous one still runs. */
  onSkipped?: () => void;
}

export interface CronRunner {
  /**
   * Run one tick now. While a previous tick is still in flight this
   * resolves "skipped" immediately (T17 overlap guard: the 60 s interval
   * must never stack overlapping expiry passes).
   */
  runOnce: () => Promise<CronTickOutcome>;
  start: () => void;
  stop: () => void;
  isRunning: () => boolean;
  /** Completion time of the last successful tick in THIS process. */
  lastSuccessAt: () => Date | null;
}

/** Overlap-guarded periodic runner (extracted so tests can drive it). */
export function createCronRunner(deps: CronRunnerDeps): CronRunner {
  const intervalMs = deps.intervalMs ?? CRON_INTERVAL_MS;
  const now = deps.now ?? (() => new Date());
  let running = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastSuccess: Date | null = null;

  const runOnce = async (): Promise<CronTickOutcome> => {
    if (running) {
      deps.onSkipped?.();
      return "skipped";
    }
    running = true;
    try {
      await deps.tick(now());
    } catch (e) {
      deps.onError?.(e);
      return "failed";
    } finally {
      running = false;
    }
    // Success: stamp the in-process heartbeat and persist it for the web
    // process's readiness probe. A heartbeat-write failure must not
    // retroactively fail a tick that already succeeded.
    lastSuccess = now();
    try {
      await deps.onSuccess?.(lastSuccess);
    } catch (e) {
      deps.onError?.(e);
    }
    return "ran";
  };

  return {
    runOnce,
    start: () => {
      if (timer) return;
      timer = setInterval(() => {
        void runOnce();
      }, intervalMs);
      void runOnce();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
    isRunning: () => running,
    lastSuccessAt: () => lastSuccess,
  };
}

/**
 * Default expiry pass: deactivate expired guests (throws on failure so the
 * heartbeat is NOT refreshed — a dead DB must read as a dead cron), then
 * best-effort expiry-soon admin warnings (B08; failure only warns).
 */
async function expiryTick(now: Date): Promise<void> {
  let expiryError: unknown = null;
  try {
    // Guest links expired by expires_at: deactivate, never delete.
    // (Recurring schedules are evaluated per request, not by the cron.)
    const deactivated = await expireExpiredGuests(now);
    if (deactivated.length > 0) {
      console.log(`⏰ Cron: ${deactivated.length} expired guest(s) deactivated`);
    }
  } catch (e) {
    expiryError = e;
    console.warn(`⚠️  Guest expiry check failed: ${(e as Error).message || e}`);
  }
  try {
    // B08: expiry-soon admin warnings (persisted marker => once per guest
    // per expiry, never every minute). Best effort by contract.
    const warned = await notifyExpiringSoon(now);
    if (warned > 0) {
      console.log(`⏰ Cron: ${warned} expiring-soon notification(s) sent`);
    }
  } catch (e) {
    console.warn(`⚠️  Expiry-soon notification check failed: ${(e as Error).message || e}`);
  }
  if (expiryError) throw expiryError;
}

export function startExpiryCron(intervalMs = CRON_INTERVAL_MS): CronRunner {
  const runner = createCronRunner({
    tick: expiryTick,
    intervalMs,
    onSuccess: (completedAt) => recordCronHeartbeatSuccess(completedAt),
    onSkipped: () =>
      console.warn("⚠️  Cron: previous expiry tick still running; skipping this one"),
  });
  runner.start();
  console.log(`⏰ Expiration cron started (every ${Math.round(intervalMs / 1000)}s)`);
  return runner;
}

// Standalone process (`bun run src/cron.ts` from run.sh next to the web
// server): guest-link expiry only, no bot involved.
if (import.meta.main) {
  // M6: loud fail-fast when the dev admin bypass is armed in production.
  // (The bypass itself is additionally hard-disabled in code when
  // NODE_ENV=production — see `devBypass` in `@/shared/admin-auth`.)
  if (process.env.ALLOW_DEV_ADMIN === "1" && process.env.NODE_ENV === "production") {
    console.error(
      "FATAL: ALLOW_DEV_ADMIN=1 is set while NODE_ENV=production. Unset it — " +
        "the dev admin bypass is disabled in production and the console would be unreachable.",
    );
    process.exit(1);
  }
  console.log(`🔑 Giltza cron — v${APP_VERSION}`);
  const runner = startExpiryCron();
  // run.sh forwards TERM/INT here for graceful shutdown; stop ticking and
  // exit cleanly instead of being SIGKILLed mid-tick by the supervisor.
  const shutdown = () => {
    runner.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
