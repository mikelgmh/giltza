import { asc, eq } from "drizzle-orm";
import { getDb, adminCredentialsTable, nowSql } from "./connection";

/**
 * WebAuthn credentials for the standalone local administrator (passkey
 * sign-in at `/login`): only public keys (base64url COSE) are stored,
 * bound to the sole local account's username. Mirrors the guest
 * credential store in `./guests`, but scoped to the admin account.
 * Password login always remains as a fallback.
 */

export interface AdminCredential {
  id: number;
  username: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[] | null;
  deviceType: string | null;
  backedUp: boolean;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

function rowToCredential(row: any): AdminCredential {
  let transports: string[] | null = null;
  try {
    const parsed = row.transports ? JSON.parse(String(row.transports)) : null;
    if (Array.isArray(parsed)) transports = parsed.filter((t: unknown) => typeof t === "string");
  } catch {
    transports = null;
  }
  return {
    id: Number(row.id),
    username: row.username,
    credentialId: row.credentialId ?? row.credential_id,
    publicKey: row.publicKey ?? row.public_key,
    counter: Number(row.counter ?? 0),
    transports,
    deviceType: row.deviceType ?? row.device_type ?? null,
    backedUp: Boolean(row.backedUp ?? row.backed_up ?? 0),
    label: row.label ?? null,
    createdAt: row.createdAt ?? row.created_at,
    lastUsedAt: row.lastUsedAt ?? row.last_used_at ?? null,
  };
}

export interface CreateAdminCredentialParams {
  username: string;
  credentialId: string;
  publicKey: string;
  counter?: number;
  transports?: string[] | null;
  deviceType?: string | null;
  backedUp?: boolean;
  label?: string | null;
}

export async function createAdminCredential(params: CreateAdminCredentialParams): Promise<AdminCredential> {
  const db = await getDb();
  await db.insert(adminCredentialsTable).values({
    username: params.username,
    credentialId: params.credentialId,
    publicKey: params.publicKey,
    counter: params.counter ?? 0,
    transports: params.transports ? JSON.stringify(params.transports) : null,
    deviceType: params.deviceType ?? null,
    backedUp: params.backedUp ? 1 : 0,
    label: params.label ?? null,
  });
  const created = await getAdminCredentialByCredentialId(params.credentialId);
  if (!created) throw new Error("Failed to create admin credential");
  return created;
}

export async function getAdminCredentialByCredentialId(credentialId: string): Promise<AdminCredential | null> {
  if (!credentialId) return null;
  const db = await getDb();
  const rows = await db.select().from(adminCredentialsTable).where(eq(adminCredentialsTable.credentialId, credentialId)).limit(1);
  return rows.length ? rowToCredential(rows[0]) : null;
}

/** Every admin passkey (the local account is a singleton, so this is the admin's set). */
export async function listAdminCredentials(): Promise<AdminCredential[]> {
  const db = await getDb();
  const rows = await db.select().from(adminCredentialsTable).orderBy(asc(adminCredentialsTable.createdAt));
  return rows.map(rowToCredential);
}

export async function countAdminCredentials(): Promise<number> {
  const db = await getDb();
  const rows = await db.select({ id: adminCredentialsTable.id }).from(adminCredentialsTable);
  return rows.length;
}

/** Advance the signature counter after a verified assertion + stamp last use. */
export async function touchAdminCredential(credentialId: string, counter: number): Promise<void> {
  const db = await getDb();
  await db
    .update(adminCredentialsTable)
    .set({ counter, lastUsedAt: nowSql })
    .where(eq(adminCredentialsTable.credentialId, credentialId));
}

/** Revoke one passkey by row id. True when a row went. */
export async function deleteAdminCredential(id: number): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .delete(adminCredentialsTable)
    .where(eq(adminCredentialsTable.id, id))
    .returning({ id: adminCredentialsTable.id });
  return rows.length > 0;
}
