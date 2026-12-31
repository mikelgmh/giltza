import { sql, eq } from "drizzle-orm";
import type { Dialect, NowSql } from "./types";
import { DATABASE_PROVIDER, DATABASE_URL, formatDatabaseTarget, redactDatabaseUrl } from "@/env";

type DrizzleDb = Awaited<ReturnType<typeof createDb>>;

/** T5: how long a SQLite connection waits on a locked database (ms). */
export const SQLITE_BUSY_TIMEOUT_MS = 5000;

let _db: DrizzleDb | undefined;
let _sqliteHandle: { close(): void } | null = null;
let _pgPool: { end(): Promise<unknown> } | null = null;
export let provider: Dialect;
export let entitiesTable: any;
export let configTable: any;
export let accessLogTable: any;
export let guestsTable: any;
export let guestEntitiesTable: any;
export let guestDevicesTable: any;
export let guestCredentialsTable: any;
export let localAccountsTable: any;
export let adminCredentialsTable: any;
export let apiTokensTable: any;
export let openIdempotencyTable: any;
export let openRequestsTable: any;
export let openRequestApprovalTokensTable: any;
export let adminAuditLogTable: any;
export let nowSql: NowSql;

async function createDb(prov: Dialect, url: string) {
  if (prov === "postgres") {
    assertPgPassword(url);
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    await pool.connect();
    _pgPool = pool;
    return drizzle(pool);
  }
  const { drizzle } = await import("drizzle-orm/bun-sqlite");
  const { Database } = await import("bun:sqlite");
  const sqlite = new Database(url);
  _sqliteHandle = sqlite;
  // T5: web and cron are separate processes that both migrate on boot.
  // Without a busy timeout the second process fails instantly with
  // SQLITE_BUSY instead of waiting for the first to finish; set it before
  // WAL so even the journal-mode pragma waits.
  sqlite.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
  sqlite.run("PRAGMA journal_mode = WAL;");
  // M8: the sqlite file holds the all-powerful HA token (config table).
  // Restrict it to the app user; best-effort (no-ops on :memory: / Windows).
  try {
    if (url !== ":memory:") {
      const { chmodSync } = await import("node:fs");
      chmodSync(url, 0o600);
    }
  } catch {
    /* best effort only */
  }
  return drizzle(sqlite);
}

/**
 * L2: fail fast when PostgreSQL is configured with a missing or default
 * password instead of letting it fail later with a cryptic auth error (or
 * worse, running with the documented `changeme` default).
 */
function assertPgPassword(url: string): void {
  let password: string | null = null;
  try {
    password = decodeURIComponent(new URL(url).password);
  } catch {
    return; // Unparseable URL: let the pg driver report it.
  }
  if (!password) {
    throw new Error(
      "PostgreSQL DATABASE_URL has no password. Set a strong DB_PASSWORD " +
        "(e.g. `openssl rand -base64 32`) — see .env.example. Refusing to start.",
    );
  }
  if (password === "changeme") {
    throw new Error(
      "PostgreSQL DATABASE_URL uses the default password 'changeme'. " +
        "Set a strong DB_PASSWORD — see .env.example. Refusing to start.",
    );
  }
}

async function loadSchema(prov: Dialect) {
  if (prov === "postgres") {
    const mod = await import("./schema-pg");
    return { entities: mod.entities, config: mod.config, accessLog: mod.accessLog, guests: mod.guests, guestEntities: mod.guestEntities, guestDevices: mod.guestDevices, guestCredentials: mod.guestCredentials, localAccounts: mod.localAccounts, adminCredentials: mod.adminCredentials, apiTokens: mod.apiTokens, openIdempotency: mod.openIdempotency, openRequests: mod.openRequests, openRequestApprovalTokens: mod.openRequestApprovalTokens, adminAuditLog: mod.adminAuditLog };
  }
  const mod = await import("./schema-sqlite");
  return { entities: mod.entities, config: mod.config, accessLog: mod.accessLog, guests: mod.guests, guestEntities: mod.guestEntities, guestDevices: mod.guestDevices, guestCredentials: mod.guestCredentials, localAccounts: mod.localAccounts, adminCredentials: mod.adminCredentials, apiTokens: mod.apiTokens, openIdempotency: mod.openIdempotency, openRequests: mod.openRequests, openRequestApprovalTokens: mod.openRequestApprovalTokens, adminAuditLog: mod.adminAuditLog };
}

