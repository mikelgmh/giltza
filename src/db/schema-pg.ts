import { pgTable, text, integer, real, serial, primaryKey, unique, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const entities = pgTable("entities", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  entityId: text("entity_id").notNull().unique(),
  domain: text("domain").notNull(),
  service: text("service").notNull(),
  // B10: optional extra service-call data as JSON text (see schema-sqlite).
  payload: text("payload"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
});

export const config = pgTable("config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const accessLog = pgTable("access_log", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  pinHash: text("pin_hash"),
  entityId: text("entity_id").notNull(),
  success: integer("success").notNull(),
  ip: text("ip"),
  guestSlug: text("guest_slug"),
  // B01: audit reason/detail (see schema-sqlite.ts). TEXT admits the finer
  // codes B06 will add; NULL on legacy rows.
  errorCode: text("error_code"),
  deviceLabel: text("device_label"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
});

export const guests = pgTable("guests", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  // Optional recipient for automatic access emails (create/edit). NULL = no mail.
  email: text("email"),
  relation: text("relation").notNull().default("Visita"),
  expiresAt: text("expires_at"),
  expiresLabel: text("expires_label").notNull().default("Permanente"),
  expiryPreset: text("expiry_preset"),
  schedule: text("schedule"),
  active: integer("active").notNull().default(1),
  allowMultiDevice: integer("allow_multi_device").notNull().default(0),
  requirePasskey: integer("require_passkey").notNull().default(0),
  // Default 1 mirrors the boot DDL in connection.ts (see schema-sqlite).
  requirePasskeyToOpen: integer("require_passkey_to_open").notNull().default(1),
  // Approval mode (see schema-sqlite): 0 = direct opening, 1 = request first.
  requireApproval: integer("require_approval").notNull().default(0),
  // Chosen approval notify targets: plain "domain/service" for one,
  // JSON array string for several (see schema-sqlite.ts). NULL = global.
  approvalNotifyService: text("approval_notify_service"),
  passwordHash: text("password_hash"),
  geoLat: real("geo_lat"),
  geoLng: real("geo_lng"),
  geoRadiusM: integer("geo_radius_m"),
  linkIssuedAt: text("link_issued_at"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
  updatedAt: text("updated_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
});

export const guestEntities = pgTable("guest_entities", {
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
export const localAccounts = pgTable("local_accounts", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Singleton guard: every row carries 'admin' and the column is UNIQUE,
  // so the database itself (not an app-level check) admits at most one
  // local administrator account, even under concurrent creates.
  singletonKey: text("singleton_key").notNull().default("admin").unique(),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
});

// WebAuthn credentials for the standalone local administrator (see schema-sqlite).
export const adminCredentials = pgTable("admin_credentials", {
  id: serial("id").primaryKey(),
  username: text("username").notNull(),
  credentialId: text("credential_id").notNull().unique(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports"),
  deviceType: text("device_type"),
  backedUp: integer("backed_up").notNull().default(0),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
  lastUsedAt: text("last_used_at"),
});

// API tokens for programmatic access (Home Assistant integration, scripts):
// only the SHA-256 hash of the plaintext token is stored (never reversible);
// `prefix` keeps the first characters for display in the admin UI.
export const apiTokens = pgTable("api_tokens", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  scope: text("scope").notNull().default("read"),
  // T16: expiry (NULL = legacy pre-T16 row) + mint-time token epoch
  // (see schema-sqlite).
  expiresAt: text("expires_at"),
  tokenEpoch: integer("token_epoch").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
});

// WebAuthn credentials for passkey-protected accesses (see schema-sqlite).
export const guestCredentials = pgTable("guest_credentials", {
  id: serial("id").primaryKey(),
  guestSlug: text("guest_slug").notNull(),
  credentialId: text("credential_id").notNull().unique(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports"),
  deviceType: text("device_type"),
  backedUp: integer("backed_up").notNull().default(0),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
  lastUsedAt: text("last_used_at"),
});

// T18: persisted Idempotency-Key records for POST /api/giltza/open (see
// schema-sqlite). `expiresAt` is epoch milliseconds (TTL enforced in JS).
export const openIdempotency = pgTable("open_idempotency", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  fingerprint: text("fingerprint").notNull(),
  guestSlug: text("guest_slug").notNull(),
  entityId: text("entity_id").notNull(),
  status: integer("status").notNull(),
  body: text("body").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
});

// Pending guest opening requests (see schema-sqlite for the contract).
export const openRequests = pgTable("open_requests", {
  id: serial("id").primaryKey(),
  guestSlug: text("guest_slug").notNull(),
  entityId: text("entity_id").notNull(),
  pollTokenHash: text("poll_token_hash").notNull(),
  deviceLabel: text("device_label"),
  ip: text("ip"),
  // Raw User-Agent of the requesting browser (see schema-sqlite).
  userAgent: text("user_agent"),
  geoLat: real("geo_lat"),
  geoLng: real("geo_lng"),
  geoAccuracy: real("geo_accuracy"),
  status: text("status").notNull().default("pending"),
  notifyService: text("notify_service"),
  decidedBy: text("decided_by"),
  // Notify target whose approval token decided this request (see sqlite).
  decidedVia: text("decided_via"),
  openVerified: integer("open_verified"),
  openVerification: text("open_verification"),
  openErrorCode: text("open_error_code"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
  expiresAt: text("expires_at").notNull(),
  decidedAt: text("decided_at"),
}, (table) => ({
  byGuestEntityStatus: index("open_requests_guest_entity_status_idx").on(table.guestSlug, table.entityId, table.status),
}));

// Per-(request, notify target) approval credentials (see schema-sqlite).
export const openRequestApprovalTokens = pgTable("open_request_approval_tokens", {
  requestId: integer("request_id").notNull(),
  notifyService: text("notify_service").notNull(),
  tokenHash: text("token_hash").notNull(),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
}, (table) => ({
  pk: primaryKey({ columns: [table.requestId, table.notifyService] }),
}));

// Phase 1A admin audit log (see schema-sqlite.ts for the contract).
export const adminAuditLog = pgTable("admin_audit_log", {
  id: serial("id").primaryKey(),
  actorKind: text("actor_kind").notNull(),
  actorId: text("actor_id").notNull(),
  actorLabel: text("actor_label"),
  actorScope: text("actor_scope"),
  action: text("action").notNull(),
  entityKind: text("entity_kind").notNull(),
  entityRef: text("entity_ref").notNull(),
  details: text("details"),
  ip: text("ip"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
}, (table) => ({
  byEntity: index("admin_audit_log_entity_idx").on(table.entityKind, table.entityRef),
  byCreated: index("admin_audit_log_created_idx").on(table.createdAt),
}));

export const guestDevices = pgTable("guest_devices", {
  id: serial("id").primaryKey(),
  guestSlug: text("guest_slug").notNull(),
  deviceHash: text("device_hash").notNull(),
  label: text("label"),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`),
}, (table) => ({
  uq: unique().on(table.guestSlug, table.deviceHash),
}));
