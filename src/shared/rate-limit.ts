/**
 * Fixed-window in-memory rate limiter.
 *
 * IMPORTANT (documented behavior, same as every limiter in this project):
 * counters live only in this process's memory — they reset on restart and
 * are NOT shared across instances/replicas. That is acceptable for the
 * single-process standalone/add-on deployment this app targets; it is a
 * brute-force brake, not a distributed quota.
 */
export interface RateBucketSnapshot {
  key: string;
  count: number;
  firstAttempt: number;
  /** Epoch ms when this bucket's window ends (firstAttempt + windowMs). */
  resetAt: number;
}

export interface RateLimiter {
  readonly maxAttempts: number;
  readonly windowMs: number;
  check(key: string): { allowed: boolean; retryAfter?: number };
  /** Forget a key entirely (e.g. after a successful login). */
  reset(key: string): void;
  /** Live buckets (including expired ones not yet swept) for the admin security panel. */
  snapshot(): RateBucketSnapshot[];
  /** Cumulative counters since process start (never reset by bucket resets). */
  stats(): { checks: number; blocked: number };
}

interface Entry {
  count: number;
  firstAttempt: number;
}

export function createRateLimiter(maxAttempts: number, windowMs: number): RateLimiter {
  const store = new Map<string, Entry>();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store) {
      if (now - entry.firstAttempt > windowMs) store.delete(key);
    }
  }, windowMs);
  if (typeof cleanup !== "number") cleanup.unref?.();

  let checks = 0;
  let blocked = 0;
  return {
    maxAttempts,
    windowMs,
    reset(key: string) {
      store.delete(key);
    },
    snapshot() {
      return [...store.entries()].map(([key, entry]) => ({
        key,
        count: entry.count,
        firstAttempt: entry.firstAttempt,
        resetAt: entry.firstAttempt + windowMs,
      }));
    },
    stats() {
      return { checks, blocked };
    },
    check(key: string) {
      checks++;
      const now = Date.now();
      const entry = store.get(key);
      if (!entry || now - entry.firstAttempt > windowMs) {
        store.set(key, { count: 1, firstAttempt: now });
        return { allowed: true };
      }
      entry.count++;
      if (entry.count > maxAttempts) {
        blocked++;
        const retryAfter = Math.ceil((entry.firstAttempt + windowMs - now) / 1000);
        return { allowed: false, retryAfter };
      }
      return { allowed: true };
    },
  };
}

/**
 * The single login brute-force brake (10 failed attempts / 10 min per
 * real client IP + identity), shared by `POST /auth/login` and
 * `POST /auth/change-password`: both guess the same local password, so
 * they must share ONE bucket per `ip:local:<username>` key — failed
 * current-password checks count toward the login limit and vice versa,
 * and a success on either endpoint resets the bucket. One module-level
 * instance keeps that true in-process (see the in-memory caveat above).
 */
/* ── Registry (admin security panel): every limiter created through
   createRateLimiter below registers here at module load; lazy modules
   (route files) register theirs when the server loads them. ── */
export interface RegisteredRateLimiter {
  name: string;
  limiter: RateLimiter;
}

const registeredRateLimiters = new Map<string, RateLimiter>();

export function registerRateLimiter(name: string, limiter: RateLimiter): RateLimiter {
  registeredRateLimiters.set(name, limiter);
  return limiter;
}

export function getRegisteredRateLimiter(name: string): RateLimiter | undefined {
  return registeredRateLimiters.get(name);
}

export function listRegisteredRateLimiters(): RegisteredRateLimiter[] {
  return [...registeredRateLimiters.entries()].map(([name, limiter]) => ({ name, limiter }));
}

export const loginRateLimiter: RateLimiter = registerRateLimiter("login-ip", createRateLimiter(10, 10 * 60_000));

/**
 * Cross-IP twin of the login bucket: same 10/10 min budget per identity
 * (account username / legacy-ha) REGARDLESS of source IP. The per-IP
 * bucket alone is multiplied away by a botnet rotating addresses — with a
 * single local-admin account this global cap is what actually bounds
 * online guessing (≤10 attempts/10 min total, reset on success). Shared
 * by login and change-password exactly like the per-IP one. Trade-off: an
 * attacker can lock the account for at most one window at a time.
 */
export const loginGlobalRateLimiter: RateLimiter = registerRateLimiter("login-global", createRateLimiter(10, 10 * 60_000));

/** Every remaining limiter lives here too, so the registry is complete no
 *  matter which route modules the server has loaded yet (the security
 *  panel must never show a partial list). */
export const guestAccessRateLimiter: RateLimiter = registerRateLimiter("guest-access", createRateLimiter(30, 60_000));
export const deviceBindRateLimiter: RateLimiter = registerRateLimiter("device-bind", createRateLimiter(20, 60_000));
export const guestPasswordRateLimiter: RateLimiter = registerRateLimiter("guest-password-ip", createRateLimiter(10, 10 * 60_000));
export const guestPasswordGlobalRateLimiter: RateLimiter = registerRateLimiter("guest-password-global", createRateLimiter(10, 10 * 60_000));
export const openRateLimiter: RateLimiter = registerRateLimiter("open", createRateLimiter(5, 60_000));
/** Approval-request polling (guest waits up to 5 min polling every ~3 s). */
export const openRequestPollRateLimiter: RateLimiter = registerRateLimiter("open-request-poll", createRateLimiter(120, 60_000));

/**
 * T16: Bearer-token auth brake for `/api/v1/*` and `/mcp` (both go through
 * `authenticateApiToken`). Two buckets, same fixed-window mechanics as the
 * login limiters above (and the same in-memory caveat):
 * - per-IP auth failures: 30 failed/invalid attempts per 10 min. The check
 *   runs before the token lookup (like login, it increments first); a fully
 *   successful authentication resets the bucket, so only failures accumulate.
 * - per-token requests: 300 authorized requests per minute per token id,
 *   counted only once the token has authenticated — a leaked token can be
 *   throttled without affecting other tokens or IPs.
 */
export const apiTokenAuthIpRateLimiter: RateLimiter = registerRateLimiter("api-token-auth-ip", createRateLimiter(30, 10 * 60_000));
export const apiTokenRequestRateLimiter: RateLimiter = registerRateLimiter("api-token-requests", createRateLimiter(300, 60_000));
