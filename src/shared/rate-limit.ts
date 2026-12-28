/**
 * Fixed-window in-memory rate limiter.
 *
 * IMPORTANT (documented behavior, same as every limiter in this project):
 * counters live only in this process's memory — they reset on restart and
 * are NOT shared across instances/replicas. That is acceptable for the
 * single-process standalone/add-on deployment this app targets; it is a
 * brute-force brake, not a distributed quota.
 */
export interface RateLimiter {
  check(key: string): { allowed: boolean; retryAfter?: number };
  /** Forget a key entirely (e.g. after a successful login). */
  reset(key: string): void;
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

  return {
    reset(key: string) {
      store.delete(key);
    },
    check(key: string) {
      const now = Date.now();
      const entry = store.get(key);
      if (!entry || now - entry.firstAttempt > windowMs) {
        store.set(key, { count: 1, firstAttempt: now });
        return { allowed: true };
      }
      entry.count++;
      if (entry.count > maxAttempts) {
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
export const loginRateLimiter: RateLimiter = createRateLimiter(10, 10 * 60_000);

/**
 * Cross-IP twin of the login bucket: same 10/10 min budget per identity
 * (account username / legacy-ha) REGARDLESS of source IP. The per-IP
 * bucket alone is multiplied away by a botnet rotating addresses — with a
 * single local-admin account this global cap is what actually bounds
 * online guessing (≤10 attempts/10 min total, reset on success). Shared
 * by login and change-password exactly like the per-IP one. Trade-off: an
 * attacker can lock the account for at most one window at a time.
 */
export const loginGlobalRateLimiter: RateLimiter = createRateLimiter(10, 10 * 60_000);
