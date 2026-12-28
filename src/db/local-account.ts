import { eq } from "drizzle-orm";
import { getDb, localAccountsTable } from "./connection";
import { hashGuestPassword, verifyGuestPassword } from "./guests";
import {
  normalizeLocalUsername,
  validateLocalAccountFields,
} from "@/shared/local-account";

/**
 * Standalone local administrator account store.
 *
 * Password hashing reuses the multi-device guest-password primitives in
 * `./guests` (scrypt N=16384/r=8/p=1, random 16-byte salt, constant-time
 * compare) — never plaintext, never logged. Usernames are stored
 * normalized (trimmed + lower-cased) so uniqueness is case-insensitive.
 */

export interface LocalAccount {
  id: number;
  username: string;
  createdAt: string;
}

interface LocalAccountRow {
  id: number;
  username: string;
  passwordHash: string;
}

export async function hasLocalAccount(): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select({ id: localAccountsTable.id }).from(localAccountsTable).limit(1);
  return rows.length > 0;
}

export async function countLocalAccounts(): Promise<number> {
  const db = await getDb();
  const rows = await db.select({ id: localAccountsTable.id }).from(localAccountsTable);
  return rows.length;
}

/** Server-side only: returns the stored scrypt hash for credential checks. */
export async function getLocalAccountRow(username: string): Promise<LocalAccountRow | null> {
  const normalized = normalizeLocalUsername(username);
  if (!normalized) return null;
  const db = await getDb();
  const rows = await db.select().from(localAccountsTable).where(eq(localAccountsTable.username, normalized)).limit(1);
  if (!rows.length) return null;
  return {
    id: Number(rows[0].id ?? 0),
    username: String(rows[0].username),
    passwordHash: String(rows[0].passwordHash ?? rows[0].password_hash ?? ""),
  };
}

/**
 * The sole local administrator row (the table is a singleton by
 * constraint). Server-side only, for the change-password endpoint,
 * which acts on "the" account: the admin session subject is the fixed
 * `ha-admin` label and carries no username.
 */
export async function getSoleLocalAccountRow(): Promise<LocalAccountRow | null> {
  const db = await getDb();
  const rows = await db.select().from(localAccountsTable).limit(1);
  if (!rows.length) return null;
  return {
    id: Number(rows[0].id ?? 0),
    username: String(rows[0].username),
    passwordHash: String(rows[0].passwordHash ?? rows[0].password_hash ?? ""),
  };
}

/**
 * Replace the sole account's password hash with a freshly-salted scrypt
 * hash of `newPassword` (same primitives as account creation; throws on
 * a weak password via `hashGuestPassword`). Returns false when no local
 * account exists. The caller must already have verified the current
 * password — this function never sees it.
 */
export async function updateSoleLocalAccountPassword(newPassword: string): Promise<boolean> {
  const row = await getSoleLocalAccountRow();
  if (!row) return false;
  const passwordHash = hashGuestPassword(newPassword);
  const db = await getDb();
  await db
    .update(localAccountsTable)
    .set({ passwordHash })
    .where(eq(localAccountsTable.username, row.username));
  return true;
}

function accountExistsError(): Error & { field?: string; code?: string } {
  const err = new Error("A local administrator account already exists") as Error & {
    field?: string;
    code?: string;
  };
  err.field = "localUsername";
  err.code = "account_exists";
  return err;
}

function isUniqueViolation(e: unknown): boolean {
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

export async function createLocalAccount(username: string, password: string): Promise<LocalAccount> {
  const errors = validateLocalAccountFields(username, password);
  if (errors.length > 0) {
    const err = new Error(errors[0]!.message) as Error & { field?: string; code?: string };
    err.field = errors[0]!.field;
    err.code = "invalid_body";
    throw err;
  }
  const normalized = normalizeLocalUsername(username);
  // Friendly pre-checks (precise errors in the common case). The actual
  // singleton guarantee is the UNIQUE singleton_key constraint below:
  // two concurrent creates can both pass these checks, but only one
  // INSERT wins in the database — the loser gets account_exists.
  if ((await getLocalAccountRow(normalized)) || (await hasLocalAccount())) {
    throw accountExistsError();
  }
  const passwordHash = hashGuestPassword(password);
  const db = await getDb();
  try {
    await db.insert(localAccountsTable).values({ username: normalized, passwordHash, singletonKey: "admin" });
  } catch (e) {
    if (isUniqueViolation(e)) throw accountExistsError();
    throw e;
  }
  const created = await getLocalAccountRow(normalized);
  const rows = await db.select().from(localAccountsTable).where(eq(localAccountsTable.username, normalized)).limit(1);
  return {
    id: Number(rows[0]?.id ?? 0),
    username: created?.username ?? normalized,
    createdAt: String(rows[0]?.createdAt ?? rows[0]?.created_at ?? ""),
  };
}

let _dummyHash: string | null = null;
function dummyHash(): string {
  // Precomputed once so unknown-user logins pay the same scrypt compare as
  // known-user ones (no user-enumeration timing oracle).
  if (!_dummyHash) _dummyHash = hashGuestPassword("DummyCheck1!x");
  return _dummyHash;
}

/**
 * Pre-warm the dummy hash at startup (called from DB init): the FIRST
 * unknown-user login must pay exactly one scrypt compare — the same work
 * as a known user with a wrong password — not hash-generation + compare,
 * which would make the first probe measurably slower and leak existence.
 */
export function warmLocalAccountDummyHash(): void {
  dummyHash();
}

export function hasWarmedDummyHash(): boolean {
  return _dummyHash !== null;
}

/** Verify credentials against the local hash. Unknown user and wrong
 *  password are indistinguishable (same scrypt work, same boolean false). */
export async function verifyLocalAccount(username: string, password: string): Promise<boolean> {
  if (!password) return false;
  const row = await getLocalAccountRow(username);
  if (!row) {
    verifyGuestPassword(password, dummyHash());
    return false;
  }
  return verifyGuestPassword(password, row.passwordHash);
}

/** Remove a local account (used by tests to restore a pristine state). */
export async function deleteLocalAccount(username: string): Promise<void> {
  const normalized = normalizeLocalUsername(username);
  if (!normalized) return;
  const db = await getDb();
  await db.delete(localAccountsTable).where(eq(localAccountsTable.username, normalized));
}

export async function deleteAllLocalAccounts(): Promise<void> {
  const db = await getDb();
  await db.delete(localAccountsTable);
}
