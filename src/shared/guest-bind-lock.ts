/**
 * T3: per-slug async mutex serializing first-bind check + register.
 *
 * Both public bind surfaces (legacy deviceKey POST .../devices and passkey
 * POST .../webauthn/register) used to check `enrolled == 0` and then insert
 * without atomicity, so two concurrent first binds could both win (and a
 * same-key duplicate could race the UNIQUE(guest_slug, device_hash) index
 * into a 500). Wrapping each endpoint's check+register section in this
 * lock keyed by slug makes the second twin re-read the bound state inside
 * the lock and lose with the normal already-bound response.
 *
 * Scope note (same caveat as the B11 open lock in open.ts): this serializes
 * within ONE process, which is the single-process add-on deployment. Across
 * processes the DB uniqueness mapping at insert time remains the backstop
 * for SAME-key/same-credential twins (registerDevice swallows the
 * (guest_slug, device_hash) race and returns the winner's row; the passkey
 * endpoint maps a credentialId uniqueness loss to 409), so those losers get
 * already-bound instead of a 500. A cross-process twin presenting a
 * DIFFERENT key/credential can still both pass the enrolled==0 read (no DB
 * constraint can forbid it: extra devices/credentials are legitimate once
 * authorized) — the passkey endpoint additionally re-counts right before
 * inserting to narrow that window; closing it fully would need a
 * conditional insert per dialect.
 */

const bindLockTails = new Map<string, Promise<void>>();

export async function withGuestBindLock<T>(slug: string, fn: () => Promise<T>): Promise<T> {
  const prev = bindLockTails.get(slug) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => mine);
  bindLockTails.set(slug, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (bindLockTails.get(slug) === tail) bindLockTails.delete(slug);
  }
}

/** True when an insert lost a uniqueness race (SQLite UNIQUE / PG 23505),
 *  walking the drizzle `cause` chain the same way local-account does. */
export function isUniqueViolation(e: unknown): boolean {
  let cur: unknown = e;
  for (let depth = 0; cur && depth < 4; depth++) {
    const msg =
      cur instanceof Error
        ? `${cur.message} ${(cur as { code?: unknown }).code ?? ""}`
        : String(cur);
    if (/unique|constraint|duplicate|23505/i.test(msg)) return true;
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : null;
  }
  return false;
}
