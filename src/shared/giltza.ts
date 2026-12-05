import { HA_URL, HA_TOKEN, IS_ADDON } from "@/env";
import { createRateLimiter } from "./rate-limit";

// ── Expiry presets (server-side calculation for POST /api/giltza/guests) ──

export type ExpiryPreset = "24h" | "today22" | "7d" | "permanent" | "custom";

export interface GuestExpiry {
  expiresAt: string | null;
  expiresLabel: string;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** DB datetime format: "YYYY-MM-DD HH:MM:SS" (same as sqlite datetime('now')). */
export function formatDbDatetime(d: Date): string {
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function parseDbDatetime(value: string): Date | null {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function computeGuestExpiry(
  preset: ExpiryPreset,
  opts: { expiresAt?: string | null; now?: Date } = {},
): GuestExpiry {
  const now = opts.now ?? new Date();
  switch (preset) {
    case "24h": {
      const exp = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      return { expiresAt: formatDbDatetime(exp), expiresLabel: "En 24 horas" };
    }
    case "today22": {
      const target = new Date(now);
      target.setHours(22, 0, 0, 0);
      if (target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 1);
      }
      const sameDay = target.toDateString() === now.toDateString();
      return {
        expiresAt: formatDbDatetime(target),
        expiresLabel: sameDay ? "Hoy hasta las 22:00" : "Mañana hasta las 22:00",
      };
    }
    case "7d": {
      const exp = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      return { expiresAt: formatDbDatetime(exp), expiresLabel: "En 7 días" };
    }
    case "permanent":
      return { expiresAt: null, expiresLabel: "Permanente" };
    case "custom": {
      if (!opts.expiresAt || typeof opts.expiresAt !== "string") {
        throw new Error("expiresAt required for custom preset");
      }
      const parsed = parseDbDatetime(opts.expiresAt);
      if (!parsed) throw new Error("expiresAt is not a valid datetime");
      return { expiresAt: formatDbDatetime(parsed), expiresLabel: "Personalizado" };
    }
    default:
      throw new Error(`Unknown expiry preset: ${String(preset)}`);
  }
}

// ── POST /api/giltza/open body validation ──

export interface OpenBody {
  slug: string;
  deviceKey: string;
  entity_id: string;
  lat?: number | null;
  lng?: number | null;
}

export function validateOpenBody(
  body: unknown,
): { ok: true; value: OpenBody } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid JSON body" };
  }
  const b = body as Record<string, unknown>;
  const slug = typeof b.slug === "string" ? b.slug.trim() : "";
  const deviceKey =
    typeof b.deviceKey === "string" && b.deviceKey
      ? b.deviceKey
      : typeof b.device_key === "string"
        ? b.device_key
        : "";
  const entity_id = typeof b.entity_id === "string" ? b.entity_id.trim() : "";
  if (!slug) return { ok: false, error: "slug required" };
  if (!deviceKey) return { ok: false, error: "deviceKey required" };
  if (!entity_id) return { ok: false, error: "entity_id required" };
  let lat: number | null | undefined;
  let lng: number | null | undefined;
  if (b.lat !== undefined && b.lat !== null) {
    lat = Number(b.lat);
    if (!Number.isFinite(lat)) return { ok: false, error: "lat invalid" };
  }
  if (b.lng !== undefined && b.lng !== null) {
    lng = Number(b.lng);
    if (!Number.isFinite(lng)) return { ok: false, error: "lng invalid" };
  }
  return { ok: true, value: { slug, deviceKey, entity_id, lat, lng } };
}

// ── Guest expiry scan (used by the cron; schedules are evaluated per-request) ──

export interface ExpirableGuest {
  slug: string;
  active: unknown;
  expiresAt?: string | null;
  expires_at?: string | null;
}

/** Pure: slugs of active guests whose expires_at is past `now`. */
export function findExpiredGuestSlugs(guests: ExpirableGuest[], now: Date = new Date()): string[] {
  const out: string[] = [];
  for (const g of guests) {
    if (!g.active) continue;
    const raw = g.expiresAt ?? g.expires_at ?? null;
    if (!raw) continue;
    const exp = parseDbDatetime(raw);
    if (exp && now > exp) out.push(g.slug);
  }
  return out;
}

/** Deactivate guests expired by expires_at (never deletes). Returns deactivated slugs. */
export async function expireExpiredGuests(now: Date = new Date()): Promise<string[]> {
  const { listGuests, setGuestActive } = await import("@/db/guests");
  const guests = await listGuests();
  const slugs = findExpiredGuestSlugs(guests, now);
  for (const slug of slugs) {
    await setGuestActive(slug, false);
  }
  return slugs;
}

// ── HA access (DB config overrides env; add-on mode is supervisor-managed) ──

export interface HaCreds {
  url: string;
  token: string;
  managedByAddon: boolean;
}

export async function resolveHaConfig(): Promise<HaCreds> {
  try {
    const { getEffectiveConfig } = await import("./setup");
    const eff = await getEffectiveConfig();
    return { url: eff.haUrl, token: eff.haToken, managedByAddon: eff.managedByAddon };
  } catch {
    // DB unavailable (e.g. unit tests): fall back to env
    return { url: HA_URL, token: HA_TOKEN, managedByAddon: IS_ADDON };
  }
}

export interface HaStateEntry {
  entity_id: string;
  state: string;
  friendly_name: string | null;
}

export async function fetchHaStates(url: string, token: string): Promise<HaStateEntry[] | null> {
  if (!url) return null;
  try {
    const res = await fetch(`${url}/api/states`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const states = (await res.json()) as any[];
    return states.map((s) => ({
      entity_id: String(s.entity_id ?? ""),
      state: String(s.state ?? "unknown"),
      friendly_name: (s.attributes?.friendly_name as string | undefined) ?? null,
    }));
  } catch {
    return null;
  }
}

export async function fetchHaVersion(url: string, token: string): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(`${url}/api/config`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const cfg = (await res.json()) as any;
    return typeof cfg.version === "string" ? cfg.version : null;
  } catch {
    return null;
  }
}

export async function callHaAction(
  url: string,
  token: string,
  entityId: string,
  domain: string,
  service: string,
  timeoutMs = 30_000,
): Promise<{ success: boolean; error?: string; timedOut?: boolean }> {
  if (!url) return { success: false, error: "HA_URL is not set" };
  try {
    const res = await fetch(`${url}/api/services/${domain}/${service}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ entity_id: entityId }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return { success: true };
    const body = await res.text().catch(() => "");
    return { success: false, error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
  } catch (e) {
    const msg = (e as Error)?.message || String(e);
    const timedOut = /timed out|timeout|aborted/i.test(msg);
    return { success: false, error: `Fetch error: ${msg}`, timedOut };
  }
}

/** Map a failed HA action to a stable API error code. */
export function haActionCode(result: { success: boolean; error?: string; timedOut?: boolean }): string {
  if (result.success) return "ok";
  const msg = result.error ?? "";
  if (result.timedOut || /timed out|timeout/i.test(msg)) return "ha_timeout";
  if (msg.startsWith("Fetch error") || msg.includes("HA_URL")) return "ha_unreachable";
  return "ha_error";
}

// ── Misc ──

export const openRateLimiter = createRateLimiter(5, 60_000);

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip") ?? "unknown";
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
