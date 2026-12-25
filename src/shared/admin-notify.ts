import { getConfig, setConfig, listGuests } from "@/db";
import { resolveHaConfig } from "./giltza";
import { notifyHaService, NOTIFY_TIMEOUT_MS } from "./ha-client";

/**
 * B08: admin notifications via HA, reusing the EFFECTIVE credentials
 * (resolveHaConfig: explicit env > DB, giltza.ts) through the unified
 * client (ha-client.ts). No new secret, no new UI.
 *
 * Default service (declared constant): notify.persistent_notification.
 * Override via the EXISTING config store keys `notify_domain` /
 * `notify_service` (settable by the operator in DB/config, no UI added).
 *
 * Anti-spam, two mechanisms:
 *  1. In-process dedupe window keyed by a deterministic event key
 *     (event + guest slug + entity + motive code): the same event inside
 *     NOTIFY_DEDUPE_WINDOW_MS sends at most once. The key is recorded on
 *     ATTEMPT, so a burst against a down HA still does not retry-storm.
 *  2. Expiry-soon uses a PERSISTED marker in the existing config table
 *     (`notify_expiry_warned:<slug>` = the expires_at it warned for), so
 *     the 60s cron never re-warns for the same expiry — across restarts
 *     too. No schema change was needed.
 *
 * Every entry point swallows all failures: a notification that fails or
 * times out (NOTIFY_TIMEOUT_MS cap) never impedes or invalidates opening.
 */

/** Default HA notify service (override via notify_domain/notify_service config). */
export const NOTIFY_DEFAULT_SERVICE = { domain: "notify", service: "persistent_notification" } as const;

/** Same event inside this window is notified at most once (per process). */
export const NOTIFY_DEDUPE_WINDOW_MS = 10 * 60_000;

/** "Expiring soon" window: warn once when expiry is within the next 24h. */
export const EXPIRY_SOON_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Exact B01/B06 failure codes that raise an admin notification. Deliberately
 * NOT included (guest-side noise, already visible to the guest): outside_area,
 * outside_schedule, guest_expired, guest_inactive, entity_not_granted,
 * not_found, guest_not_found, rate/body validation failures.
 */
export const NOTIFY_FAILURE_CODES: ReadonlySet<string> = new Set([
  "device_not_registered", // captured link used on another device (security)
  "entity_exhausted", // limit hit
  "ha_token_missing",
  "ha_unauthorized",
  "ha_forbidden",
  "ha_not_found",
  "ha_bad_request",
  "ha_timeout",
  "ha_unreachable",
  "ha_error",
]);

const recentByKey = new Map<string, number>();

/** Test hook: forget in-process dedupe state between scenarios. */
export function resetNotifyDedupeForTests(): void {
  recentByKey.clear();
}

async function resolveNotifyTarget(): Promise<{ domain: string; service: string }> {
  try {
    const domain = (await getConfig("notify_domain"))?.trim();
    const service = (await getConfig("notify_service"))?.trim();
    if (domain && service) return { domain, service };
  } catch {
    /* fall through to the declared default */
  }
  return { domain: NOTIFY_DEFAULT_SERVICE.domain, service: NOTIFY_DEFAULT_SERVICE.service };
}

/**
 * Send one notification (deduped by `dedupeKey`). Returns true only when HA
 * accepted it. Never throws.
 */
export async function notifyAdmin(title: string, message: string, dedupeKey: string): Promise<boolean> {
  try {
    const now = Date.now();
    const last = recentByKey.get(dedupeKey);
    if (last !== undefined && now - last < NOTIFY_DEDUPE_WINDOW_MS) return false;
    recentByKey.set(dedupeKey, now); // record on attempt (anti-storm)
    const { url, token } = await resolveHaConfig();
    if (!url || !token) return false;
    const target = await resolveNotifyTarget();
    return await notifyHaService(url, token, target.domain, target.service, { title, message }, NOTIFY_TIMEOUT_MS);
  } catch {
    return false;
  }
}

export interface OpenNotifyInfo {
  slug: string;
  entityId: string;
  success: boolean;
  /** Persisted audit code (ok_verified / ok_unverified / ha_* / motive). */
  code: string;
  verified?: boolean;
  deviceLabel?: string | null;
}

/**
 * Notify about an open attempt: successes always (with the B05 verification
 * result when present), failures only for NOTIFY_FAILURE_CODES.
 */
export async function notifyOpenResult(info: OpenNotifyInfo): Promise<boolean> {
  try {
    if (info.success) {
      const how = info.verified ? "verified" : "accepted (not verified)";
      const who = info.deviceLabel ? ` · ${info.deviceLabel}` : "";
      return await notifyAdmin(
        "Giltza: puerta abierta",
        `${info.entityId} · ${how}${who} · enlace ${info.slug}`,
        `open-ok:${info.slug}:${info.entityId}`,
      );
    }
    if (!NOTIFY_FAILURE_CODES.has(info.code)) return false;
    const who = info.deviceLabel ? ` · ${info.deviceLabel}` : "";
    return await notifyAdmin(
      "Giltza: apertura fallida",
      `${info.entityId} · ${info.code}${who} · enlace ${info.slug}`,
      `open-fail:${info.slug}:${info.entityId}:${info.code}`,
    );
  } catch {
    return false;
  }
}

/** First device bound to a guest link (fires once: only on the 0->1 bind). */
export async function notifyFirstDeviceBind(slug: string): Promise<boolean> {
  return notifyAdmin("Giltza: dispositivo vinculado", `Primer dispositivo vinculado al enlace ${slug}`, `bind:${slug}`);
}

function parseDbDatetime(value: string): Date | null {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * B08 expiry-soon pass (called from the 60s cron). Warns once per guest per
 * expires_at value when expiry is within EXPIRY_SOON_WINDOW_MS; the marker
 * persists in config, so later passes (and restarts) stay silent. The
 * marker is written only after HA accepts the notification, so a transient
 * HA outage retries on the next pass instead of losing the warning.
 * Returns how many notifications were sent. Never throws.
 */
export async function notifyExpiringSoon(now: Date = new Date()): Promise<number> {
  let sent = 0;
  try {
    const guests = await listGuests();
    for (const g of guests) {
      if (!g.active || !g.expiresAt) continue;
      const exp = parseDbDatetime(g.expiresAt);
      if (!exp) continue;
      const ms = exp.getTime() - now.getTime();
      if (ms <= 0 || ms > EXPIRY_SOON_WINDOW_MS) continue;
      const markerKey = `notify_expiry_warned:${g.slug}`;
      let marker: string | null = null;
      try {
        marker = await getConfig(markerKey);
      } catch {}
      if (marker === g.expiresAt) continue;
      const ok = await notifyAdmin(
        "Giltza: enlace próximo a caducar",
        `${g.name} (${g.slug}) caduca el ${g.expiresAt}`,
        `expiry:${g.slug}:${g.expiresAt}`,
      );
      if (ok) {
        sent++;
        try {
          await setConfig(markerKey, g.expiresAt);
        } catch {}
      }
    }
  } catch {
    /* notifications are best-effort by contract */
  }
  return sent;
}
