import { sql, eq } from "drizzle-orm";
import type { Dialect, NowSql } from "./types";
import { DATABASE_PROVIDER, DATABASE_URL, ADMIN_ID } from "@/env";

type DrizzleDb = Awaited<ReturnType<typeof createDb>>;

let _db: DrizzleDb | undefined;
let _sqliteHandle: { close(): void } | null = null;
let _pgPool: { end(): Promise<unknown> } | null = null;
export let provider: Dialect;
export let users: any;
export let entitiesTable: any;
export let userEntitiesTable: any;
export let configTable: any;
export let pinsTable: any;
export let accessLogTable: any;
export let guestsTable: any;
export let guestEntitiesTable: any;
export let guestDevicesTable: any;
export let nowSql: NowSql;

async function createDb(prov: Dialect, url: string) {
  if (prov === "postgres") {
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
  sqlite.run("PRAGMA journal_mode = WAL;");
  return drizzle(sqlite);
}

async function loadSchema(prov: Dialect) {
  if (prov === "postgres") {
    const mod = await import("./schema-pg");
    return { users: mod.users, entities: mod.entities, userEntities: mod.userEntities, config: mod.config, pins: mod.pins, accessLog: mod.accessLog, guests: mod.guests, guestEntities: mod.guestEntities, guestDevices: mod.guestDevices };
  }
  const mod = await import("./schema-sqlite");
  return { users: mod.users, entities: mod.entities, userEntities: mod.userEntities, config: mod.config, pins: mod.pins, accessLog: mod.accessLog, guests: mod.guests, guestEntities: mod.guestEntities, guestDevices: mod.guestDevices };
}

async function init() {
  const prov = (DATABASE_PROVIDER || "sqlite") as Dialect;
  const url = DATABASE_URL || "bot.sqlite";

  provider = prov;
  _db = await createDb(prov, url);
  const schema = await loadSchema(prov);
  users = schema.users;
  entitiesTable = schema.entities;
  userEntitiesTable = schema.userEntities;
  configTable = schema.config;
  pinsTable = schema.pins;
  accessLogTable = schema.accessLog;
  guestsTable = schema.guests;
  guestEntitiesTable = schema.guestEntities;
  guestDevicesTable = schema.guestDevices;

  if (prov === "postgres") {
    nowSql = sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`;
  } else {
    nowSql = sql`datetime('now')`;
  }

  if (prov === "sqlite") {
    _db.run(sql`CREATE TABLE IF NOT EXISTS users (
      telegram_id INTEGER PRIMARY KEY,
      first_name TEXT,
      username TEXT,
      permission_status TEXT NOT NULL DEFAULT 'pending',
      access_expires_at TEXT,
      can_portal INTEGER NOT NULL DEFAULT 1,
      can_casa INTEGER NOT NULL DEFAULT 1,
      language_code TEXT NOT NULL DEFAULT 'es',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS entities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      entity_id TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL,
      service TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS user_entities (
      user_id INTEGER NOT NULL,
      entity_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, entity_id)
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS pins (
      user_id INTEGER NOT NULL UNIQUE,
      pin_hash TEXT NOT NULL,
      label TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      pin_hash TEXT,
      entity_id TEXT NOT NULL,
      success INTEGER NOT NULL,
      ip TEXT,
      guest_slug TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guests (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT 'Visita',
      expires_at TEXT NULL,
      expires_label TEXT NOT NULL DEFAULT 'Permanente',
      expiry_preset TEXT NULL,
      schedule TEXT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guest_entities (
      guest_slug TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      PRIMARY KEY (guest_slug, entity_id)
    )`);
    _db.run(sql`CREATE TABLE IF NOT EXISTS guest_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_slug TEXT NOT NULL,
      device_hash TEXT NOT NULL,
      label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(guest_slug, device_hash)
    )`);
    try { _db.run(sql`ALTER TABLE users ADD COLUMN language_code TEXT NOT NULL DEFAULT 'es'`); } catch {}
    try { _db.run(sql`ALTER TABLE access_log ADD COLUMN guest_slug TEXT NULL`); } catch {}
    try { _db.run(sql`ALTER TABLE guests ADD COLUMN expiry_preset TEXT NULL`); } catch {}
  } else {
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS users (
      telegram_id INTEGER PRIMARY KEY,
      first_name TEXT,
      username TEXT,
      permission_status TEXT NOT NULL DEFAULT 'pending',
      access_expires_at TEXT,
      can_portal INTEGER NOT NULL DEFAULT 1,
      can_casa INTEGER NOT NULL DEFAULT 1,
      language_code TEXT NOT NULL DEFAULT 'es',
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS entities (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      entity_id TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL,
      service TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS user_entities (
      user_id INTEGER NOT NULL,
      entity_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, entity_id)
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS pins (
      user_id INTEGER NOT NULL UNIQUE,
      pin_hash TEXT NOT NULL,
      label TEXT,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS access_log (
      id SERIAL PRIMARY KEY,
      user_id INTEGER,
      pin_hash TEXT,
      entity_id TEXT NOT NULL,
      success INTEGER NOT NULL,
      ip TEXT,
      guest_slug TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guests (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT 'Visita',
      expires_at TEXT NULL,
      expires_label TEXT NOT NULL DEFAULT 'Permanente',
      expiry_preset TEXT NULL,
      schedule TEXT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guest_entities (
      guest_slug TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      PRIMARY KEY (guest_slug, entity_id)
    )`);
    await _db.execute(sql`CREATE TABLE IF NOT EXISTS guest_devices (
      id SERIAL PRIMARY KEY,
      guest_slug TEXT NOT NULL,
      device_hash TEXT NOT NULL,
      label TEXT NULL,
      created_at TEXT NOT NULL DEFAULT TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS'),
      UNIQUE(guest_slug, device_hash)
    )`);
    try { await _db.execute(sql`ALTER TABLE access_log ADD COLUMN IF NOT EXISTS guest_slug TEXT NULL`); } catch {}
    try { await _db.execute(sql`ALTER TABLE guests ADD COLUMN IF NOT EXISTS expiry_preset TEXT NULL`); } catch {}
  }

  const existing = await _db.select().from(entitiesTable).limit(1);
  if (existing.length === 0) {
    await _db.insert(entitiesTable).values([
      { name: "Portal", entityId: "button.entrada_principal_abrir_puerta", domain: "button", service: "press", createdAt: nowSql },
      { name: "Casa", entityId: "lock.lock_pro_bcf7", domain: "lock", service: "open", createdAt: nowSql },
    ]);
    const legacyUsers = await _db.select().from(users).where(eq(users.canPortal, 1));
    const defaultEntities = await _db.select().from(entitiesTable);
    const portalEntity = defaultEntities.find((e: any) => e.domain === "button");
    const casaEntity = defaultEntities.find((e: any) => e.domain === "lock");
    for (const u of legacyUsers) {
      const entries: any[] = [];
      if (u.canPortal && portalEntity) entries.push({ userId: u.telegramId, entityId: portalEntity.id });
      if (u.canCasa && casaEntity) entries.push({ userId: u.telegramId, entityId: casaEntity.id });
      if (entries.length) await _db.insert(userEntitiesTable).values(entries);
    }
  }

  const cfg = await _db.select().from(configTable).where(eq(configTable.key, "receive_requests")).limit(1);
  if (cfg.length === 0) {
    await _db.insert(configTable).values({ key: "receive_requests", value: "0" });
  }

  const adminId = Number(ADMIN_ID);
  if (adminId) {
    const rows = await _db.select().from(users).where(eq(users.telegramId, adminId)).limit(1);
    if (rows.length === 0) {
      await _db.insert(users).values({
        telegramId: adminId,
        firstName: "Admin",
        permissionStatus: "allowed",
        languageCode: "en",
        createdAt: nowSql,
        updatedAt: nowSql,
      });
    }
  }

  console.log(`🗄️  Database: ${prov} — ${url}`);
}

let _ready: Promise<void>;

let _initError: Error | undefined;

function startInit(): void {
  _initError = undefined;
  _ready = init().catch((err) => {
    _initError = err instanceof Error ? err : new Error(String(err));
    console.error("Database init failed:", err);
  });
}

startInit();

export async function getDb(): Promise<DrizzleDb> {
  await _ready;
  if (!_db) {
    // Re-open (e.g. after closeDb() in tests)
    startInit();
    await _ready;
  }
  if (!_db) throw _initError || new Error("Database failed to initialize");
  return _db;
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
  _ready = Promise.resolve();
}