/** Tables dropped on boot (guest-links-only rewrite keeps no per-user tables). */
export const LEGACY_TABLES = ["users", "user_entities", "pins"] as const;
/** `config` keys with no meaning left (orphans are deleted on boot). */
export const LEGACY_CONFIG_KEYS = ["bot_token", "telegram_enabled", "admin_id"] as const;

/** Drop legacy tables and orphan config keys. Runs on every boot. */
export async function runLegacyCleanup(handle?: any): Promise<void> {
  const db = handle ?? (await getDb());
  if (provider === "sqlite") {
    for (const t of LEGACY_TABLES) {
      try { db.run(sql.raw(`DROP TABLE IF EXISTS ${t}`)); } catch {}
    }
    for (const k of LEGACY_CONFIG_KEYS) {
      try { db.run(sql`DELETE FROM config WHERE key = ${k}`); } catch {}
    }
  } else {
    for (const t of LEGACY_TABLES) {
      try { await db.execute(sql.raw(`DROP TABLE IF EXISTS ${t}`)); } catch {}
    }
    for (const k of LEGACY_CONFIG_KEYS) {
      try { await db.execute(sql`DELETE FROM config WHERE key = ${k}`); } catch {}
    }
  }
}

/**
 * Boot ALTERs are STRICT (T20; B02/T5 precedent): "column already there" is
 * the happy path on fresh installs (CREATE TABLE already includes it) and on
 * idempotent re-boots, so only that error is tolerated. Every other failure
 * aborts init — a silent `catch {}` here once hid a readonly database for a
 * whole release cycle: every ALTER failed, `guest_entities.reset_policy`
 * was never created, and the console 500'd with "no such column" far away
 * from the real cause. Booting half-migrated only moves the failure to a
 * distant 500, so a non-benign failure is loud AND fatal.
 */
function isBenignMigrationError(e: unknown): boolean {
  let cur: unknown = e;
  for (let depth = 0; cur && depth < 3; depth++) {
    const msg =
      cur instanceof Error
        ? `${cur.message} ${(cur as { code?: unknown }).code ?? ""}`
        : String(cur);
    // SQLite: "duplicate column name". Postgres: message "…already exists"
    // plus SQLSTATE 42701 (duplicate_column) / 42P07 (duplicate_table).
    if (/duplicate column|already exists|42701|42P07/i.test(msg)) return true;
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : null;
  }
  return false;
}

function requiredMigrationError(label: string, e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(
    `[db] FATAL: required schema migration "${label}" failed (${msg}). ` +
      `Refusing to start with a partially migrated schema. Fix the database ` +
      `permissions/availability and restart.`,
  );
  return e instanceof Error ? e : new Error(msg);
}

function addColumn(label: string, run: () => void): void {
  try {
    run();
  } catch (e) {
    if (isBenignMigrationError(e)) return;
    throw requiredMigrationError(label, e);
  }
}

async function addColumnAsync(label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    if (isBenignMigrationError(e)) return;
    throw requiredMigrationError(label, e);
  }
}

/** Explicit call-site intent for mandatory columns; same strictness as
 *  addColumn since T20 (audit columns B01/B02 set the precedent). */
function addColumnStrict(label: string, run: () => void): void {
  addColumn(label, run);
}

async function addColumnStrictAsync(label: string, run: () => Promise<void>): Promise<void> {
  await addColumnAsync(label, run);
}

/**
 * Fail LOUD — and FATAL (T5) — when the database file is not writable: every
 * ALTER above then fails, columns go missing, and all writes 500 with
 * "attempt to write a readonly database". Classic trigger is a root-owned
 * `/data/bot.sqlite` from installs predating the unprivileged `app` user
 * (run.sh repairs ownership while still root — this message covers the
 * cases it cannot, e.g. custom DATABASE_URL paths). Logging alone once let
 * the process keep serving against a half-migrated schema, so a failed
 * probe now aborts init (surfaced by getDb via _initError).
 */
