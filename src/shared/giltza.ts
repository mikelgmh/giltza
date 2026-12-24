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
  /** Geolocation fix accuracy in meters (optional, sent by the guest page). */
  accuracy?: number | null;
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
  // Optional fix accuracy (meters). Lenient on purpose: unknown/garbage is
  // ignored (treated as "no accuracy claim"), never a hard error — older
  // clients simply don't send it.
  let accuracy: number | null | undefined;
  if (b.accuracy !== undefined && b.accuracy !== null) {
    const n = Number(b.accuracy);
    if (Number.isFinite(n) && n >= 0) accuracy = n;
  }
  return { ok: true, value: { slug, deviceKey, entity_id, lat, lng, accuracy } };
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

/**
 * B06: map a failed HA action to a FINE audit code, persisted verbatim in
 * access_log.error_code. The guest never sees this detail (open.ts answers
 * with a generic message) — these codes are for the server log / Activity:
 *   ha_unauthorized  401 (invalid/expired token)
 *   ha_forbidden     403
 *   ha_not_found     404 (entity/service unknown to HA)
 *   ha_bad_request   400 (invalid service call, e.g. bad service/data)
 *   ha_timeout       abort/timeout while calling
 *   ha_unreachable   network failure / no HA URL configured
 *   ha_error         any other HTTP failure (5xx…)
 * Success stays "ok" here; B05 refines the persisted code by verification.
 */
export function haActionCode(result: { success: boolean; error?: string; timedOut?: boolean }): string {
  if (result.success) return "ok";
  const msg = result.error ?? "";
  if (result.timedOut || /timed out|timeout/i.test(msg)) return "ha_timeout";
  const http = /^HTTP (\d{3})\b/.exec(msg);
  if (http) {
    switch (Number(http[1])) {
      case 401:
        return "ha_unauthorized";
      case 403:
        return "ha_forbidden";
      case 404:
        return "ha_not_found";
      case 400:
        return "ha_bad_request";
      default:
        return "ha_error";
    }
  }
  if (msg.startsWith("Fetch error") || msg.includes("HA_URL")) return "ha_unreachable";
  return "ha_error";
}

// ── Misc ──

export const openRateLimiter = createRateLimiter(5, 60_000);

/** Socket peers we expect to be a reverse proxy (comma-separated IPs).
 *
 * Precedence: `TRUSTED_PROXIES` env wins when set (instant, no restart);
 * otherwise the value saved in Ajustes / wizard (DB `trusted_proxies`,
 * applied instantly on save). Add-on users cannot set env vars, so the
 * app settings are their only knob — nothing lives in config.yaml.
 */
function parseTrustedProxies(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .map((s) => (s.startsWith("::ffff:") ? s.slice("::ffff:".length) : s)),
  );
}

function staticTrustedProxies(): Set<string> {
  // Leído en cada llamada (no cacheado al importar): barato y respeta
  // cambios de process.env en tests y despliegues.
  return parseTrustedProxies(process.env.TRUSTED_PROXIES ?? "");
}

let dbTrustedProxies: Set<string> | null = null;
let refreshingTrustedProxies: Promise<void> | null = null;

/** Reload the DB-backed set (called after every setup save). */
export async function refreshTrustedProxies(): Promise<void> {
  try {
    const { getConfig } = await import("@/db/config");
    const v = await getConfig("trusted_proxies");
    dbTrustedProxies = parseTrustedProxies(v ?? "");
  } catch {
    /* keep the previous set; a later request retries. */
  }
}

/** Ensure the DB set is loaded at least once (no-op afterwards). */
export function ensureTrustedProxies(): Promise<void> {
  if (dbTrustedProxies) return Promise.resolve();
  if (!refreshingTrustedProxies) {
    refreshingTrustedProxies = refreshTrustedProxies().finally(() => {
      refreshingTrustedProxies = null;
    });
  }
  return refreshingTrustedProxies;
}

function trustedProxies(): Set<string> {
  const env = staticTrustedProxies();
  if (env.size > 0) return env;
  return dbTrustedProxies ?? new Set<string>();
}

// ── Observed reverse-proxy candidates (suggestion only, never auto-trusted) ──

interface ObservedPeer {
  count: number;
  lastSeen: number;
}

const MAX_OBSERVED_PEERS = 20;
const observedPeers = new Map<string, ObservedPeer>();

