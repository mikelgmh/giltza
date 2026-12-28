import { sqliteTable, text, integer, real, primaryKey, unique } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const entities = sqliteTable("entities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  entityId: text("entity_id").notNull().unique(),
  domain: text("domain").notNull(),
  service: text("service").notNull(),
  // B10: optional extra service-call data as JSON text (validated on save,
  // merged with entity_id when opening). NULL = no payload (legacy body).
  payload: text("payload"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const config = sqliteTable("config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const accessLog = sqliteTable("access_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  pinHash: text("pin_hash"),
  entityId: text("entity_id").notNull(),
  success: integer("success").notNull(),
  ip: text("ip"),
  guestSlug: text("guest_slug"),
  // B01: audit reason/detail. `errorCode` holds the stable motive code
  // (outside_area, outside_schedule, entity_exhausted, device_not_registered,
  // ha_error/ha_timeout/ha_unreachable, ok, ...) — free TEXT so finer codes
  // (B06) fit without another migration. NULL on legacy rows.
  errorCode: text("error_code"),
  // B01: guest_devices.label snapshot at attempt time ("when it exists").
  deviceLabel: text("device_label"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const guests = sqliteTable("guests", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  relation: text("relation").notNull().default("Visita"),
  expiresAt: text("expires_at"),
  expiresLabel: text("expires_label").notNull().default("Permanente"),
  expiryPreset: text("expiry_preset"),
  schedule: text("schedule"),
  active: integer("active").notNull().default(1),
  allowMultiDevice: integer("allow_multi_device").notNull().default(0),
  passwordHash: text("password_hash"),
  geoLat: real("geo_lat"),
  geoLng: real("geo_lng"),
  geoRadiusM: integer("geo_radius_m"),
  linkIssuedAt: text("link_issued_at"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const guestEntities = sqliteTable("guest_entities", {
  guestSlug: text("guest_slug").notNull(),
  entityId: integer("entity_id").notNull(),
  maxUses: integer("max_uses"),
  uses: integer("uses").notNull().default(0),
  resetPolicy: text("reset_policy"),
  usesResetAt: text("uses_reset_at"),
}, (table) => ({
  pk: primaryKey({ columns: [table.guestSlug, table.entityId] }),
}));

// Standalone local administrator account(s): username unique (stored
// normalized lower-case) + scrypt password hash (never plaintext).
export const localAccounts = sqliteTable("local_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Singleton guard: every row carries 'admin' and the column is UNIQUE,
  // so the database itself (not an app-level check) admits at most one
  // local administrator account, even under concurrent creates.
  singletonKey: text("singleton_key").notNull().default("admin").unique(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// API tokens for programmatic access (Home Assistant integration, scripts):
// only the SHA-256 hash of the plaintext token is stored (never reversible);
// `prefix` keeps the first characters for display in the admin UI.
export const apiTokens = sqliteTable("api_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  scope: text("scope").notNull().default("read"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
});

export const guestDevices = sqliteTable("guest_devices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  guestSlug: text("guest_slug").notNull(),
  deviceHash: text("device_hash").notNull(),
  label: text("label"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  uq: unique().on(table.guestSlug, table.deviceHash),
}));