function probeWritable(db: { run(stmt: unknown): void }, url: string): void {
  try {
    // `user_version` is otherwise unused: a pure write round-trip probe.
    db.run(sql`PRAGMA user_version = 0`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(
      `[db] FATAL: database "${redactDatabaseUrl(url)}" is not writable (${msg}). ` +
        `Migrations were skipped (expect "no such column" errors) and every write will fail. ` +
        `Fix the file ownership/permissions so the app user can write it, then restart. ` +
        `Refusing to start with a partially migrated schema.`,
    );
    throw e instanceof Error ? e : new Error(msg);
  }
}

async function init() {
  const prov = (DATABASE_PROVIDER || "sqlite") as Dialect;
  const url = DATABASE_URL || "bot.sqlite";

  provider = prov;
  _db = await createDb(prov, url);
  const schema = await loadSchema(prov);
  entitiesTable = schema.entities;
  configTable = schema.config;
  accessLogTable = schema.accessLog;
  guestsTable = schema.guests;
  guestEntitiesTable = schema.guestEntities;
  guestDevicesTable = schema.guestDevices;
  guestCredentialsTable = schema.guestCredentials;
  localAccountsTable = schema.localAccounts;
  adminCredentialsTable = schema.adminCredentials;
  apiTokensTable = schema.apiTokens;
  openIdempotencyTable = schema.openIdempotency;
  openRequestsTable = schema.openRequests;
  openRequestApprovalTokensTable = schema.openRequestApprovalTokens;
  adminAuditLogTable = schema.adminAuditLog;

  if (prov === "postgres") {
    nowSql = sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`;
  } else {
    nowSql = sql`datetime('now')`;
  }

  if (prov === "sqlite") {
    _db.run(sql`CREATE TABLE IF NOT EXISTS entities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      entity_id TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL,
      service TEXT NOT NULL,
      payload TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      pin_hash TEXT,
      entity_id TEXT NOT NULL,
      success INTEGER NOT NULL,
      ip TEXT,
      guest_slug TEXT NULL,
      error_code TEXT NULL,
      device_label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guests (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NULL,
      relation TEXT NOT NULL DEFAULT 'Visita',
      expires_at TEXT NULL,
      expires_label TEXT NOT NULL DEFAULT 'Permanente',
      expiry_preset TEXT NULL,
      schedule TEXT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      allow_multi_device INTEGER NOT NULL DEFAULT 0,
      require_passkey INTEGER NOT NULL DEFAULT 0,
      require_passkey_to_open INTEGER NOT NULL DEFAULT 1,
      require_approval INTEGER NOT NULL DEFAULT 0,
      approval_notify_service TEXT NULL,
      password_hash TEXT NULL,
      geo_lat REAL NULL,
      geo_lng REAL NULL,
      geo_radius_m INTEGER NULL,
      link_issued_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guest_entities (
      guest_slug TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      max_uses INTEGER NULL,
      uses INTEGER NOT NULL DEFAULT 0,
      reset_policy TEXT NULL,
      uses_reset_at TEXT NULL,
      PRIMARY KEY (guest_slug, entity_id)
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guest_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_slug TEXT NOT NULL,
      device_hash TEXT NOT NULL,
      label TEXT NULL,
      ip TEXT NULL,
      user_agent TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(guest_slug, device_hash)
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guest_credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_slug TEXT NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT NULL,
      device_type TEXT NULL,
      backed_up INTEGER NOT NULL DEFAULT 0,
      label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT NULL
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS local_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      singleton_key TEXT NOT NULL DEFAULT 'admin' UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS api_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'read',
      expires_at TEXT NULL,
      token_epoch INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT NULL,
      revoked_at TEXT NULL
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS admin_credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT NULL,
      device_type TEXT NULL,
      backed_up INTEGER NOT NULL DEFAULT 0,
      label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT NULL
    )`);
    // T18: Idempotency-Key records for POST /api/giltza/open (short TTL,
    // enforced in JS on lookup; expires_at is epoch milliseconds).
    _db.run(sql`CREATE TABLE IF NOT EXISTS open_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      guest_slug TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      status INTEGER NOT NULL,
      body TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    // Approval-mode pending requests (guest asks, admin approves/denies).
    _db.run(sql`CREATE TABLE IF NOT EXISTS open_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_slug TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      poll_token_hash TEXT NOT NULL,
      device_label TEXT NULL,
      ip TEXT NULL,
      user_agent TEXT NULL,
      geo_lat REAL NULL,
      geo_lng REAL NULL,
      geo_accuracy REAL NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      notify_service TEXT NULL,
      decided_by TEXT NULL,
      decided_via TEXT NULL,
      open_verified INTEGER NULL,
      open_verification TEXT NULL,
      open_error_code TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      decided_at TEXT NULL
    )`);
    _db.run(sql`CREATE INDEX IF NOT EXISTS open_requests_guest_entity_status_idx ON open_requests (guest_slug, entity_id, status)`);
    // Existing tables (pre-singleton) gain the column + unique index on
    // boot without losing rows. If a racing install already holds more
    // than one row the index cannot be built: fail LOUD in the log (the
    // app-level singleton pre-check still applies) instead of silently.
    addColumn("local_accounts.singleton_key", () => _db.run(sql`ALTER TABLE local_accounts ADD COLUMN singleton_key TEXT NOT NULL DEFAULT 'admin'`));
    try {
      _db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS local_accounts_singleton_uidx ON local_accounts (singleton_key)`);
    } catch (e) {
      console.error(`[db] local_accounts singleton unique index could not be created (${e instanceof Error ? e.message : String(e)}); multiple local account rows may exist — remove the extras manually.`);
    }
    addColumn("access_log.guest_slug", () => _db.run(sql`ALTER TABLE access_log ADD COLUMN guest_slug TEXT NULL`));
    addColumnStrict("entities.payload", () => _db.run(sql`ALTER TABLE entities ADD COLUMN payload TEXT NULL`));
    addColumnStrict("access_log.error_code", () => _db.run(sql`ALTER TABLE access_log ADD COLUMN error_code TEXT NULL`));
    addColumnStrict("access_log.device_label", () => _db.run(sql`ALTER TABLE access_log ADD COLUMN device_label TEXT NULL`));
    addColumn("guests.expiry_preset", () => _db.run(sql`ALTER TABLE guests ADD COLUMN expiry_preset TEXT NULL`));
    addColumn("guests.allow_multi_device", () => _db.run(sql`ALTER TABLE guests ADD COLUMN allow_multi_device INTEGER NOT NULL DEFAULT 0`));
    addColumn("guests.require_passkey", () => _db.run(sql`ALTER TABLE guests ADD COLUMN require_passkey INTEGER NOT NULL DEFAULT 0`));
    // DEFAULT 1: pre-existing passkey accesses keep per-open verification.
    addColumn("guests.require_passkey_to_open", () => _db.run(sql`ALTER TABLE guests ADD COLUMN require_passkey_to_open INTEGER NOT NULL DEFAULT 1`));
    addColumn("guests.require_approval", () => _db.run(sql`ALTER TABLE guests ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 0`));
    addColumn("guests.approval_notify_service", () => _db.run(sql`ALTER TABLE guests ADD COLUMN approval_notify_service TEXT NULL`));
    addColumn("open_requests.decided_via", () => _db.run(sql`ALTER TABLE open_requests ADD COLUMN decided_via TEXT NULL`));
    addColumn("open_requests.user_agent", () => _db.run(sql`ALTER TABLE open_requests ADD COLUMN user_agent TEXT NULL`));
    _db.run(sql`CREATE TABLE IF NOT EXISTS open_request_approval_tokens (
      request_id INTEGER NOT NULL,
      notify_service TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (request_id, notify_service)
    )`);
    // Phase 1A: admin audit log. CREATE TABLE IF NOT EXISTS only — existing
    // installs gain the empty table on boot, no ALTER needed, old rows simply
    // have no audit entries.
    _db.run(sql`CREATE TABLE IF NOT EXISTS admin_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_kind TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_label TEXT NULL,
      actor_scope TEXT NULL,
      action TEXT NOT NULL,
      entity_kind TEXT NOT NULL,
      entity_ref TEXT NOT NULL,
      details TEXT NULL,
      ip TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE INDEX IF NOT EXISTS admin_audit_log_entity_idx ON admin_audit_log (entity_kind, entity_ref)`);
    _db.run(sql`CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log (created_at)`);
    addColumnStrict("guests.email", () => _db.run(sql`ALTER TABLE guests ADD COLUMN email TEXT NULL`));
    addColumn("guests.password_hash", () => _db.run(sql`ALTER TABLE guests ADD COLUMN password_hash TEXT NULL`));
    addColumn("guests.geo_lat", () => _db.run(sql`ALTER TABLE guests ADD COLUMN geo_lat REAL NULL`));
    addColumn("guests.geo_lng", () => _db.run(sql`ALTER TABLE guests ADD COLUMN geo_lng REAL NULL`));
    addColumn("guests.geo_radius_m", () => _db.run(sql`ALTER TABLE guests ADD COLUMN geo_radius_m INTEGER NULL`));
    addColumn("guests.link_issued_at", () => _db.run(sql`ALTER TABLE guests ADD COLUMN link_issued_at TEXT NULL`));
    addColumn("guest_devices.ip", () => _db.run(sql`ALTER TABLE guest_devices ADD COLUMN ip TEXT NULL`));
    addColumn("guest_devices.user_agent", () => _db.run(sql`ALTER TABLE guest_devices ADD COLUMN user_agent TEXT NULL`));
    addColumn("guest_entities.max_uses", () => _db.run(sql`ALTER TABLE guest_entities ADD COLUMN max_uses INTEGER NULL`));
    addColumn("guest_entities.uses", () => _db.run(sql`ALTER TABLE guest_entities ADD COLUMN uses INTEGER NOT NULL DEFAULT 0`));
    addColumn("guest_entities.reset_policy", () => _db.run(sql`ALTER TABLE guest_entities ADD COLUMN reset_policy TEXT NULL`));
    addColumn("guest_entities.uses_reset_at", () => _db.run(sql`ALTER TABLE guest_entities ADD COLUMN uses_reset_at TEXT NULL`));
    // T16: pre-existing tokens keep expires_at NULL (legacy, no expiry);
    // token_epoch 0 matches the default config epoch until the first
    // admin password change bumps it.
    addColumn("api_tokens.expires_at", () => _db.run(sql`ALTER TABLE api_tokens ADD COLUMN expires_at TEXT NULL`));
    addColumn("api_tokens.token_epoch", () => _db.run(sql`ALTER TABLE api_tokens ADD COLUMN token_epoch INTEGER NOT NULL DEFAULT 0`));
    probeWritable(_db, url);
    // Legacy cleanup: dropped tables and orphan config keys.
    try { await runLegacyCleanup(_db); } catch {}
  } else {
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS entities (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      entity_id TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL,
      service TEXT NOT NULL,
      payload TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS access_log (
      id SERIAL PRIMARY KEY,
      user_id INTEGER,
      pin_hash TEXT,
      entity_id TEXT NOT NULL,
      success INTEGER NOT NULL,
      ip TEXT,
      guest_slug TEXT NULL,
      error_code TEXT NULL,
      device_label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guests (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NULL,
      relation TEXT NOT NULL DEFAULT 'Visita',
      expires_at TEXT NULL,
      expires_label TEXT NOT NULL DEFAULT 'Permanente',
      expiry_preset TEXT NULL,
      schedule TEXT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      allow_multi_device INTEGER NOT NULL DEFAULT 0,
      require_passkey INTEGER NOT NULL DEFAULT 0,
      require_passkey_to_open INTEGER NOT NULL DEFAULT 1,
      require_approval INTEGER NOT NULL DEFAULT 0,
      approval_notify_service TEXT NULL,
      password_hash TEXT NULL,
      geo_lat REAL NULL,
      geo_lng REAL NULL,
      geo_radius_m INTEGER NULL,
      link_issued_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guest_entities (
      guest_slug TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      max_uses INTEGER NULL,
      uses INTEGER NOT NULL DEFAULT 0,
      reset_policy TEXT NULL,
      uses_reset_at TEXT NULL,
      PRIMARY KEY (guest_slug, entity_id)
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guest_devices (
      id SERIAL PRIMARY KEY,
      guest_slug TEXT NOT NULL,
      device_hash TEXT NOT NULL,
      label TEXT NULL,
      ip TEXT NULL,
      user_agent TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      UNIQUE(guest_slug, device_hash)
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guest_credentials (
      id SERIAL PRIMARY KEY,
      guest_slug TEXT NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT NULL,
      device_type TEXT NULL,
      backed_up INTEGER NOT NULL DEFAULT 0,
      label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      last_used_at TEXT NULL
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS local_accounts (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      singleton_key TEXT NOT NULL DEFAULT 'admin' UNIQUE,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS api_tokens (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'read',
      expires_at TEXT NULL,
      token_epoch INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      last_used_at TEXT NULL,
      revoked_at TEXT NULL
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS admin_credentials (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT NULL,
      device_type TEXT NULL,
      backed_up INTEGER NOT NULL DEFAULT 0,
      label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      last_used_at TEXT NULL
    )`);
    // T18: Idempotency-Key records for POST /api/giltza/open (see SQLite).
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS open_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      guest_slug TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      status INTEGER NOT NULL,
      body TEXT NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )`);
    // Approval-mode pending requests (see SQLite branch).
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS open_requests (
      id SERIAL PRIMARY KEY,
      guest_slug TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      poll_token_hash TEXT NOT NULL,
      device_label TEXT NULL,
      ip TEXT NULL,
      user_agent TEXT NULL,
      geo_lat REAL NULL,
      geo_lng REAL NULL,
      geo_accuracy REAL NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      notify_service TEXT NULL,
      decided_by TEXT NULL,
      decided_via TEXT NULL,
      open_verified INTEGER NULL,
      open_verification TEXT NULL,
      open_error_code TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      expires_at TEXT NOT NULL,
      decided_at TEXT NULL
    )`);
    await _db.execute(sql`CREATE INDEX IF NOT EXISTS open_requests_guest_entity_status_idx ON open_requests (guest_slug, entity_id, status)`);
    // Existing tables (pre-singleton) gain the column + unique index on
    // boot without losing rows (see the SQLite branch for the rationale).
    await addColumnAsync("local_accounts.singleton_key", () => _db.execute(sql`ALTER TABLE local_accounts ADD COLUMN IF NOT EXISTS singleton_key TEXT NOT NULL DEFAULT 'admin'`));
    try {
      await _db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS local_accounts_singleton_uidx ON local_accounts (singleton_key)`);
    } catch (e) {
      console.error(`[db] local_accounts singleton unique index could not be created (${e instanceof Error ? e.message : String(e)}); multiple local account rows may exist — remove the extras manually.`);
    }
    await addColumnAsync("access_log.guest_slug", () => _db.execute(sql`ALTER TABLE access_log ADD COLUMN IF NOT EXISTS guest_slug TEXT NULL`));
    await addColumnStrictAsync("entities.payload", () => _db.execute(sql`ALTER TABLE entities ADD COLUMN IF NOT EXISTS payload TEXT NULL`));
    await addColumnStrictAsync("access_log.error_code", () => _db.execute(sql`ALTER TABLE access_log ADD COLUMN IF NOT EXISTS error_code TEXT NULL`));
    await addColumnStrictAsync("access_log.device_label", () => _db.execute(sql`ALTER TABLE access_log ADD COLUMN IF NOT EXISTS device_label TEXT NULL`));
    await addColumnAsync("guests.expiry_preset", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS expiry_preset TEXT NULL`));
    await addColumnAsync("guests.allow_multi_device", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS allow_multi_device INTEGER NOT NULL DEFAULT 0`));
    await addColumnAsync("guests.require_passkey", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS require_passkey INTEGER NOT NULL DEFAULT 0`));
    await addColumnAsync("guests.require_passkey_to_open", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS require_passkey_to_open INTEGER NOT NULL DEFAULT 1`));
    await addColumnAsync("guests.require_approval", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS require_approval INTEGER NOT NULL DEFAULT 0`));
    await addColumnAsync("guests.approval_notify_service", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS approval_notify_service TEXT NULL`));
    await addColumnAsync("open_requests.decided_via", () => _db.execute(sql`ALTER TABLE open_requests ADD COLUMN IF NOT EXISTS decided_via TEXT NULL`));
    await addColumnAsync("open_requests.user_agent", () => _db.execute(sql`ALTER TABLE open_requests ADD COLUMN IF NOT EXISTS user_agent TEXT NULL`));
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS open_request_approval_tokens (
      request_id INTEGER NOT NULL,
      notify_service TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
      PRIMARY KEY (request_id, notify_service)
    )`);
    // Phase 1A: admin audit log (see the SQLite branch).
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS admin_audit_log (
      id SERIAL PRIMARY KEY,
      actor_kind TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_label TEXT NULL,
      actor_scope TEXT NULL,
      action TEXT NOT NULL,
      entity_kind TEXT NOT NULL,
      entity_ref TEXT NOT NULL,
      details TEXT NULL,
      ip TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE INDEX IF NOT EXISTS admin_audit_log_entity_idx ON admin_audit_log (entity_kind, entity_ref)`);
    await _db.execute(sql`CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log (created_at)`);
    await addColumnStrictAsync("guests.email", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS email TEXT NULL`));
    await addColumnAsync("guests.password_hash", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS password_hash TEXT NULL`));
    await addColumnAsync("guests.geo_lat", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS geo_lat REAL NULL`));
    await addColumnAsync("guests.geo_lng", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS geo_lng REAL NULL`));
    await addColumnAsync("guests.geo_radius_m", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS geo_radius_m INTEGER NULL`));
    await addColumnAsync("guests.link_issued_at", () => _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS link_issued_at TEXT NULL`));
    await addColumnAsync("guest_devices.ip", () => _db.execute(sql`ALTER TABLE guest_devices ADD COLUMN IF NOT EXISTS ip TEXT NULL`));
    await addColumnAsync("guest_devices.user_agent", () => _db.execute(sql`ALTER TABLE guest_devices ADD COLUMN IF NOT EXISTS user_agent TEXT NULL`));
    await addColumnAsync("guest_entities.max_uses", () => _db.execute(sql`ALTER TABLE guest_entities ADD COLUMN IF NOT EXISTS max_uses INTEGER NULL`));
    await addColumnAsync("guest_entities.uses", () => _db.execute(sql`ALTER TABLE guest_entities ADD COLUMN IF NOT EXISTS uses INTEGER NOT NULL DEFAULT 0`));
    await addColumnAsync("guest_entities.reset_policy", () => _db.execute(sql`ALTER TABLE guest_entities ADD COLUMN IF NOT EXISTS reset_policy TEXT NULL`));
    await addColumnAsync("guest_entities.uses_reset_at", () => _db.execute(sql`ALTER TABLE guest_entities ADD COLUMN IF NOT EXISTS uses_reset_at TEXT NULL`));
    await addColumnAsync("api_tokens.expires_at", () => _db.execute(sql`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS expires_at TEXT NULL`));
    await addColumnAsync("api_tokens.token_epoch", () => _db.execute(sql`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS token_epoch INTEGER NOT NULL DEFAULT 0`));
    try { await runLegacyCleanup(_db); } catch {}
  }

  // Note: no default entities are seeded. The admin links real devices
  // from Home Assistant via discovery (each installation is different).

  const cfg = await _db.select().from(configTable).where(eq(configTable.key, "receive_requests")).limit(1);
  if (cfg.length === 0) {
    await _db.insert(configTable).values({ key: "receive_requests", value: "0" });
  }

  // First boot: persist a safe session secret when the operator set none.
  // (Direct handle access: getDb()/config helpers would deadlock mid-init.)
  try {
    const rows = await _db.select().from(configTable).where(eq(configTable.key, "session_secret")).limit(1);
    const current = rows.length ? String(rows[0].value ?? "").trim() : "";
    if (!current) {
      const { randomBytes } = await import("crypto");
      const fresh = randomBytes(32).toString("hex");
      if (rows.length === 0) {
        await _db.insert(configTable).values({ key: "session_secret", value: fresh });
      } else {
        await _db.update(configTable).set({ value: fresh }).where(eq(configTable.key, "session_secret"));
      }
      console.log("🔑 Generated a new session secret (stored in the database).");
    }
  } catch {
    // best effort: login falls back to SESSION_SECRET at request time
  }

  // b3: pre-warm the local-account dummy scrypt hash at startup so the
  // first unknown-user login pays the same single compare as any other
  // failure (no first-probe timing oracle). Dynamic import: local-account
  // imports this module, so a static cycle would deadlock init.
  try {
    const { warmLocalAccountDummyHash } = await import("./local-account");
    warmLocalAccountDummyHash();
  } catch {
    /* best effort: verifyLocalAccount still warms lazily on first use */
  }

  console.log(`🗄️  Database: ${formatDatabaseTarget(prov, url)}`);
}

let _ready: Promise<void>;

let _initError: Error | undefined;

/** T11: driver errors must never echo the connection string (userinfo,
 *  password or query secrets) into the log. */
function scrubDatabaseSecrets(text: string): string {
  let out = text;
  if (DATABASE_URL) out = out.split(DATABASE_URL).join(redactDatabaseUrl(DATABASE_URL));
  out = out.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, (m) => redactDatabaseUrl(m));
  return out;
}

function startInit(): void {
  _initError = undefined;
  _ready = init().catch((err) => {
    _initError = err instanceof Error ? err : new Error(String(err));
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error("Database init failed:", scrubDatabaseSecrets(detail));
  });
}

startInit();

export async function getDb(): Promise<DrizzleDb> {
  await _ready;
  // T5: a failed init must never hand out the handle assigned before the
  // failure (that is exactly a partially migrated schema). Surface the
  // captured error first; only a clean init may return _db. closeDb()
  // clears _initError so tests can re-open from a clean state.
  if (_initError) throw _initError;
  if (!_db) {
    // Re-open (e.g. after closeDb() in tests)
    startInit();
    await _ready;
    if (_initError) throw _initError;
  }
  if (!_db) throw _initError || new Error("Database failed to initialize");
  return _db;
}

/** T17: short budget for the readiness DB probe. */
export const DB_PING_TIMEOUT_MS = 1000;

/**
 * Readiness probe: true when the database answers `SELECT 1` within the
 * timeout. Never throws — an init failure (T5 `_initError`), a hung pool
 * or a timeout all read as "not ok" so the status surface can still
 * answer with `ready: false` instead of 500ing.
 */
export async function pingDb(timeoutMs: number = DB_PING_TIMEOUT_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const db = await getDb();
    const probe =
      provider === "postgres"
        ? db.execute(sql`SELECT 1`)
        : // bun-sqlite is synchronous (the same `.run` used for boot DDL):
          // a hung local file cannot be interrupted, but it also cannot
          // hang past the SQLite busy_timeout set at connect time.
          Promise.resolve(db.run(sql`SELECT 1`));
    await Promise.race([
      probe,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("db ping timeout")), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Release the underlying connection. Test-only: lets the next test file
 *  start from a clean sqlite file (avoids EBUSY unlink on Windows). */
export async function closeDb(): Promise<void> {
  try {
    await _ready;
  } catch {}
  try {
    _sqliteHandle?.close();
  } catch {}
  try {
    await _pgPool?.end();
  } catch {}
  _sqliteHandle = null;
  _pgPool = null;
  _db = undefined;
  _initError = undefined;
  _ready = Promise.resolve();
}

