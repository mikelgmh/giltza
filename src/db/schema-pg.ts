import { pgTable, text, integer, serial, primaryKey, unique } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const users = pgTable("users", {
  telegramId: integer("telegram_id").primaryKey(),
  firstName: text("first_name"),
  username: text("username"),
  permissionStatus: text("permission_status").notNull().default("pending"),
  accessExpiresAt: text("access_expires_at"),
  canPortal: integer("can_portal").notNull().default(1),
  canCasa: integer("can_casa").notNull().default(1),
  languageCode: text("language_code").notNull().default("es"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
  updatedAt: text("updated_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
});

export const entities = pgTable("entities", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  entityId: text("entity_id").notNull().unique(),
  domain: text("domain").notNull(),
  service: text("service").notNull(),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
});

export const config = pgTable("config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const userEntities = pgTable("user_entities", {
  userId: integer("user_id").notNull(),
  entityId: integer("entity_id").notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.entityId] }),
}));

export const pins = pgTable("pins", {
  userId: integer("user_id").notNull().unique(),
  pinHash: text("pin_hash").notNull(),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
});

export const accessLog = pgTable("access_log", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  pinHash: text("pin_hash"),
  entityId: text("entity_id").notNull(),
  success: integer("success").notNull(),
  ip: text("ip"),
  guestSlug: text("guest_slug"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
});

export const guests = pgTable("guests", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  relation: text("relation").notNull().default("Visita"),
  expiresAt: text("expires_at"),
  expiresLabel: text("expires_label").notNull().default("Permanente"),
  expiryPreset: text("expiry_preset"),
  schedule: text("schedule"),
  active: integer("active").notNull().default(1),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
  updatedAt: text("updated_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
});

export const guestEntities = pgTable("guest_entities", {
  guestSlug: text("guest_slug").notNull(),
  entityId: integer("entity_id").notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.guestSlug, table.entityId] }),
}));

export const guestDevices = pgTable("guest_devices", {
  id: serial("id").primaryKey(),
  guestSlug: text("guest_slug").notNull(),
  deviceHash: text("device_hash").notNull(),
  label: text("label"),
  createdAt: text("created_at").notNull().default(sql`TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS')`),
}, (table) => ({
  uq: unique().on(table.guestSlug, table.deviceHash),
}));
