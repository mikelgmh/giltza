import { sqliteTable, text, integer, primaryKey, unique } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const users = sqliteTable("users", {
  telegramId: integer("telegram_id").primaryKey(),
  firstName: text("first_name"),
  username: text("username"),
  permissionStatus: text("permission_status").notNull().default("pending"),
  accessExpiresAt: text("access_expires_at"),
  canPortal: integer("can_portal").notNull().default(1),
  canCasa: integer("can_casa").notNull().default(1),
  languageCode: text("language_code").notNull().default("es"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const entities = sqliteTable("entities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  entityId: text("entity_id").notNull().unique(),
  domain: text("domain").notNull(),
  service: text("service").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const config = sqliteTable("config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const userEntities = sqliteTable("user_entities", {
  userId: integer("user_id").notNull(),
  entityId: integer("entity_id").notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.entityId] }),
}));

export const pins = sqliteTable("pins", {
  userId: integer("user_id").notNull().unique(),
  pinHash: text("pin_hash").notNull(),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const accessLog = sqliteTable("access_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  pinHash: text("pin_hash"),
  entityId: text("entity_id").notNull(),
  success: integer("success").notNull(),
  ip: text("ip"),
  guestSlug: text("guest_slug"),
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
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const guestEntities = sqliteTable("guest_entities", {
  guestSlug: text("guest_slug").notNull(),
  entityId: integer("entity_id").notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.guestSlug, table.entityId] }),
}));

export const guestDevices = sqliteTable("guest_devices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  guestSlug: text("guest_slug").notNull(),
  deviceHash: text("device_hash").notNull(),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (table) => ({
  uq: unique().on(table.guestSlug, table.deviceHash),
}));
