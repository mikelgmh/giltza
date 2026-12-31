import { sqliteTable, text, integer, real, primaryKey, unique, index } from "drizzle-orm/sqlite-core";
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
  // Only meaningful when requirePasskey is on: 1 = every opening needs a
  // WebAuthn assertion; 0 = passkey only proves enrollment/linking and
  // openings authorize with the deviceKey bound at link time. Default 1
  // mirrors the boot DDL in connection.ts (T20 drift test pins the parity).
  requirePasskeyToOpen: integer("require_passkey_to_open").notNull().default(1),
  // Approval mode: guest openings become requests an admin must approve.
  // approvalNotifyService stores the chosen approval notify targets
  // ("domain/service", e.g. "notify/mobile_app_x"): a plain single value
  // for one target (legacy shape) or a JSON array string for several
  // (max 10, deduped — see parseStoredApprovalNotifyServices in
  // ha-client.ts). NULL = global notify config / default.
  // Cleared when requireApproval is turned off. Default 0 mirrors boot DDL.
  requireApproval: integer("require_approval").notNull().default(0),
  approvalNotifyService: text("approval_notify_service"),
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

// WebAuthn credentials for the standalone local administrator (passkey
// sign-in at /login): only public keys (base64url COSE) are stored, bound
// to the sole local account's username. Password login always stays as a
// fallback — a passkey is an additional way in, never the only one.
export const adminCredentials = sqliteTable("admin_credentials", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull(),
  credentialId: text("credential_id").notNull().unique(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports"),
  deviceType: text("device_type"),
  backedUp: integer("backed_up").notNull().default(0),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  lastUsedAt: text("last_used_at"),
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
  // T16: expiry (NULL = legacy pre-T16 row, keeps working until revoked)
  // and the token epoch stamped at mint time (config `api_token_epoch`;
  // bumped on admin password change to invalidate older tokens).
  expiresAt: text("expires_at"),
  tokenEpoch: integer("token_epoch").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
});

// WebAuthn credentials for passkey-protected accesses: only the public key
// (base64url COSE) is stored — the private key never leaves the authenticator.
// In passkey mode the credential IS the device binding (no deviceKey needed).
export const guestCredentials = sqliteTable("guest_credentials", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  guestSlug: text("guest_slug").notNull(),
  credentialId: text("credential_id").notNull().unique(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports"),
  deviceType: text("device_type"),
  backedUp: integer("backed_up").notNull().default(0),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  lastUsedAt: text("last_used_at"),
});

// T18: persisted Idempotency-Key records for POST /api/giltza/open. One row
// per key: payload fingerprint + stored response (status + JSON body), so a
// retry of the same attempt replays the result instead of re-actuating HA.
// `expiresAt` is epoch milliseconds (TTL is enforced in JS on lookup).
export const openIdempotency = sqliteTable("open_idempotency", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  fingerprint: text("fingerprint").notNull(),
  guestSlug: text("guest_slug").notNull(),
  entityId: text("entity_id").notNull(),
  status: integer("status").notNull(),
  body: text("body").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

// Pending guest opening requests (requireApproval accesses): the guest
// creates one instead of actuating HA; an admin (console or HA automation
// via a write API token) approves/denies within 5 minutes. Only the SHA-256
// hash of the per-request polling token is stored. Timestamps are DB text
// (UTC wall, like created_at defaults); expiresAt is set explicitly (UTC).
export const openRequests = sqliteTable("open_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  guestSlug: text("guest_slug").notNull(),
  entityId: text("entity_id").notNull(),
  pollTokenHash: text("poll_token_hash").notNull(),
  deviceLabel: text("device_label"),
  ip: text("ip"),
  // Raw User-Agent of the requesting browser (admin solicitudes context;
  // parsed with parseUserAgent at serialization). NULL on legacy rows.
  userAgent: text("user_agent"),
  geoLat: real("geo_lat"),
  geoLng: real("geo_lng"),
  geoAccuracy: real("geo_accuracy"),
  status: text("status").notNull().default("pending"),
  notifyService: text("notify_service"),
  decidedBy: text("decided_by"),
  // Notify target ("domain/service") whose approval token decided this
  // request (approval_link decisions only; NULL for console decisions).
  decidedVia: text("decided_via"),
  openVerified: integer("open_verified"),
  openVerification: text("open_verification"),
  openErrorCode: text("open_error_code"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  expiresAt: text("expires_at").notNull(),
  decidedAt: text("decided_at"),
}, (table) => ({
  byGuestEntityStatus: index("open_requests_guest_entity_status_idx").on(table.guestSlug, table.entityId, table.status),
}));

// Per-(request, notify target) approval credentials: SHA-256 hash of the
// distinct random token embedded only in that device's notification URI.
// PK binds each token hash to exactly one request + one target.
export const openRequestApprovalTokens = sqliteTable("open_request_approval_tokens", {
  requestId: integer("request_id").notNull(),
  notifyService: text("notify_service").notNull(),
  tokenHash: text("token_hash").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  pk: primaryKey({ columns: [table.requestId, table.notifyService] }),
}));

// Phase 1A admin audit log: one row per successful administrative mutation
// (guest create/update/toggle/link changes) with the actor (admin session or
// API token id + label + scope — never the token itself) and a REDACTED JSON
// diff in `details` (see recordAdminAudit in admin-audit.ts: secret fields
// are stripped, geo coordinates never stored exactly). Console-read only;
// deliberately not exposed via v1/MCP.
export const adminAuditLog = sqliteTable("admin_audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actorKind: text("actor_kind").notNull(),
  actorId: text("actor_id").notNull(),
  actorLabel: text("actor_label"),
  actorScope: text("actor_scope"),
  action: text("action").notNull(),
  entityKind: text("entity_kind").notNull(),
  entityRef: text("entity_ref").notNull(),
  details: text("details"),
  ip: text("ip"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  byEntity: index("admin_audit_log_entity_idx").on(table.entityKind, table.entityRef),
  byCreated: index("admin_audit_log_created_idx").on(table.createdAt),
}));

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
