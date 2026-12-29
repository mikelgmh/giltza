/**
 * Dev-only seed: makes `bun run dev:web` land straight in the console
 * (no first-run wizard) with throwaway data. Idempotent — safe to re-run.
 *
 * What it does to the dev database (DATABASE_URL, default ./bot.sqlite):
 * - creates the local admin account `dev` / `Dev12345!` (skipped when one
 *   already exists: only one local account is allowed, so use yours then)
 * - stores a dummy HA URL/token (127.0.0.1:9, connection refused) and marks
 *   setup as seen, so computeSetupStatus() reports complete. The app already
 *   tolerates an unreachable HA: device states read `unknown`, status shows
 *   disconnected, discovery finds nothing — the whole UI stays browsable.
 * - adds two fake doors and three sample guests (active / expiring / revoked)
 *   plus a few activity rows.
 *
 * Refuses to run inside the Home Assistant add-on (real data).
 */

process.env.DATABASE_PROVIDER ??= "sqlite";
// DATABASE_URL is respected as-is (unset = ./bot.sqlite, the dev:web default).

if (process.env.SUPERVISOR_TOKEN) {
  console.error("[dev-seed] SUPERVISOR_TOKEN present: this is the add-on, refusing to seed.");
  process.exit(1);
}

const db = await import("@/db");
const { DATABASE_URL, DATABASE_PROVIDER, formatDatabaseTarget } = await import("@/env");
const { computeGuestExpiry } = await import("@/shared/giltza");

// T11: never log the raw connection URL (it may carry credentials).
console.log(`[dev-seed] database: ${formatDatabaseTarget(DATABASE_PROVIDER, DATABASE_URL)}`);

// ── Local admin account (singleton) ──────────────────────────────────────────
if (await db.hasLocalAccount()) {
  const { getSoleLocalAccountRow } = await import("@/db/local-account");
  const existing = await getSoleLocalAccountRow();
  console.log(`[dev-seed] local account already exists (${existing?.username ?? "?"}) — keeping it; log in with its password.`);
} else {
  const account = await db.createLocalAccount("dev", "Dev12345!");
  console.log(`[dev-seed] created local account: ${account.username} / Dev12345!`);
}

// ── Dummy HA config + setup seen (only fill blanks) ──────────────────────────
if (!(await db.getConfig("ha_url"))) {
  await db.setConfig("ha_url", "http://127.0.0.1:9");
  console.log("[dev-seed] ha_url = http://127.0.0.1:9 (dummy, unreachable on purpose)");
}
if (!(await db.getConfig("ha_token"))) {
  await db.setConfig("ha_token", "dev-token-no-real");
  console.log("[dev-seed] ha_token = dev-token-no-real (dummy)");
}
await db.setConfig("setup_seen", "1");

// ── Fake doors ───────────────────────────────────────────────────────────────
const existingEntities = await db.getAllEntities();
const byEntityId = new Map(existingEntities.map((e) => [e.entity_id, e]));
async function ensureDoor(name: string, entityId: string) {
  const found = byEntityId.get(entityId);
  if (found) return found;
  const created = await db.createEntity(name, entityId, "lock", "open");
  console.log(`[dev-seed] door: ${entityId}`);
  return created;
}
const frontDoor = await ensureDoor("Puerta principal", "lock.puerta_principal");
const backDoor = await ensureDoor("Puerta trasera", "lock.puerta_trasera");

// ── Sample guests ────────────────────────────────────────────────────────────
const existingNames = new Set((await db.listGuests()).map((g) => g.name));
let seededAnyGuest = false;

async function ensureGuest(name: string, relation: string, configure: (slug: string) => Promise<void>) {
  if (existingNames.has(name)) {
    console.log(`[dev-seed] guest already exists: ${name}`);
    return (await db.listGuests()).find((g) => g.name === name)!;
  }
  const guest = await db.createGuest({ name, relation });
  await configure(guest.slug);
  seededAnyGuest = true;
  console.log(`[dev-seed] guest: ${name} (${guest.slug})`);
  return guest;
}

const ana = await ensureGuest("Ana Ejemplo", "Familia", async (slug) => {
  await db.grantGuestEntity(slug, frontDoor.id);
  await db.grantGuestEntity(slug, backDoor.id);
});

const luisExpiry = computeGuestExpiry("24h", {});
const luis = await ensureGuest("Luis Ejemplo", "Visita", async (slug) => {
  await db.updateGuest(slug, {
    expiryPreset: "24h",
    expiresAt: luisExpiry.expiresAt,
    expiresLabel: luisExpiry.expiresLabel,
  } as any);
  await db.grantGuestEntity(slug, frontDoor.id);
});

const marta = await ensureGuest("Marta Ejemplo", "Limpieza", async (slug) => {
  await db.grantGuestEntity(slug, frontDoor.id);
  await db.setGuestActive(slug, false);
});

// ── A few activity rows (only with freshly seeded guests) ────────────────────
if (seededAnyGuest && (await db.getRecentLogs(1)).length === 0) {
  await db.logAccess({ entityId: frontDoor.entity_id, success: true, guestSlug: ana.slug, deviceLabel: "iPhone de prueba", ip: "127.0.0.1" });
  await db.logAccess({ entityId: frontDoor.entity_id, success: true, guestSlug: luis.slug, deviceLabel: "Chrome (Linux)", ip: "127.0.0.1" });
  await db.logAccess({ entityId: backDoor.entity_id, success: false, guestSlug: marta.slug, errorCode: "guest_inactive", deviceLabel: "iPhone de prueba", ip: "127.0.0.1" });
  console.log("[dev-seed] activity: 3 rows");
}

const { closeDb } = await import("@/db/connection");
await closeDb();

console.log("\n[dev-seed] done. Start dev and log in at http://localhost:8099/login");
console.log("[dev-seed] credentials: dev / Dev12345! (unless an account already existed)");