/**
 * Record a socket peer that *claims* to be a proxy (it sent
 * `X-Forwarded-For` / `X-Real-Ip`) without being trusted yet.
 *
 * This is only a hint for the Ajustes/wizard UI ("did you mean this IP?"):
 * trusting happens exclusively when the operator saves it explicitly.
 * Recording attacker-controlled headers as trusted would open spoofing, so
 * this map is never consulted by `getClientIp` itself.
 */
function recordProxyCandidate(peer: string): void {
  const prev = observedPeers.get(peer);
  if (prev) {
    prev.count += 1;
    prev.lastSeen = Date.now();
    return;
  }
  if (observedPeers.size >= MAX_OBSERVED_PEERS) {
    let oldestKey: string | null = null;
    let oldestSeen = Infinity;
    for (const [k, v] of observedPeers) {
      if (v.lastSeen < oldestSeen) {
        oldestSeen = v.lastSeen;
        oldestKey = k;
      }
    }
    if (oldestKey) observedPeers.delete(oldestKey);
  }
  observedPeers.set(peer, { count: 1, lastSeen: Date.now() });
}

/** Most-frequent untrusted peer seen with forwarding headers, if any. */
export function getSuggestedProxy(): string | null {
  let best: string | null = null;
  let bestCount = 0;
  let bestSeen = 0;
  for (const [peer, v] of observedPeers) {
    if (trustedProxies().has(peer)) continue;
    if (v.count > bestCount || (v.count === bestCount && v.lastSeen > bestSeen)) {
      best = peer;
      bestCount = v.count;
      bestSeen = v.lastSeen;
    }
  }
  return best;
}

/** Test hook: clear the in-memory candidate map. */
export function resetObservedProxies(): void {
  observedPeers.clear();
}

function normalizeIp(ip: string): string {
  return ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
}

/**
 * Best-effort client IP for rate limiting / audit logs.
 *
 * `X-Forwarded-For` / `X-Real-Ip` are only honoured when they arrive via a
 * trusted path: the socket peer (`clientAddress`, provided by the Astro
 * adapter) is a loopback address (same-host proxy, the documented setup) or
 * is listed in `TRUSTED_PROXIES`. Otherwise the socket peer itself is the
 * client — an attacker reaching us directly cannot rotate buckets by forging
 * headers. When no socket peer is available (tests, direct `bun run`), the
 * headers are used as before.
 *
 * Side effect: an *untrusted* peer that sends forwarding headers is recorded
 * as a proxy candidate (`getSuggestedProxy`) so Ajustes/wizard can suggest
 * it to the operator. Candidates are never trusted automatically.
 */
export function getClientIp(request: Request, clientAddress?: string | null): string {
  const socket = (clientAddress ?? "").trim();
  if (socket && socket !== "unknown") {
    const peer = normalizeIp(socket);
    const loopback = peer === "127.0.0.1" || peer === "::1" || peer === "localhost";
    if (!loopback && !trustedProxies().has(peer)) {
      // Untrusted direct peer: it IS the client for rate-limit/logs. But when
      // it also sends forwarding headers it is probably a reverse proxy the
      // operator forgot to list — remember it as a *suggestion* (never trust).
      const claimsForwarded =
        (request.headers.get("x-forwarded-for") ?? "").trim() !== "" ||
        (request.headers.get("x-real-ip") ?? "").trim() !== "";
      if (claimsForwarded) recordProxyCandidate(peer);
      return peer;
    }
    // Trusted proxy path: first X-Forwarded-For entry, else the peer.
  }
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

// ── Public health (GET /api/giltza/health, no auth) ──

export interface HealthChecks {
  externalUrlConfigured: boolean;
  https: boolean;
}

export interface HealthPayload {
  ok: true;
  app: "giltza";
  version: string;
  externalUrl: string | null;
  checks: HealthChecks;
}

/** True for https: URLs (case-insensitive, whitespace-tolerant). */
export function isHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Pure builder for the public health payload. Only exposes the app name,
 * the version string and the (non-secret) public URL plus two derived
 * booleans. Never include tokens, hashes or config values here.
 */
export function buildHealthPayload(externalUrl: string, version: string): HealthPayload {
  const normalized = externalUrl.trim().replace(/\/+$/, "");
  const configured = normalized !== "";
  return {
    ok: true,
    app: "giltza",
    version,
    externalUrl: configured ? normalized : null,
    checks: {
      externalUrlConfigured: configured,
      https: configured && isHttpsUrl(normalized),
    },
  };
}
