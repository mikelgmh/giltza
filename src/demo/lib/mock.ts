// Hand-rolled demo fetch interceptor (no MSW, no runtime deps).
//
// Wraps window.fetch and answers every /api/giltza/**, /api/v1/** and /mcp
// call from the in-browser demo store with real Response objects carrying
// the x-giltza-demo-mock: 1 header. Map tiles/styles pass through; the
// photon geocoder is answered locally with empty features; anything else
// off-origin is blocked with a JSON error instead of escaping the demo.

import type { DemoStore } from "./store";
import { isValidAdminTheme, normalizeAdminTheme } from "@/shared/admin-theme";
import {
  APP_VERSION,
  appendActivity,
  accessPayload,
  buildActivityRows,
  devicesWithState,
  deriveGuestAccessStatus,
  effectiveUses,
  fmtDb,
  fmtDbUtc,
  fmtDay,
  guestBinds,
  guestEntitiesInfo,
  guestHasGeo,
  guestMeta,
  guestRow,
  grantRemaining,
  defaultDemoSmtp,
  healthPayload,
  isDemoAdmin,
  isDeviceBound,
  isGuestValid,
  loadStore,
  DEMO_DEFAULT_NOTIFY_SERVICE,
  parseDbLocal,
  parseDbUtc,
  validateDemoApprovalNotifyServices,
  saveStore,
  setDemoAdmin,
  statusPayload,
} from "./store";
import { demoOpenapiSpec } from "./openapi";
import { isPublicWebUrl } from "../../web/lib/public-health";

const MOCK_HEADER = "x-giltza-demo-mock";
const PASS_HOSTS = new Set(["basemaps.cartocdn.com", "demotiles.maplibre.org"]);
const BIND_WINDOW_RELAXED_MS = 30 * 86_400_000;

type Store = DemoStore;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function jsonRes(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", [MOCK_HEADER]: "1", ...extra },
  });
}

function errRes(error: string, code: string, status: number, extraBody: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}): Response {
  return jsonRes({ error, code, ...extraBody }, status, extraHeaders);
}

const forbidden = () => errRes("Forbidden", "forbidden", 403);
const invalidBody = (field?: string) =>
  errRes("Invalid JSON body", "invalid_body", 400, field ? { field } : {});
const guestNotFound = () => errRes("Guest not found", "guest_not_found", 404);

interface Ctx {
  store: Store;
  method: string;
  query: URLSearchParams;
  body: any;
  bodyOk: boolean;
  headers: Headers;
  slug: string;
}

function needAdmin(ctx: Ctx): Response | null {
  return isDemoAdmin() ? null : forbidden();
}

function findGuest(store: Store, slug: string) {
  return store.guests.find((g) => g.slug === slug) ?? null;
}

function parseUa(ua: string): { browser: string | null; os: string | null } {
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : null;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : null;
  return { browser, os };
}

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Demo-only sync token hash (mirrors production SHA-256 storage shape). */
function demoHashToken(token: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < token.length; i++) {
    const ch = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

function demoApprovalBase(): string {
  try {
    return `${window.location.origin}/giltza`;
  } catch {
    return "https://mikelgmh.github.io/giltza";
  }
}

/** Resolve a demo approval token to its (request, device) binding. */
function resolveDemoApprovalToken(store: Store, rec: Store["openRequests"][number], presented: string, service: string): string | null {
  if (!presented) return null;
  const rows = rec.approvalTokens ?? [];
  if (service) {
    const row = rows.find((r) => r.service === service);
    return row && demoHashToken(presented) === row.tokenHash ? row.service : null;
  }
  const row = rows.find((r) => demoHashToken(presented) === r.tokenHash);
  return row?.service ?? null;
}

function generateSlug(name: string): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "invitado";
  return `${base}-${randomHex(16)}`;
}

const RESERVED_SLUGS = new Set([
  "api", "login", "docs", "mcp", "guest", "admin", "new", "edit", "setup",
  "settings", "ajustes", "accesos", "dispositivos", "actividad", "datos", "inicio",
]);

function validateCustomSlug(raw: unknown): { ok: true; slug: string } | { ok: false; error: string; code: string } {
  const slug = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/.test(slug) || slug.length > 50) {
    return { ok: false, error: "Invalid slug (16-50 chars: lowercase letters, digits and hyphens, starting and ending with a letter or digit)", code: "invalid_slug" };
  }
  if (RESERVED_SLUGS.has(slug)) return { ok: false, error: "That slug is reserved", code: "invalid_slug" };
  if (slug.length < 16) {
    return { ok: false, error: "Custom slug too short: use 16-50 characters with letters and digits (a short or predictable link can be guessed), or leave it empty for the generated link", code: "invalid_slug" };
  }
  if (!/[a-z]/.test(slug) || !/[0-9]/.test(slug)) {
    return { ok: false, error: "Custom slug must mix letters and digits (16-50 chars): a guessable link can be opened by anyone who finds it, or leave it empty for the generated link", code: "invalid_slug" };
  }
  return { ok: true, slug };
}

function strongPassword(pw: unknown): boolean {
  return (
    typeof pw === "string" &&
    pw.length >= 8 &&
    pw.length <= 128 &&
    /[a-z]/.test(pw) &&
    /[A-Z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    /[^A-Za-z0-9]/.test(pw)
  );
}

function validGeo(lat: number, lng: number, r: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(r) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && r >= 10 && r <= 5000;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function computeExpiry(preset: string, expiresAt: unknown): { expiresAt: string | null; expiresLabel: string } | { error: string } {
  const now = new Date();
  switch (preset) {
    case "24h":
      return { expiresAt: fmtDb(new Date(now.getTime() + 86_400_000)), expiresLabel: "En 24 horas" };
    case "today22": {
      const t = new Date(now);
      t.setHours(22, 0, 0, 0);
      if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
      const sameDay = t.toDateString() === now.toDateString();
      return { expiresAt: fmtDb(t), expiresLabel: sameDay ? "Hoy hasta las 22:00" : "Mañana hasta las 22:00" };
    }
    case "7d":
      return { expiresAt: fmtDb(new Date(now.getTime() + 7 * 86_400_000)), expiresLabel: "En 7 días" };
    case "permanent":
      return { expiresAt: null, expiresLabel: "Permanente" };
    case "custom": {
      if (typeof expiresAt !== "string" || !expiresAt) return { error: "expiresAt required for custom preset" };
      const parsed = parseDbLocal(expiresAt);
      if (!parsed) return { error: "expiresAt is not a valid datetime" };
      return { expiresAt: fmtDb(parsed), expiresLabel: "Personalizado" };
    }
    default:
      return { error: `Unknown expiry preset: ${preset}` };
  }
}

function validateSchedule(schedule: any): boolean {
  if (!schedule || typeof schedule !== "object") return false;
  const timeRe = /^([0-9]|[01][0-9]|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  switch (schedule.mode) {
    case "once":
      return (
        dateRe.test(schedule.startDate ?? "") &&
        timeRe.test(schedule.startTime ?? "") &&
        (schedule.endDate == null || dateRe.test(schedule.endDate)) &&
        (schedule.endTime == null || timeRe.test(schedule.endTime))
      );
    case "daily":
    case "weekdays":
      return timeRe.test(schedule.startTime ?? "") && timeRe.test(schedule.endTime ?? "");
    case "custom":
      return timeRe.test(schedule.startTime ?? "") && timeRe.test(schedule.endTime ?? "") && Array.isArray(schedule.days) && schedule.days.length > 0 && schedule.days.every((d: any) => Number.isInteger(d) && d >= 0 && d <= 6);
    default:
      return false;
  }
}

function expectedStateAfter(domain: string, service: string): string | null {
  switch (domain) {
    case "lock":
      if (service === "lock") return "locked";
      if (service === "unlock" || service === "open") return "unlocked";
      return null;
    case "cover":
      if (service === "open_cover" || service === "open") return "open";
      if (service === "close_cover" || service === "close") return "closed";
      return null;
    case "switch":
    case "input_boolean":
      if (service === "turn_on") return "on";
      if (service === "turn_off") return "off";
      return null;
    case "valve":
      if (service === "open") return "open";
      if (service === "close") return "closed";
      return null;
    default:
      return null;
  }
}

// ── core guest operations (shared by admin + v1 surfaces) ──

type CoreFail = { ok: false; status: number; error: string; code: string };
type CoreOk<T> = { ok: true; status: number; body: T };
type Core<T> = CoreOk<T> | CoreFail;
const fail = (status: number, error: string, code: string): CoreFail => ({ ok: false, status, error, code });

function createGuestCore(store: Store, body: any): Core<any> {
  // `emailLocale` (the creator's active UI locale) is accepted for contract
  // parity and ignored here: the demo sends no mail, never persists it on
  // the guest, and production falls back to Spanish when absent/unsupported.
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return fail(400, "name required", "invalid_body");
  const relation = typeof body?.relation === "string" && body.relation.trim() ? body.relation.trim() : "Visita";
  const presets = ["24h", "today22", "7d", "permanent", "custom"];
  const preset = presets.includes(body?.expiryPreset) ? body.expiryPreset : "permanent";
  const expiry = computeExpiry(preset, body?.expiresAt);
  if ("error" in expiry) return fail(400, expiry.error, "invalid_body");
  const schedule = body?.schedule ?? null;
  if (schedule !== null && !validateSchedule(schedule)) return fail(400, "Invalid schedule", "invalid_schedule");
  const entityIds: number[] = Array.isArray(body?.entityIds) ? body.entityIds : [];
  for (const id of entityIds) {
    if (!Number.isInteger(id)) return fail(400, "entityIds must be integer ids", "invalid_body");
    if (!store.entities.some((e) => e.id === id)) return fail(400, `Entity ${id} not found`, "not_found");
  }
  const limits: Record<number, number | null> = {};
  if (body?.entityLimits !== undefined && body.entityLimits !== null) {
    if (typeof body.entityLimits !== "object" || Array.isArray(body.entityLimits)) return fail(400, "entityLimits must map entity ids to integer >= 1 or null", "invalid_body");
    for (const [k, v] of Object.entries(body.entityLimits)) {
      const id = Number(k);
      if (!/^\d+$/.test(k) || (v !== null && (!Number.isInteger(v) || (v as number) < 1))) return fail(400, "entityLimits must map entity ids to integer >= 1 or null", "invalid_body");
      if (!entityIds.includes(id)) return fail(400, `entityLimits id ${id} is not granted`, "invalid_body");
      limits[id] = v as number | null;
    }
  }
  const resets: Record<number, string | null> = {};
  if (body?.entityResets !== undefined && body.entityResets !== null) {
    if (typeof body.entityResets !== "object" || Array.isArray(body.entityResets)) return fail(400, "entityResets must map entity ids to daily, weekly or null", "invalid_body");
    for (const [k, v] of Object.entries(body.entityResets)) {
      const id = Number(k);
      if (!entityIds.includes(id)) return fail(400, `entityResets id ${id} is not granted`, "invalid_body");
      resets[id] = v as string | null;
    }
  }
  const requireApproval = body?.requireApproval === true;
  let approvalNotifyServices: string[] = [];
  const approvalNotifyInput =
    body?.approvalNotifyServices !== undefined ? body.approvalNotifyServices : body?.approvalNotifyService;
  if (requireApproval && approvalNotifyInput !== undefined && approvalNotifyInput !== null) {
    const checked = validateDemoApprovalNotifyServices(approvalNotifyInput);
    if (!checked.ok) return fail(400, checked.error, "invalid_body");
    approvalNotifyServices = checked.list;
  }
  const requirePasskey = body?.requirePasskey === true;
  if (requirePasskey) return fail(400, "Passkeys require an https public URL with a domain (not an IP or plain http)", "passkey_not_configured");
  const allowMulti = body?.allowMultiDevice === true;
  let password: string | null = null;
  if (allowMulti) {
    if (!strongPassword(body?.password)) return fail(400, "password must be 8+ chars with upper, lower, number and symbol", "weak_password");
    password = body.password;
  }
  let geoLat: number | null = null;
  let geoLng: number | null = null;
  let geoRadiusM: number | null = null;
  if (body?.geoLat !== undefined || body?.geoLng !== undefined || body?.geoRadiusM !== undefined) {
    if (body?.geoLat == null || body?.geoLng == null || body?.geoRadiusM == null) return fail(400, "geo requires lat, lng and radius", "invalid_body");
    geoLat = Number(body.geoLat);
    geoLng = Number(body.geoLng);
    geoRadiusM = Number(body.geoRadiusM);
    if (!validGeo(geoLat, geoLng, geoRadiusM)) return fail(400, "invalid geo (lat -90..90, lng -180..180, radius 10..5000)", "invalid_body");
  }
  let slug: string | undefined;
  const rawCustom = body?.customSlug ?? body?.slug;
  if (rawCustom !== undefined && rawCustom !== null && String(rawCustom).trim() !== "") {
    const checked = validateCustomSlug(rawCustom);
    if (!checked.ok) return fail(400, checked.error, checked.code);
    if (findGuest(store, checked.slug)) return fail(409, "That link is already taken", "slug_taken");
    slug = checked.slug;
  }
  const nowDbUtc = fmtDbUtc(new Date());
  const guest: Store["guests"][number] = {
    slug: slug ?? generateSlug(name),
    name,
    email: typeof body?.email === "string" && body.email.trim() !== "" ? body.email.trim() : null,
    relation,
    expiresAt: expiry.expiresAt,
    expiresLabel: expiry.expiresLabel,
    expiryPreset: preset,
    schedule,
    active: 1,
    allowMultiDevice: allowMulti ? 1 : 0,
    requirePasskey: false,
    requirePasskeyToOpen: false,
    requireApproval,
    approvalNotifyServices,
    approvalNotifyService: approvalNotifyServices[0] ?? null,
    password,
    geoLat,
    geoLng,
    geoRadiusM,
    linkIssuedAt: nowDbUtc,
    createdAt: nowDbUtc,
    updatedAt: nowDbUtc,
    grants: entityIds.map((entityId) => ({
      entityId,
      maxUses: limits[entityId] ?? null,
      uses: 0,
      resetPolicy: resets[entityId] ?? null,
      usesResetAt: null,
    })),
    demoSeededBound: false,
  };
  store.guests.push(guest);
  saveStore(store);
  return {
    ok: true,
    status: 201,
    body: {
      ...guestRow(guest),
      valid: isGuestValid(guest),
      entities: guestEntitiesInfo(store, guest),
    },
  };
}

function patchActiveCore(store: Store, slug: string, body: any): Core<any> {
  if (typeof body?.active !== "boolean") return fail(400, "active (boolean) required", "invalid_body");
  const g = findGuest(store, slug);
  if (!g) return fail(404, "Guest not found", "guest_not_found");
  g.active = body.active ? 1 : 0;
  g.updatedAt = fmtDbUtc(new Date());
  saveStore(store);
  return { ok: true, status: 200, body: guestRow(g) };
}

function regenerateCore(store: Store, slug: string): Core<any> {
  const g = findGuest(store, slug);
  if (!g) return fail(404, "Guest not found", "guest_not_found");
  let next = generateSlug(g.name);
  while (findGuest(store, next)) next = generateSlug(g.name);
  // Bindings do not follow the new link (mirrors production rotation).
  store.boundDevices = store.boundDevices.filter((b) => b.guestSlug !== g.slug);
  g.slug = next;
  g.demoSeededBound = false;
  g.linkIssuedAt = fmtDbUtc(new Date());
  g.updatedAt = g.linkIssuedAt;
  saveStore(store);
  return { ok: true, status: 200, body: { ...guestRow(g), valid: isGuestValid(g), entities: guestEntitiesInfo(store, g) } };
}

function customLinkCore(store: Store, slug: string, raw: unknown): Core<any> {
  const checked = validateCustomSlug(raw);
  if (!checked.ok) return fail(400, checked.error, checked.code);
  const g = findGuest(store, slug);
  if (!g) return fail(404, "Guest not found", "guest_not_found");
  if (checked.slug === slug) return fail(400, "That is already the current link", "invalid_slug");
  if (findGuest(store, checked.slug)) return fail(409, "That link is already taken", "slug_taken");
  const old = g.slug;
  g.slug = checked.slug;
  store.boundDevices = store.boundDevices.filter((b) => b.guestSlug !== old);
  g.demoSeededBound = false;
  g.linkIssuedAt = fmtDbUtc(new Date());
  g.updatedAt = g.linkIssuedAt;
  saveStore(store);
  return { ok: true, status: 200, body: { ...guestRow(g), valid: isGuestValid(g), entities: guestEntitiesInfo(store, g) } };
}

function updateGuestCore(store: Store, slug: string, body: any): Core<any> {
  const g = findGuest(store, slug);
  if (!g) return fail(404, "Guest not found", "guest_not_found");
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "Invalid JSON body", "invalid_body");
  // Item 69 (mirror of the shared core): remember the pre-edit derived
  // status before any field mutates, so extending an expired access below
  // can reactivate it while a manual revoke ("revocado") stays off.
  const wasCaducado = deriveGuestAccessStatus(g) === "caducado";
  const has = (k: string) => body[k] !== undefined;
  // `emailLocale` alone does not count as an update (mirrors the shared
  // core): it only localizes the edited-invitation mail production sends.
  if (!["name", "email", "relation", "expiryPreset", "schedule", "entityIds", "entityLimits", "entityResets", "active", "allowMultiDevice", "requirePasskey", "requirePasskeyToOpen", "requireApproval", "approvalNotifyService", "approvalNotifyServices", "password"].some(has) && !(has("geoLat") || has("geoLng") || has("geoRadiusM"))) {
    return fail(400, "Nothing to update", "invalid_body");
  }
  if (has("requirePasskey") && body.requirePasskey === true) {
    return fail(400, "Passkeys require an https public URL with a domain (not an IP or plain http)", "passkey_not_configured");
  }
  if (has("name")) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return fail(400, "name must be a non-empty string", "invalid_body");
    g.name = name;
  }
  if (has("relation")) {
    if (typeof body.relation !== "string" || !body.relation.trim()) return fail(400, "relation must be a non-empty string", "invalid_body");
    g.relation = body.relation.trim();
  }
  if (has("email")) {
    if (body.email !== null && typeof body.email !== "string") return fail(400, "email must be a string or null", "invalid_body");
    g.email = typeof body.email === "string" && body.email.trim() !== "" ? body.email.trim() : null;
  }
  let preset = g.expiryPreset;
  if (has("expiryPreset")) {
    if (!["24h", "today22", "7d", "permanent", "custom"].includes(body.expiryPreset)) return fail(400, "Invalid expiryPreset", "invalid_body");
    const expiry = computeExpiry(body.expiryPreset, body?.expiresAt);
    if ("error" in expiry) return fail(400, expiry.error, "invalid_body");
    preset = body.expiryPreset;
    g.expiryPreset = preset;
    g.expiresAt = expiry.expiresAt;
    g.expiresLabel = expiry.expiresLabel;
    if (preset !== "custom") g.schedule = null;
  }
  if (has("schedule")) {
    if (body.schedule !== null && !validateSchedule(body.schedule)) return fail(400, "Invalid schedule", "invalid_schedule");
    g.schedule = preset === "custom" ? body.schedule : null;
  }
  if (has("entityIds")) {
    if (!Array.isArray(body.entityIds)) return fail(400, "entityIds must be an array of integer ids", "invalid_body");
    for (const id of body.entityIds) {
      if (!Number.isInteger(id)) return fail(400, "entityIds must be integer ids", "invalid_body");
      if (!store.entities.some((e) => e.id === id)) return fail(400, `Entity ${id} not found`, "not_found");
    }
  }
  const newLimits: Record<number, number | null> = {};
  if (has("entityLimits")) {
    if (typeof body.entityLimits !== "object" || Array.isArray(body.entityLimits)) return fail(400, "entityLimits must map entity ids to integer >= 1 or null", "invalid_body");
    for (const [k, v] of Object.entries(body.entityLimits)) {
      const id = Number(k);
      if (!/^\d+$/.test(k) || (v !== null && (!Number.isInteger(v) || (v as number) < 1))) return fail(400, "entityLimits must map entity ids to integer >= 1 or null", "invalid_body");
      const granted = has("entityIds") ? body.entityIds.includes(id) : g.grants.some((gr) => gr.entityId === id);
      if (!granted) return fail(400, `entityLimits id ${id} is not granted`, "invalid_body");
      newLimits[id] = v as number | null;
    }
  }
  const newResets: Record<number, string | null> = {};
  if (has("entityResets")) {
    if (typeof body.entityResets !== "object" || Array.isArray(body.entityResets)) return fail(400, "entityResets must map entity ids to daily, weekly or null", "invalid_body");
    for (const [k, v] of Object.entries(body.entityResets)) {
      const id = Number(k);
      const granted = has("entityIds") ? body.entityIds.includes(id) : g.grants.some((gr) => gr.entityId === id);
      if (!granted) return fail(400, `entityResets id ${id} is not granted`, "invalid_body");
      newResets[id] = v as string | null;
    }
  }
  if (has("entityIds")) {
    const ids = body.entityIds as number[];
    const oldById = new Map(g.grants.map((gr) => [gr.entityId, gr]));
    g.grants = ids.map((entityId) => {
      const old = oldById.get(entityId);
      return {
        entityId,
        maxUses: body.entityLimits ? (newLimits[entityId] ?? null) : (old?.maxUses ?? null),
        uses: old?.uses ?? 0,
        resetPolicy: body.entityResets ? (newResets[entityId] ?? old?.resetPolicy ?? null) : (old?.resetPolicy ?? null),
        usesResetAt: old?.usesResetAt ?? null,
      };
    });
  } else if (has("entityLimits") || has("entityResets")) {
    for (const gr of g.grants) {
      if (body.entityLimits && gr.entityId in newLimits) gr.maxUses = newLimits[gr.entityId] ?? null;
      if (body.entityResets && gr.entityId in newResets) gr.resetPolicy = newResets[gr.entityId] ?? null;
    }
  }
  if (has("requireApproval")) {
    if (typeof body.requireApproval !== "boolean") return fail(400, "requireApproval must be boolean", "invalid_body");
    g.requireApproval = body.requireApproval;
    if (!body.requireApproval) {
      g.approvalNotifyServices = [];
      g.approvalNotifyService = null;
    }
  }
  if (has("approvalNotifyService") || has("approvalNotifyServices")) {
    const input = has("approvalNotifyServices") ? body.approvalNotifyServices : body.approvalNotifyService;
    if (input === null || (typeof input === "string" && input.trim() === "") || (Array.isArray(input) && input.length === 0)) {
      g.approvalNotifyServices = [];
      g.approvalNotifyService = null;
    } else {
      const checked = validateDemoApprovalNotifyServices(input);
      if (!checked.ok) return fail(400, checked.error, "invalid_body");
      g.approvalNotifyServices = g.requireApproval ? checked.list : [];
      g.approvalNotifyService = g.approvalNotifyServices[0] ?? null;
    }
  }
  if (!g.requireApproval) {
    g.approvalNotifyServices = [];
    g.approvalNotifyService = null;
  }
  if (has("active")) {
    if (typeof body.active !== "boolean") return fail(400, "active (boolean) required", "invalid_body");
    g.active = body.active ? 1 : 0;
  } else if (wasCaducado && has("expiryPreset")) {
    // Item 69: the edit moved expiry back into the future (or cleared it)
    // and sent no explicit active — reactivate, as the shared core does.
    const nextExp = g.expiresAt ? parseDbLocal(g.expiresAt) : null;
    if (g.expiresAt === null || (nextExp && nextExp.getTime() > Date.now())) g.active = 1;
  }
  if (has("allowMultiDevice")) {
    if (typeof body.allowMultiDevice !== "boolean") return fail(400, "allowMultiDevice must be boolean", "invalid_body");
    g.allowMultiDevice = body.allowMultiDevice ? 1 : 0;
    if (!body.allowMultiDevice) g.password = null;
  }
  if (has("password") && typeof body.password === "string" && body.password !== "") {
    if (!strongPassword(body.password)) return fail(400, "password must be 8+ chars with upper, lower, number and symbol", "weak_password");
    g.password = body.password;
  }
  if (g.allowMultiDevice === 1 && !g.password) return fail(400, "password required when multi-device is enabled", "weak_password");
  if (has("geoLat") || has("geoLng") || has("geoRadiusM")) {
    const effLat = has("geoLat") ? body.geoLat : g.geoLat;
    const effLng = has("geoLng") ? body.geoLng : g.geoLng;
    const effR = has("geoRadiusM") ? body.geoRadiusM : g.geoRadiusM;
    const allNull = effLat == null && effLng == null && effR == null;
    const anyNull = effLat == null || effLng == null || effR == null;
    if (anyNull && !allNull) return fail(400, "geo requires lat, lng and radius", "invalid_body");
    if (allNull) {
      g.geoLat = null;
      g.geoLng = null;
      g.geoRadiusM = null;
    } else {
      const lat = Number(effLat);
      const lng = Number(effLng);
      const r = Number(effR);
      if (!validGeo(lat, lng, r)) return fail(400, "invalid geo (lat -90..90, lng -180..180, radius 10..5000)", "invalid_body");
      g.geoLat = lat;
      g.geoLng = lng;
      g.geoRadiusM = r;
    }
  }
  g.updatedAt = fmtDbUtc(new Date());
  saveStore(store);
  return {
    ok: true,
    status: 200,
    body: {
      ...guestRow(g),
      valid: isGuestValid(g),
      entities: guestEntitiesInfo(store, g),
    },
  };
}

function coreToResponse(r: Core<any>): Response {
  return r.ok ? jsonRes(r.body, r.status) : errRes(r.error, r.code, r.status);
}

// ── open ──

const openLocks = new Map<string, Promise<void>>();
async function withOpenLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = openLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  const tail = prev.then(() => mine);
  openLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (openLocks.get(key) === tail) openLocks.delete(key);
  }
}

function fingerprintOf(p: { slug: string; entityId: string; deviceKey: string; lat?: number | null; lng?: number | null; accuracy?: number | null; webauthnId?: string | null }): string {
  let h = 0;
  const s = JSON.stringify({ slug: p.slug, entityId: p.entityId, deviceKey: p.deviceKey, lat: p.lat ?? null, lng: p.lng ?? null, accuracy: p.accuracy ?? null, webauthnId: p.webauthnId ?? null });
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return `fp${h}`;
}

async function handleOpen(ctx: Ctx): Promise<Response> {
  const store = ctx.store;
  if (!ctx.bodyOk || !ctx.body || typeof ctx.body !== "object") return errRes("Invalid JSON body", "invalid_body", 400);
  const b = ctx.body;
  const slug = typeof b.slug === "string" ? b.slug.trim() : "";
  const deviceKey = typeof b.deviceKey === "string" && b.deviceKey ? b.deviceKey : typeof b.device_key === "string" ? b.device_key : "";
  const entityId = typeof b.entity_id === "string" ? b.entity_id.trim() : "";
  const webauthn = b.webauthn && typeof b.webauthn === "object" ? b.webauthn : null;
  if (!slug) return errRes("slug required", "invalid_body", 400);
  if (!deviceKey && !webauthn) return errRes("deviceKey required", "invalid_body", 400);
  if (!entityId) return errRes("entity_id required", "invalid_body", 400);
  const lat = b.lat !== undefined && b.lat !== null ? Number(b.lat) : null;
  const lng = b.lng !== undefined && b.lng !== null ? Number(b.lng) : null;
  const accuracy = b.accuracy !== undefined && b.accuracy !== null && Number.isFinite(Number(b.accuracy)) ? Number(b.accuracy) : null;

  const rawKey = ctx.headers.get("idempotency-key") ?? "";
  let idemKey: string | null = null;
  if (rawKey.trim() !== "") {
    const trimmed = rawKey.trim();
    if (trimmed.length > 128) return errRes("Idempotency-Key too long", "invalid_body", 400);
    idemKey = trimmed;
  }
  const fp = idemKey ? fingerprintOf({ slug, entityId, deviceKey, lat, lng, accuracy, webauthnId: webauthn && typeof webauthn.id === "string" ? webauthn.id : null }) : null;

  const finish = (res: Response) => res;
  return withOpenLock(`${slug}:${entityId}`, async () => {
    if (idemKey && fp) {
      const nowMs = Date.now();
      store.idempotency = store.idempotency.filter((r) => nowMs - r.createdAt <= 5 * 60_000);
      const existing = store.idempotency.find((r) => r.key === idemKey);
      if (existing) {
        if (existing.fingerprint !== fp) {
          return errRes("Idempotency-Key already used with a different payload", "idempotency_conflict", 409);
        }
        return new Response(existing.body, {
          status: existing.status,
          headers: { "Content-Type": "application/json", [MOCK_HEADER]: "1", "Idempotent-Replay": "true" },
        });
      }
    }
    const response = await executeOpen(ctx, { slug, deviceKey, entityId, lat, lng, accuracy });
    if (idemKey && fp) {
      store.idempotency.push({
        key: idemKey,
        fingerprint: fp,
        guestSlug: slug,
        entityId,
        status: response.status,
        body: await response.clone().text(),
        createdAt: Date.now(),
      });
      saveStore(store);
    }
    return finish(response);
  });
}

async function executeOpen(ctx: Ctx, p: { slug: string; deviceKey: string; entityId: string; lat: number | null; lng: number | null; accuracy: number | null }): Promise<Response> {
  const store = ctx.store;
  const ip = "203.0.113.10";
  const guest = findGuest(store, p.slug);
  const bound = guest ? guestBinds(store, guest.slug) : [];
  const matched = guest && p.deviceKey ? bound.find((x) => x.deviceKey === p.deviceKey) : undefined;
  const deviceLabel = matched?.label ?? (guest?.demoSeededBound ? (bound[0]?.label ?? null) : null);
  const failOpen = async (status: number, error: string, code: string) => {
    appendActivity(store, { guestSlug: p.slug, entityId: p.entityId, success: false, errorCode: code, deviceLabel, ip });
    saveStore(store);
    return errRes(error, code, status);
  };

  if (!guest) return failOpen(404, "Guest not found", "guest_not_found");
  if (guest.requireApproval) return failOpen(409, "This access requires administrator approval", "approval_required");
  if (!guest.active) return failOpen(403, "Access not valid", "guest_inactive");
  if (!isGuestValid(guest)) {
    const exp = guest.expiresAt ? parseDbLocal(guest.expiresAt) : null;
    if (exp && new Date() > exp) return failOpen(403, "Access not valid", "guest_expired");
    return failOpen(403, "Access not valid", "outside_schedule");
  }
  const grant = guest.grants.find((gr) => {
    const e = store.entities.find((x) => x.id === gr.entityId);
    return e?.entity_id === p.entityId;
  });
  if (!grant) return failOpen(403, "Entity not granted to this guest", "entity_not_granted");
  if (grantRemaining(grant) !== null && (grantRemaining(grant) ?? 0) <= 0) return failOpen(403, "Entity usage limit reached", "entity_exhausted");
  if (!isDeviceBound(store, guest, p.deviceKey)) return failOpen(403, "Device not registered", "device_not_registered");
  if (guestHasGeo(guest)) {
    if (p.lat === null || p.lng === null) return failOpen(403, "Location required", "outside_area");
    const radius = guest.geoRadiusM ?? 0;
    if (p.accuracy !== null && p.accuracy > Math.max(1000, 5 * radius)) return failOpen(403, "Location accuracy too low", "gps_inaccurate");
    const dist = haversineMeters(guest.geoLat!, guest.geoLng!, p.lat, p.lng);
    if (dist > radius) return failOpen(403, "Outside allowed area", "outside_area");
  }
  const entity = store.entities.find((e) => e.entity_id === p.entityId);
  if (!entity) return failOpen(404, "Entity not found", "not_found");

  // Simulated actuation latency (the real server waits on Home Assistant).
  await sleep(600 + Math.random() * 900);

  const expected = expectedStateAfter(entity.domain, entity.service);
  const prior = entity.state;
  let verified = false;
  if (expected) {
    entity.state = expected;
    verified = prior !== expected && prior !== "unknown" && prior !== "unavailable";
  }
  // Momentary domains (button.press) keep their state: accepted_unverified.
  grant.uses = effectiveUses(grant) + 1;
  grant.usesResetAt = fmtDay(new Date());
  appendActivity(store, {
    guestSlug: guest.slug,
    entityId: entity.entity_id,
    success: true,
    errorCode: verified ? "ok_verified" : "ok_unverified",
    deviceLabel,
    ip,
  });
  saveStore(store);
  return jsonRes({ success: true, verified, verification: verified ? "verified" : "accepted_unverified" }, 200);
}

// ── activity HTTP ──

function parseBound(raw: string | null, endOfDay: boolean): string | null | "invalid" {
  if (!raw) return null;
  const dateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (dateOnly) return endOfDay ? `${raw} 23:59:59` : `${raw} 00:00:00`;
  const dt = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!dt) return "invalid";
  return `${dt[1]} ${dt[2]}:${dt[3]}:${dt[4] ?? "00"}`;
}

function parseCount(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (raw === null || raw === "" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

function activityHttp(ctx: Ctx, omitGuestSlug: boolean): Response {
  const q = ctx.query;
  const format = q.get("format") ?? "json";
  if (format !== "json" && format !== "csv") return errRes("Invalid format", "invalid_body", 400);
  const lang = q.get("lang") === "en" ? "en" : "es";
  const successRaw = q.get("success");
  let success: boolean | null = null;
  if (successRaw !== null && successRaw !== "") {
    if (successRaw === "true" || successRaw === "1") success = true;
    else if (successRaw === "false" || successRaw === "0") success = false;
    else return errRes("Invalid success filter", "invalid_body", 400);
  }
  const from = parseBound(q.get("from"), false);
  if (from === "invalid") return errRes("Invalid from date", "invalid_body", 400);
  const to = parseBound(q.get("to"), true);
  if (to === "invalid") return errRes("Invalid to date", "invalid_body", 400);
  const rowsAll = buildActivityRows(ctx.store, {
    guestSlug: q.get("guest") || null,
    entityId: q.get("entity") || null,
    success,
    from,
    to,
    lang,
  });
  const total = rowsAll.length;
  const isExport = format === "csv";
  const limit = isExport ? parseCount(q.get("limit"), 1000, 1, 5000) : parseCount(q.get("limit"), 100, 1, 100);
  const offset = isExport ? 0 : parseCount(q.get("offset"), 0, 0, 1_000_000);
  const page = rowsAll.slice(offset, offset + limit);
  if (!isExport) {
    const rows = omitGuestSlug ? page.map(({ guestSlug: _g, ...rest }) => rest) : page;
    return jsonRes(rows, 200, { "X-Total-Count": String(total) });
  }
  const header = ["id", "created_at", "guest_name", "guest_slug", "entity_id", "door_name", "success", "error_code", "device_label", "ip", "label"];
  const lines = [
    header.join(","),
    ...page.map((r) =>
      [r.id, r.createdAt, r.guestName ?? "", omitGuestSlug ? "" : (r.guestSlug ?? ""), r.entityId, r.doorName, r.success ? 1 : 0, r.errorCode ?? "", r.deviceLabel ?? "", r.ip, r.label].map(csvCell).join(","),
    ),
  ];
  return new Response(lines.join("\n") + "\n", {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="giltza-activity.csv"', "X-Total-Count": String(total), [MOCK_HEADER]: "1" },
  });
}

// ── bearer auth (v1 / MCP) ──

type BearerOk = { ok: true; scope: "read" | "write"; tokenId: number };
function bearerAuth(ctx: Ctx, required: "read" | "write"): BearerOk | Response {
  const header = ctx.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return errRes("Missing API token", "token_missing", 401);
  const presented = m[1]!.trim();
  const record = ctx.store.tokens.find((t) => t.token === presented);
  if (!record) return errRes("Invalid API token", "token_invalid", 401);
  if (record.revokedAt) return errRes("API token revoked", "token_revoked", 401);
  if (record.expiresAt) {
    const exp = parseDbUtc(record.expiresAt);
    if (exp && exp.getTime() <= Date.now()) return errRes("API token expired", "token_expired", 401);
  }
  if (required === "write" && record.scope !== "write") return errRes("API token scope is read-only", "forbidden_scope", 403);
  record.lastUsedAt = fmtDbUtc(new Date());
  saveStore(ctx.store);
  return { ok: true, scope: record.scope, tokenId: record.id };
}

// ── giltza admin/public router ──

const RATE_LIMITERS = [
  { name: "login-ip", maxAttempts: 10, windowMs: 600_000 },
  { name: "login-global", maxAttempts: 10, windowMs: 600_000 },
  { name: "guest-access", maxAttempts: 30, windowMs: 60_000 },
  { name: "device-bind", maxAttempts: 20, windowMs: 60_000 },
  { name: "guest-password-ip", maxAttempts: 10, windowMs: 600_000 },
  { name: "guest-password-global", maxAttempts: 10, windowMs: 600_000 },
  { name: "open", maxAttempts: 5, windowMs: 60_000 },
  { name: "api-token-auth-ip", maxAttempts: 30, windowMs: 600_000 },
  { name: "api-token-requests", maxAttempts: 300, windowMs: 60_000 },
];

function setupValues(store: Store) {
  return {
    complete: true,
    missing: [] as string[],
    values: {
      haUrl: store.setup.haUrl,
      haTokenSet: store.setup.haTokenSet,
      externalUrl: store.setup.externalUrl,
      trustedProxies: store.setup.trustedProxies,
      suggestedProxy: null,
      managedByAddon: false,
      localAccountSet: true,
      oidcEnabled: store.setup.oidcEnabled,
      oidcIssuerUrl: store.setup.oidcIssuerUrl,
      oidcClientId: store.setup.oidcClientId,
      oidcClientSecretSet: store.setup.oidcClientSecretSet,
      oidcLinked: store.setup.oidcLinked,
      oidcLinkedEmail: store.setup.oidcLinkedEmail,
      adminTheme: normalizeAdminTheme(store.setup.adminTheme),
      smtp: smtpPublicValues(store),
    },
  };
}

/** Public SMTP shape (backend contract): password never exposed, only whether one is stored. */
function smtpPublicValues(store: Store) {
  const smtp = store.setup.smtp ?? defaultDemoSmtp();
  return {
    host: smtp.host,
    port: smtp.port,
    username: smtp.username,
    hasPassword: smtp.password !== "",
    fromAddress: smtp.fromAddress,
    fromName: smtp.fromName,
    encryption: smtp.encryption,
  };
}

function tokenRow(t: Store["tokens"][number]) {
  return {
    id: t.id,
    name: t.name,
    prefix: t.prefix,
    scope: t.scope,
    expiresAt: t.expiresAt,
    tokenEpoch: t.tokenEpoch,
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt,
    revokedAt: t.revokedAt,
  };
}


// ── approval requests (demo parity: same pending lifecycle as production) ──

function demoRequestPublic(store: Store, r: Store["openRequests"][number]) {
  const guest = findGuest(store, r.guestSlug);
  return {
    id: r.id,
    status: r.status,
    guestSlug: r.guestSlug,
    guestName: guest?.name ?? null,
    entityId: r.entityId,
    deviceLabel: r.deviceLabel,
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt,
    decidedBy: r.decidedBy,
    decidedVia: r.decidedVia ?? null,
    result: r.result,
  };
}

/** Admin solicitudes view (production parity): context fields only behind
 *  the demo admin gate; geo only when the access has geofencing on. */
function demoRequestAdmin(store: Store, r: Store["openRequests"][number]) {
  const guest = findGuest(store, r.guestSlug);
  const entity = store.entities.find((e) => e.entity_id === r.entityId);
  const hasGeo = guest ? guestHasGeo(guest) : false;
  const { browser, os } = parseUa(r.userAgent ?? "");
  const hasCoords = hasGeo && r.geoLat !== null && r.geoLng !== null;
  return {
    ...demoRequestPublic(store, r),
    entityName: entity?.name ?? null,
    ip: r.ip,
    browser,
    os,
    hasGeo,
    geoLat: hasCoords ? r.geoLat : null,
    geoLng: hasCoords ? r.geoLng : null,
    geoAccuracy: hasCoords ? r.geoAccuracy : null,
    distanceM:
      hasCoords && guest?.geoLat != null && guest?.geoLng != null
        ? Math.round(haversineMeters(guest.geoLat, guest.geoLng, r.geoLat!, r.geoLng!))
        : null,
  };
}

function demoExpireStale(store: Store): void {
  const now = Date.now();
  for (const r of store.openRequests) {
    if (r.status === "pending") {
      const exp = parseDbUtc(r.expiresAt);
      if (exp && exp.getTime() <= now) {
        r.status = "expired";
        r.decidedAt = fmtDbUtc(new Date());
      }
    }
  }
}

function openRequestsRouter(ctx: Ctx, seg: string[]): Response | null {
  const store = ctx.store;
  const m = ctx.method;
  if (seg.length === 1 && m === "POST") {
    if (!ctx.bodyOk || !ctx.body || typeof ctx.body !== "object") return errRes("Invalid JSON body", "invalid_body", 400);
    const b = ctx.body;
    const slug = typeof b.slug === "string" ? b.slug.trim() : "";
    const deviceKey = typeof b.deviceKey === "string" && b.deviceKey ? b.deviceKey : typeof b.device_key === "string" ? b.device_key : "";
    const entityId = typeof b.entity_id === "string" ? b.entity_id.trim() : "";
    if (!slug) return errRes("slug required", "invalid_body", 400);
    if (!deviceKey) return errRes("deviceKey required", "invalid_body", 400);
    if (!entityId) return errRes("entity_id required", "invalid_body", 400);
    const guest = findGuest(store, slug);
    if (!guest) return errRes("Guest not found", "guest_not_found", 404);
    if (!guest.requireApproval) return errRes("This access does not require administrator approval", "approval_not_required", 400);
    if (!guest.active) return errRes("Access not valid", "guest_inactive", 403);
    if (!isGuestValid(guest)) {
      const exp = guest.expiresAt ? parseDbLocal(guest.expiresAt) : null;
      if (exp && new Date() > exp) return errRes("Access not valid", "guest_expired", 403);
      return errRes("Access not valid", "outside_schedule", 403);
    }
    const grant = guest.grants.find((gr) => store.entities.find((e) => e.id === gr.entityId)?.entity_id === entityId);
    if (!grant) return errRes("Entity not granted to this guest", "entity_not_granted", 403);
    if (grantRemaining(grant) !== null && (grantRemaining(grant) ?? 0) <= 0) return errRes("Entity usage limit reached", "entity_exhausted", 403);
    if (!isDeviceBound(store, guest, deviceKey)) return errRes("Device not registered", "device_not_registered", 403);
    const lat = b.lat !== undefined && b.lat !== null ? Number(b.lat) : null;
    const lng = b.lng !== undefined && b.lng !== null ? Number(b.lng) : null;
    const accuracy = b.accuracy !== undefined && b.accuracy !== null && Number.isFinite(Number(b.accuracy)) ? Number(b.accuracy) : null;
    if (guestHasGeo(guest)) {
      if (lat === null || lng === null) return errRes("Location required", "outside_area", 403);
      const radius = guest.geoRadiusM ?? 0;
      if (accuracy !== null && accuracy > Math.max(1000, 5 * radius)) return errRes("Location accuracy too low", "gps_inaccurate", 403);
      if (haversineMeters(guest.geoLat!, guest.geoLng!, lat, lng) > radius) return errRes("Outside allowed area", "outside_area", 403);
    }
    demoExpireStale(store);
    const existing = store.openRequests.find((r) => r.guestSlug === slug && r.entityId === entityId && r.status === "pending");
    if (existing) {
      saveStore(store);
      return jsonRes({ id: existing.id, status: "pending", expiresAt: existing.expiresAt, deduped: true }, 202);
    }
    const matched = guestBinds(store, slug).find((x) => x.deviceKey === deviceKey);
    // Per-device approval tokens: one distinct token per notify target
    // (selected list, else the single demo default). Expiry derives
    // from the request expiresAt below (created + 5 min), no own TTL.
    const notifyTargetsForTokens =
      (guest.approvalNotifyServices?.length ?? 0) > 0 ? [...guest.approvalNotifyServices!] : [DEMO_DEFAULT_NOTIFY_SERVICE];
    const approvalTokensPlain: Record<string, string> = {};
    const approvalTokenRows = notifyTargetsForTokens.map((service) => {
      const tok = randomHex(32);
      approvalTokensPlain[service] = tok;
      return { service, tokenHash: demoHashToken(tok) };
    });
    const rec: Store["openRequests"][number] = {
      id: store.nextRequestId++,
      guestSlug: slug,
      entityId,
      token: randomHex(32),
      approvalTokens: approvalTokenRows,
      decidedVia: null,
      deviceLabel: matched?.label ?? null,
      ip: "203.0.113.10",
      userAgent: ctx.headers.get("user-agent"),
      // GPS only when the access has geofencing on (production parity).
      geoLat: guestHasGeo(guest) ? lat : null,
      geoLng: guestHasGeo(guest) ? lng : null,
      geoAccuracy: guestHasGeo(guest) ? accuracy : null,
      status: "pending",
      notifyService: guest.approvalNotifyServices?.[0] ?? guest.approvalNotifyService ?? null,
      notifyServices: [...(guest.approvalNotifyServices ?? [])],
      decidedBy: null,
      result: null,
      createdAt: fmtDbUtc(new Date()),
      expiresAt: fmtDbUtc(new Date(Date.now() + 5 * 60_000)),
      decidedAt: null,
    };
    store.openRequests.push(rec);
    // Fan-out: one recorded notification per selected target (or the
    // single demo default when nothing is selected — the global path).
    const notifyTargets =
      rec.notifyServices.length > 0 ? rec.notifyServices : [DEMO_DEFAULT_NOTIFY_SERVICE];
    for (const service of notifyTargets) {
      const base = demoApprovalBase();
      const page = `${base}/approval/${rec.id}`;
      const tok = approvalTokensPlain[service] ?? "";
      const device = encodeURIComponent(service);
      const mobile = /^notify\/mobile_app_/i.test(service);
      // Demo parity with production: iOS-named targets get OPEN buttons,
      // others URI; body tap always carries url (iOS) + clickAction
      // (Android) with this device's fragment token and no intent.
      const iosNamed = /(?:^|_)(iphone\d*|ipad\d*|ios|macos|macbook\w*|imac\w*|macmini\w*|mac)(?:_|$)/i.test(service);
      const buttonAction = iosNamed ? "OPEN" : "URI";
      const actions =
        mobile && tok
          ? [
              { action: buttonAction, title: "Approve", uri: `${page}#token=${tok}&intent=approve&device=${device}`, activationMode: "foreground" },
              { action: buttonAction, title: "Deny", uri: `${page}#token=${tok}&intent=deny&device=${device}`, activationMode: "foreground", destructive: true },
            ]
          : undefined;
      const bodyUrl = mobile && tok ? `${page}#token=${tok}&device=${device}` : undefined;
      store.notifications.push({
        id: store.nextNotificationId++,
        requestId: rec.id,
        service,
        title: "Giltza: solicitud de apertura",
        message: `${entityId} · solicitud #${rec.id} · ${guest.name} (${slug})`,
        createdAt: fmtDbUtc(new Date()),
        actions,
        url: bodyUrl,
        clickAction: bodyUrl,
        approvalUri: actions?.[0]?.uri,
      });
    }
    saveStore(store);
    return jsonRes({ id: rec.id, status: "pending", pollingToken: rec.token, expiresAt: rec.expiresAt }, 202);
  }
  if (seg.length === 1 && m === "GET") {
    const denied = needAdmin(ctx);
    if (denied) return denied;
    demoExpireStale(store);
    saveStore(store);
    const requests = store.openRequests.filter((r) => r.status === "pending").map((r) => demoRequestAdmin(store, r));
    // Resolved-history pagination mirrors production: only when the caller
    // sends limit/offset/status; a bare request keeps the legacy shape
    // (pending + fixed last-20 history, no totals).
    const paginated = ["limit", "offset", "status"].some((k) => ctx.query.has(k));
    if (!paginated) {
      const history = store.openRequests
        .filter((r) => r.status !== "pending")
        .reverse()
        .slice(0, 20)
        .map((r) => demoRequestAdmin(store, r));
      return jsonRes({ requests, history });
    }
    const statusRaw = ctx.query.get("status");
    let statusFilter: string | null = null;
    if (statusRaw !== null && statusRaw !== "") {
      if (statusRaw !== "approved" && statusRaw !== "denied" && statusRaw !== "expired") {
        return errRes("Invalid status filter", "invalid_body", 400);
      }
      statusFilter = statusRaw;
    }
    const parseCount = (raw: string | null, fallback: number, min: number, max: number) => {
      const v = Number(raw);
      if (raw === null || raw === "" || !Number.isFinite(v)) return fallback;
      return Math.min(max, Math.max(min, Math.floor(v)));
    };
    const limit = parseCount(ctx.query.get("limit"), 10, 1, 100);
    const offset = parseCount(ctx.query.get("offset"), 0, 0, 1_000_000);
    // Most recently resolved first (decidedAt desc, id tiebreak) — the
    // same ordering contract as production listDecidedOpenRequests.
    const decided = store.openRequests
      .filter((r) => r.status !== "pending" && (statusFilter === null || r.status === statusFilter))
      .sort((a, b) => {
        const ka = a.decidedAt ?? a.createdAt;
        const kb = b.decidedAt ?? b.createdAt;
        if (ka !== kb) return ka < kb ? 1 : -1;
        return b.id - a.id;
      });
    const total = decided.length;
    const history = decided.slice(offset, offset + limit).map((r) => demoRequestAdmin(store, r));
    return jsonRes(
      { requests, history, historyTotal: total, historyLimit: limit, historyOffset: offset },
      200,
      { "X-Total-Count": String(total) },
    );
  }
  const id = Number(seg[1]);
  if (!Number.isInteger(id)) return errRes("Open request not found", "request_not_found", 404);
  const rec = store.openRequests.find((r) => r.id === id);
  if (!rec) return errRes("Open request not found", "request_not_found", 404);
  if (seg.length === 2 && m === "GET") {
    const bearer = /^Bearer\s+(.+)$/i.exec((ctx.headers.get("authorization") ?? "").trim())?.[1]?.trim() ?? "";
    const token = bearer || (ctx.headers.get("x-polling-token") ?? "").trim();
    if (token !== rec.token) return errRes("Invalid polling token", "request_token_invalid", 401);
    demoExpireStale(store);
    saveStore(store);
    // Production parity (guest polling only): an approved record whose
    // execution result is not stored yet is in flight — report the
    // derived "executing" wire status with result null, never a terminal
    // shape, so a delayed demo approval keeps the guest waiting. The
    // stored/admin status stays "approved".
    const pollStatus = rec.status === "approved" && rec.result === null ? "executing" : rec.status;
    return jsonRes({ id: rec.id, status: pollStatus, expiresAt: rec.expiresAt, decidedAt: rec.decidedAt, result: rec.result });
  }
  if (seg.length === 3 && seg[2] === "approval-info" && m === "GET") {
    const bearer = /^Bearer\s+(.+)$/i.exec((ctx.headers.get("authorization") ?? "").trim())?.[1]?.trim() ?? "";
    const service = (ctx.headers.get("x-approval-service") ?? "").trim();
    demoExpireStale(store);
    const matchedService = rec.status === "pending" ? resolveDemoApprovalToken(store, rec, bearer, service) : null;
    if (!matchedService) return errRes("Invalid or expired approval link", "approval_link_invalid", 403);
    saveStore(store);
    const guest = findGuest(store, rec.guestSlug);
    const entity = store.entities.find((e) => e.entity_id === rec.entityId);
    const exp = parseDbUtc(rec.expiresAt);
    return jsonRes({
      id: rec.id,
      status: rec.status,
      guestName: guest?.name ?? null,
      entityId: rec.entityId,
      entityName: entity?.name ?? rec.entityId,
      deviceLabel: rec.deviceLabel,
      requestedAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      expiresAtMs: exp ? exp.getTime() : null,
      approvalService: matchedService,
    });
  }
  if (seg.length === 3 && (seg[2] === "approve" || seg[2] === "deny") && m === "POST") {
    const bearer = /^Bearer\s+(.+)$/i.exec((ctx.headers.get("authorization") ?? "").trim())?.[1]?.trim() ?? "";
    const service = (ctx.headers.get("x-approval-service") ?? "").trim();
    const admin = isDemoAdmin();
    demoExpireStale(store);
    const matchedService = admin ? null : rec.status === "pending" ? resolveDemoApprovalToken(store, rec, bearer, service) : null;
    if (!admin && !matchedService) {
      return errRes("Invalid or expired approval link", "approval_link_invalid", 403);
    }
    const decidedBy = admin ? "console" : "approval_link";
    const decidedVia = admin ? null : matchedService;
    demoExpireStale(store);
    if (seg[2] === "deny") {
      if (rec.status === "pending") {
        rec.status = "denied";
        rec.decidedBy = decidedBy;
        rec.decidedVia = decidedVia;
        rec.decidedAt = fmtDbUtc(new Date());
        saveStore(store);
        return jsonRes(demoRequestPublic(store, rec));
      }
      saveStore(store);
      if (rec.status === "denied") return jsonRes(demoRequestPublic(store, rec));
      if (rec.status === "expired") return errRes("Open request has expired", "request_expired", 409, demoRequestPublic(store, rec));
      return errRes("Open request already decided", "request_not_pending", 409, demoRequestPublic(store, rec));
    }
    // approve
    if (rec.status === "approved") return jsonRes(demoRequestPublic(store, rec));
    if (rec.status === "denied") return errRes("Open request already decided", "request_not_pending", 409, demoRequestPublic(store, rec));
    if (rec.status === "expired") return errRes("Open request has expired", "request_expired", 409, demoRequestPublic(store, rec));
    const guest = findGuest(store, rec.guestSlug);
    const entity = store.entities.find((e) => e.entity_id === rec.entityId);
    if (!guest || !entity) {
      rec.status = "approved";
      rec.decidedBy = decidedBy;
      rec.decidedVia = decidedVia;
      rec.decidedAt = fmtDbUtc(new Date());
      rec.result = { success: false, verified: null, verification: null, code: "not_found" };
      saveStore(store);
      return jsonRes(demoRequestPublic(store, rec));
    }
    const grant = guest.grants.find((gr) => gr.entityId === entity.id);
    const expected = expectedStateAfter(entity.domain, entity.service);
    const prior = entity.state;
    let verified = false;
    if (expected) {
      entity.state = expected;
      verified = prior !== expected && prior !== "unknown" && prior !== "unavailable";
    }
    if (grant) {
      grant.uses = effectiveUses(grant) + 1;
      grant.usesResetAt = fmtDay(new Date());
    }
    appendActivity(store, { guestSlug: rec.guestSlug, entityId: rec.entityId, success: true, errorCode: verified ? "ok_verified" : "ok_unverified", deviceLabel: rec.deviceLabel, ip: rec.ip });
    rec.status = "approved";
    rec.decidedBy = decidedBy;
    rec.decidedVia = decidedVia;
    rec.decidedAt = fmtDbUtc(new Date());
    rec.result = { success: true, verified, verification: verified ? "verified" : "accepted_unverified", code: verified ? "ok_verified" : "ok_unverified" };
    saveStore(store);
    return jsonRes(demoRequestPublic(store, rec));
  }
  return null;
}

function giltzaRouter(ctx: Ctx, seg: string[]): Response | null {
  const store = ctx.store;
  const m = ctx.method;
  const [a, b, c] = seg;

  // public health (no auth)
  if (a === "health" && m === "GET" && seg.length === 1) {
    return jsonRes(healthPayload(), 200, { "Access-Control-Allow-Origin": "*" });
  }

  // status (admin)
  if (a === "status" && m === "GET" && seg.length === 1) {
    return needAdmin(ctx) ?? jsonRes(statusPayload(store));
  }

  // config (admin, legacy console surface)
  if (a === "config" && seg.length === 1) {
    const denied = needAdmin(ctx);
    if (denied) return denied;
    if (m === "GET") return jsonRes({ haUrl: store.setup.haUrl, haTokenSet: store.setup.haTokenSet, managedByAddon: false });
    if (m === "PUT") {
      if (typeof ctx.body?.ha_url === "string") store.setup.haUrl = ctx.body.ha_url.trim();
      if (typeof ctx.body?.ha_token === "string" && ctx.body.ha_token) store.setup.haTokenSet = true;
      saveStore(store);
      return jsonRes({ success: true, haUrl: store.setup.haUrl, haTokenSet: store.setup.haTokenSet, managedByAddon: false });
    }
  }

  // setup
  if (a === "setup" && seg.length === 1) {
    if (m === "GET") {
      if (!isDemoAdmin()) return forbidden();
      return jsonRes(setupValues(store));
    }
    if (m === "PUT") {
      if (!isDemoAdmin()) return forbidden();
      if (!ctx.bodyOk) return invalidBody();
      const body = ctx.body ?? {};
      if (body.localUsername !== undefined || body.localPassword !== undefined) {
        return errRes("Create the local administrator account in step 1 before saving the Home Assistant configuration", "invalid_body", 400, { field: "localUsername" });
      }
      const candEnabled = body.oidcEnabled ?? store.setup.oidcEnabled;
      const candIssuer = body.oidcIssuerUrl ?? store.setup.oidcIssuerUrl;
      const candClientId = body.oidcClientId ?? store.setup.oidcClientId;
      const candSecret = body.oidcClientSecret !== undefined ? String(body.oidcClientSecret) : store.setup.oidcClientSecretSet ? "set" : "";
      if (candEnabled && (!candIssuer || !candClientId || !candSecret)) {
        const field = !candIssuer ? "oidcIssuerUrl" : !candClientId ? "oidcClientId" : "oidcClientSecret";
        return errRes("To enable Pocket ID sign-in, set the issuer URL, client ID and client secret", "invalid_body", 400, { field });
      }
      if (body.haUrl !== undefined) store.setup.haUrl = String(body.haUrl);
      if (body.haToken !== undefined && String(body.haToken)) store.setup.haTokenSet = true;
      if (body.externalUrl !== undefined) store.setup.externalUrl = String(body.externalUrl ?? "");
      if (body.trustedProxies !== undefined) store.setup.trustedProxies = String(body.trustedProxies ?? "");
      if (body.oidcEnabled !== undefined) store.setup.oidcEnabled = body.oidcEnabled === true;
      if (body.oidcIssuerUrl !== undefined) store.setup.oidcIssuerUrl = String(body.oidcIssuerUrl ?? "");
      if (body.oidcClientId !== undefined) store.setup.oidcClientId = String(body.oidcClientId ?? "");
      if (body.oidcClientSecret !== undefined && String(body.oidcClientSecret)) store.setup.oidcClientSecretSet = true;
      if (body.smtp !== undefined) {
        const smtp = body.smtp;
        if (!smtp || typeof smtp !== "object" || Array.isArray(smtp)) {
          return errRes("smtp must be an object", "invalid_body", 400, { field: "smtp" });
        }
        if (!store.setup.smtp) store.setup.smtp = defaultDemoSmtp();
        const cur = store.setup.smtp;
        if (smtp.encryption !== undefined && !["none", "starttls", "tls"].includes(smtp.encryption)) {
          return errRes("smtp.encryption must be one of: none, starttls, tls", "invalid_body", 400, { field: "smtp.encryption" });
        }
        if (smtp.host !== undefined) cur.host = String(smtp.host ?? "");
        if (smtp.port !== undefined) cur.port = smtp.port === null ? null : Number(smtp.port);
        if (smtp.username !== undefined) cur.username = String(smtp.username ?? "");
        if (smtp.fromAddress !== undefined) cur.fromAddress = String(smtp.fromAddress ?? "");
        if (smtp.fromName !== undefined) cur.fromName = String(smtp.fromName ?? "");
        if (smtp.encryption !== undefined) cur.encryption = smtp.encryption;
        // Write-only: an omitted/empty password keeps the stored one.
        if (typeof smtp.password === "string" && smtp.password !== "") cur.password = smtp.password;
      }
      if (body.adminTheme !== undefined) {
        if (!isValidAdminTheme(body.adminTheme)) {
          return errRes("adminTheme must be one of: sage, ocean, violet, lagoon, amber", "invalid_body", 400, { field: "adminTheme" });
        }
        store.setup.adminTheme = body.adminTheme;
      }
      saveStore(store);
      const withVersion = body.haUrl !== undefined || body.haToken !== undefined ? { haVersion: "2026.12.0-DEMO" } : {};
      if (body.dryRun === true) return jsonRes({ complete: true, missing: [], ...withVersion });
      return jsonRes({ ...setupValues(store), ...withVersion });
    }
  }

  // email/test (demo: always "sent", SMTP is merged over the saved settings in production;
  // `emailLocale` accepted/ignored for parity — absent/unsupported would be Spanish)
  if (a === "email" && b === "test" && seg.length === 2 && m === "POST") {
    const denied = needAdmin(ctx);
    if (denied) return denied;
    if (!ctx.bodyOk) return invalidBody();
    const to = typeof ctx.body?.to === "string" ? ctx.body.to.trim() : "";
    if (!to) return errRes("to (recipient email) is required", "invalid_body", 400, { field: "to" });
    return jsonRes({ success: true, sent: true });
  }

  // auth/*
  if (a === "auth") {
    if (b === "status" && m === "GET") {
      return jsonRes({
        admin: isDemoAdmin(),
        needsLocalAccount: false,
        migrationSession: false,
        oidcLoginAvailable: false,
        passkeyLoginAvailable: false,
      });
    }
    if (b === "login" && m === "POST") {
      if (!ctx.bodyOk) return invalidBody();
      const username = typeof ctx.body?.username === "string" ? ctx.body.username.trim() : "";
      const password = typeof ctx.body?.password === "string" ? ctx.body.password : "";
      const haToken = typeof ctx.body?.haToken === "string" ? ctx.body.haToken.trim() : "";
      if (username || password) {
        if (!username || !password) return errRes("username and password are required", "invalid_body", 400, { field: "username" });
        if (username.toLowerCase() === store.adminUsername.toLowerCase() && password === store.adminPassword) {
          setDemoAdmin(true);
          return jsonRes({ ok: true });
        }
        return errRes("Invalid username or password", "invalid_credentials", 401);
      }
      if (haToken) {
        return errRes("This installation uses a local administrator account. Sign in with your username and password.", "local_login_required", 400);
      }
      return errRes("username and password are required", "invalid_body", 400, { field: "username" });
    }
    if (b === "logout") {
      if (m === "POST") {
        setDemoAdmin(false);
        return jsonRes({ ok: true });
      }
      if (m === "GET") return errRes("Use POST", "invalid_body", 405);
    }
    if (b === "create-local-account" && m === "POST") {
      if (isDemoAdmin()) return errRes("A local administrator account already exists", "account_exists", 409, { field: "localUsername" });
      const username = typeof ctx.body?.username === "string" ? ctx.body.username : "";
      const password = typeof ctx.body?.password === "string" ? ctx.body.password : "";
      const u = username.trim();
      if (u.length < 3 || u.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(u)) {
        return errRes("username must be 3-64 characters (letters, digits, '.', '_' or '-')", "invalid_body", 400, { field: "localUsername" });
      }
      if (!strongPassword(password)) {
        return errRes("password must be 8+ characters with upper, lower, number and symbol", "invalid_body", 400, { field: "localPassword" });
      }
      store.adminUsername = u.toLowerCase();
      store.adminPassword = password;
      saveStore(store);
      setDemoAdmin(true);
      return jsonRes({ ok: true, username: u.toLowerCase() });
    }
    if (b === "change-password" && m === "POST") {
      if (!isDemoAdmin()) return errRes("Your session has expired. Sign in again.", "unauthorized", 401);
      const currentPassword = typeof ctx.body?.currentPassword === "string" ? ctx.body.currentPassword : "";
      const newPassword = typeof ctx.body?.newPassword === "string" ? ctx.body.newPassword : "";
      const confirmPassword = typeof ctx.body?.confirmPassword === "string" ? ctx.body.confirmPassword : "";
      if (!currentPassword) return errRes("currentPassword is required", "invalid_body", 400, { field: "currentPassword" });
      if (!newPassword) return errRes("newPassword is required", "invalid_body", 400, { field: "newPassword" });
      if (!confirmPassword) return errRes("confirmPassword is required", "invalid_body", 400, { field: "confirmPassword" });
      if (currentPassword !== store.adminPassword) return errRes("Current password is incorrect", "invalid_current_password", 401, { field: "currentPassword" });
      if (!strongPassword(newPassword)) return errRes("password must be 8+ characters with upper, lower, number and symbol", "weak_password", 400, { field: "newPassword" });
      if (confirmPassword !== newPassword) return errRes("Passwords do not match", "password_mismatch", 400, { field: "confirmPassword" });
      store.adminPassword = newPassword;
      saveStore(store);
      return jsonRes({ ok: true });
    }
    if (b === "passkeys") {
      if (c === "register-options" || c === "register" || c === "authenticate" || c === "authentication-options") {
        if (c === "authenticate" || c === "authentication-options") {
          return errRes("Passkeys need an https public URL (a domain, not an IP or plain http)", "passkey_not_configured", 403);
        }
        const denied = needAdmin(ctx);
        if (denied) return denied;
        return errRes("Passkeys need an https public URL (a domain, not an IP or plain http)", "passkey_not_configured", c === "register" ? 403 : 400);
      }
      if (!c && m === "GET") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        return jsonRes({ passkeys: [] });
      }
      if (c && m === "DELETE") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        return errRes("Passkey not found", "passkey_not_found", 404);
      }
    }
    if (b === "oidc") {
      if (c === "link" && m === "POST") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        const currentPassword = typeof ctx.body?.currentPassword === "string" ? ctx.body.currentPassword : "";
        if (!currentPassword) return errRes("currentPassword is required", "invalid_body", 400, { field: "currentPassword" });
        if (currentPassword !== store.adminPassword) return errRes("Current password is incorrect", "invalid_current_password", 401, { field: "currentPassword" });
        return errRes("Configure Pocket ID (issuer, client ID and secret) in Ajustes before linking", "oidc_not_configured", 400);
      }
      if (c === "unlink" && m === "POST") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        return errRes("Pocket ID is not configured in this demo", "oidc_not_configured", 400);
      }
      if ((c === "login" || c === "callback") && m === "GET") {
        return errRes("Pocket ID is not configured in this demo", "oidc_not_configured", 400);
      }
    }
  }

  // open (public, guest credential = slug + deviceKey)
  if (a === "open" && m === "POST" && seg.length === 1) {
    return handleOpen(ctx);
  }

  // devices
  if (a === "devices") {
    if (!b && m === "GET") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      return jsonRes(devicesWithState(store));
    }
    if (!b && m === "POST") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!ctx.bodyOk) return invalidBody();
      const { name, entity_id, domain, service } = ctx.body ?? {};
      if (!entity_id || !domain || !service) return errRes("entity_id, domain, service required", "invalid_body", 400);
      const payloadCheck = validatePayload(ctx.body?.payload);
      if (!payloadCheck.ok) return errRes(`invalid payload: ${payloadCheck.error}`, "invalid_body", 400);
      if (store.entities.some((e) => e.entity_id === entity_id)) return errRes("entity_id already linked", "conflict", 409);
      const created = {
        id: Math.max(0, ...store.entities.map((e) => e.id)) + 1,
        name: typeof name === "string" && name.trim() ? name : entity_id,
        entity_id,
        domain,
        service,
        payload: payloadCheck.value,
        state: "unknown",
        created_at: fmtDbUtc(new Date()),
      };
      store.entities.push(created);
      saveStore(store);
      return jsonRes(created, 201);
    }
    if (b === "discover" && m === "GET") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      const linked = new Set(store.entities.map((e) => e.entity_id));
      const candidates = store.discoverPool.filter((cnd) => !linked.has(cnd.entity_id));
      const domainCounts: Record<string, number> = {};
      for (const cnd of candidates) domainCounts[cnd.domain] = (domainCounts[cnd.domain] ?? 0) + 1;
      return jsonRes({ candidates, haReachable: true, total: candidates.length, domainCounts });
    }
    if (b && seg.length === 2 && (m === "PUT" || m === "DELETE")) {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      const id = Number(b);
      if (!Number.isInteger(id)) return errRes("Invalid id", "invalid_body", 400);
      const entity = store.entities.find((e) => e.id === id);
      if (m === "PUT") {
        const name = typeof ctx.body?.name === "string" ? ctx.body.name.trim() : "";
        if (!name) return errRes("name must be a non-empty string", "invalid_body", 400);
        if (!entity) return errRes("Device not found", "not_found", 404);
        entity.name = name;
        if ("payload" in (ctx.body ?? {})) {
          const payloadCheck = validatePayload(ctx.body.payload);
          if (!payloadCheck.ok) return errRes(`invalid payload: ${payloadCheck.error}`, "invalid_body", 400);
          entity.payload = payloadCheck.value;
        }
        saveStore(store);
        return jsonRes({ ...entity });
      }
      if (entity) {
        store.entities = store.entities.filter((e) => e.id !== id);
        for (const g of store.guests) g.grants = g.grants.filter((gr) => gr.entityId !== id);
        saveStore(store);
      }
      return jsonRes({ success: true });
    }
  }

  // approval requests (demo parity lifecycle)
  if (a === "open-requests") {
    const handled = openRequestsRouter(ctx, seg);
    if (handled) return handled;
    return errRes("Not found", "not_found", 404);
  }

  // notify-services picker (demo HA)
  if (a === "notify-services" && m === "GET" && seg.length === 1) {
    const denied = needAdmin(ctx);
    if (denied) return denied;
    return jsonRes({
      services: [
        { domain: "notify", service: "mobile_app_demo_phone", mobileApp: true },
        { domain: "notify", service: "mobile_app_demo_tablet", mobileApp: true },
        { domain: "notify", service: "persistent_notification", mobileApp: false },
      ],
      defaultService: "notify/persistent_notification",
      haReachable: true,
    });
  }

  // guests
  if (a === "guests") {
    if (!b && m === "GET") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      return jsonRes(store.guests.map((g) => guestMeta(store, g, "full")));
    }
    if (!b && m === "POST") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(createGuestCore(store, ctx.body));
    }
    const slug = decodeURIComponent(b ?? "");
    if (!slug || seg.length < 2) return invalidBody();
    if (seg.length === 2 && m === "PATCH") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(patchActiveCore(store, slug, ctx.body));
    }
    if (seg.length === 2 && m === "PUT") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(updateGuestCore(store, slug, ctx.body));
    }
    if (seg.length === 2 && m === "DELETE") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!findGuest(store, slug)) return guestNotFound();
      store.guests = store.guests.filter((g) => g.slug !== slug);
      store.boundDevices = store.boundDevices.filter((x) => x.guestSlug !== slug);
      saveStore(store);
      return jsonRes({ success: true });
    }
    if (seg.length === 3 && c === "access" && m === "GET") {
      const g = findGuest(store, slug);
      if (!g) return guestNotFound();
      const deviceKey = ctx.headers.get("x-device-key") ?? ctx.query.get("deviceKey") ?? ctx.query.get("device_key") ?? "";
      return jsonRes(accessPayload(store, g, deviceKey));
    }
    if (seg.length === 3 && c === "devices") {
      if (m === "GET") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        const g = findGuest(store, slug);
        if (!g) return guestNotFound();
        const binds = guestBinds(store, slug);
        return jsonRes({
          count: binds.length,
          firstBoundAt: binds[0]?.createdAt ?? null,
          credentials: [],
          devices: binds.map((x) => ({ id: x.id, label: x.label, browser: x.browser, os: x.os, ip: x.ip, createdAt: x.createdAt })),
        });
      }
      if (m === "DELETE") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        const g = findGuest(store, slug);
        if (!g) return guestNotFound();
        const removed = guestBinds(store, slug).length;
        store.boundDevices = store.boundDevices.filter((x) => x.guestSlug !== slug);
        g.demoSeededBound = false;
        saveStore(store);
        return jsonRes({ success: true, removed });
      }
      if (m === "POST") {
        const g = findGuest(store, slug);
        if (!g) return guestNotFound();
        if (!ctx.bodyOk) return invalidBody();
        const raw =
          typeof ctx.body?.deviceKey === "string" ? ctx.body.deviceKey : typeof ctx.body?.device_key === "string" ? ctx.body.device_key : "";
        if (!raw || raw.length < 8 || raw.length > 512) return errRes("deviceKey required", "invalid_body", 400);
        const binds = guestBinds(store, slug);
        if (binds.some((x) => x.deviceKey === raw)) return jsonRes({ success: true, already: true }, 200);
        if (binds.length >= 1) {
          const allowMulti = g.allowMultiDevice === 1;
          if (!(allowMulti && g.password)) return errRes("This access is already linked to another device", "device_already_registered", 409);
          const password = typeof ctx.body?.password === "string" ? ctx.body.password : "";
          if (!password) return errRes("password required", "password_required", 403);
          if (password !== g.password) return errRes("Invalid password", "invalid_password", 403);
        }
        const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
        const { browser, os } = parseUa(ua);
        store.boundDevices.push({
          id: store.nextBindId++,
          guestSlug: slug,
          deviceKey: raw,
          label: browser || os ? `${browser ?? ""} ${os ?? ""}`.trim() : "Dispositivo",
          browser,
          os,
          ip: "203.0.113.10",
          userAgent: ua,
          createdAt: fmtDbUtc(new Date()),
        });
        saveStore(store);
        return jsonRes({ success: true }, 201);
      }
    }
    if (seg.length === 3 && c === "credentials") {
      if (m === "GET") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        if (!findGuest(store, slug)) return guestNotFound();
        return jsonRes({ count: 0, credentials: [] });
      }
      if (m === "DELETE") {
        const denied = needAdmin(ctx);
        if (denied) return denied;
        if (!findGuest(store, slug)) return guestNotFound();
        const credentialId = typeof ctx.body?.credentialId === "string" ? ctx.body.credentialId : "";
        if (!credentialId) return errRes("credentialId required", "invalid_body", 400);
        return errRes("Credential not found", "credential_not_found", 404);
      }
    }
    if (seg.length === 3 && c === "regenerate" && m === "POST") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      return coreToResponse(regenerateCore(store, slug));
    }
    if (seg.length === 3 && c === "custom-link" && m === "POST") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(customLinkCore(store, slug, ctx.body?.slug ?? ctx.body?.customSlug));
    }
    if (seg.length === 4 && c === "webauthn") {
      return errRes("Passkeys need an https public URL (a domain, not an IP or plain http)", "passkey_not_configured", 403);
    }
  }

  // activity (admin)
  if (a === "activity" && m === "GET" && seg.length === 1) {
    const denied = needAdmin(ctx);
    if (denied) return denied;
    return activityHttp(ctx, false);
  }

  // tokens (admin session)
  if (a === "tokens") {
    if (!b && m === "GET") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      return jsonRes(store.tokens.map(tokenRow));
    }
    if (!b && m === "POST") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      if (!ctx.bodyOk) return invalidBody();
      const name = typeof ctx.body?.name === "string" ? ctx.body.name.trim() : "";
      if (!name || name.length > 120) return errRes("name required (max 120 chars)", "invalid_body", 400);
      const scope = ctx.body?.scope === undefined ? "read" : ctx.body.scope;
      if (scope !== "read" && scope !== "write") return errRes("scope must be read or write", "invalid_body", 400);
      let expiresAt: string | null = null;
      if (ctx.body?.expiresAt !== undefined && ctx.body?.expiresAt !== null) {
        const parsed = typeof ctx.body.expiresAt === "string" ? parseDbUtc(ctx.body.expiresAt) : null;
        if (!parsed || parsed.getTime() <= Date.now()) return errRes("expiresAt must be a future date-time", "invalid_body", 400, { field: "expiresAt" });
        expiresAt = fmtDbUtc(parsed);
      } else if (ctx.body?.expiresInDays !== undefined) {
        const days = ctx.body.expiresInDays;
        if (!Number.isInteger(days) || days < 1 || days > 3650) return errRes("expiresInDays must be an integer between 1 and 3650", "invalid_body", 400, { field: "expiresInDays" });
        expiresAt = fmtDbUtc(new Date(Date.now() + days * 86_400_000));
      } else {
        expiresAt = fmtDbUtc(new Date(Date.now() + 90 * 86_400_000));
      }
      if (scope === "write") {
        const currentPassword = typeof ctx.body?.currentPassword === "string" ? ctx.body.currentPassword : "";
        if (!currentPassword) return errRes("currentPassword is required to create a write token", "invalid_body", 400, { field: "currentPassword" });
        if (currentPassword !== store.adminPassword) return errRes("Current password is incorrect", "invalid_current_password", 401, { field: "currentPassword" });
      }
      const token = `gz_${randomBase64Url(43)}`;
      const record = {
        id: store.nextTokenId++,
        name,
        prefix: token.slice(0, 12),
        scope,
        token,
        expiresAt,
        createdAt: fmtDbUtc(new Date()),
        lastUsedAt: null,
        revokedAt: null,
        tokenEpoch: 0,
      };
      store.tokens.push(record);
      saveStore(store);
      return jsonRes({ ...tokenRow(record), token }, 201);
    }
    if (b && seg.length === 2 && m === "DELETE") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      const id = Number(b);
      if (!Number.isInteger(id) || id < 1) return errRes("Invalid token id", "invalid_body", 400);
      const record = store.tokens.find((t) => t.id === id);
      if (!record) return errRes("Token not found", "token_not_found", 404);
      record.revokedAt = fmtDbUtc(new Date());
      saveStore(store);
      return jsonRes({ success: true });
    }
  }

  // security / rate-limits (admin)
  if (a === "security" && b === "rate-limits" && seg.length === 2) {
    if (m === "GET") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      return jsonRes({
        generatedAt: new Date().toISOString(),
        limiters: RATE_LIMITERS.map((l) => ({
          name: l.name,
          maxAttempts: l.maxAttempts,
          windowMs: l.windowMs,
          stats: { checks: 0, blocked: 0 },
          buckets: [],
        })),
      });
    }
    if (m === "POST") {
      const denied = needAdmin(ctx);
      if (denied) return denied;
      const name = typeof ctx.body?.limiter === "string" ? ctx.body.limiter : "";
      const key = typeof ctx.body?.key === "string" ? ctx.body.key : "";
      if (!RATE_LIMITERS.some((l) => l.name === name)) return errRes("Unknown limiter", "not_found", 404);
      if (!key) return errRes("key required", "invalid_body", 400);
      return jsonRes({ success: true });
    }
  }

  return null;
}

function validatePayload(input: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === undefined || input === null) return { ok: true, value: null };
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return { ok: false, error: "payload must be a valid JSON object" };
    }
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return { ok: false, error: "payload must be a JSON object" };
  const serialized = JSON.stringify(obj);
  if (new TextEncoder().encode(serialized).length > 4096) return { ok: false, error: "payload too large" };
  return { ok: true, value: serialized };
}

function randomBase64Url(length: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => alphabet[b % 64]).join("");
}

// ── v1 router ──

function v1Router(ctx: Ctx, seg: string[]): Response | null {
  const store = ctx.store;
  const m = ctx.method;
  const [a, b, c] = seg;

  if (a === "openapi.json" && m === "GET") return jsonRes(demoOpenapiSpec);

  if (a === "guests") {
    if (!b && m === "GET") {
      const auth = bearerAuth(ctx, "read");
      if (auth instanceof Response) return auth;
      return jsonRes(store.guests.map((g) => guestMeta(store, g, auth.scope === "write" ? "full" : "read")));
    }
    if (!b && m === "POST") {
      const auth = bearerAuth(ctx, "write");
      if (auth instanceof Response) return auth;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(createGuestCore(store, ctx.body));
    }
    const slug = decodeURIComponent(b ?? "");
    if (seg.length === 2 && m === "GET") {
      const auth = bearerAuth(ctx, "read");
      if (auth instanceof Response) return auth;
      const g = findGuest(store, slug);
      if (!g) return guestNotFound();
      return jsonRes(guestMeta(store, g, auth.scope === "write" ? "full" : "read"));
    }
    if (seg.length === 2 && m === "PATCH") {
      const auth = bearerAuth(ctx, "write");
      if (auth instanceof Response) return auth;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(patchActiveCore(store, slug, ctx.body));
    }
    if (seg.length === 3 && c === "regenerate" && m === "POST") {
      const auth = bearerAuth(ctx, "write");
      if (auth instanceof Response) return auth;
      return coreToResponse(regenerateCore(store, slug));
    }
    if (seg.length === 3 && c === "custom-link" && m === "POST") {
      const auth = bearerAuth(ctx, "write");
      if (auth instanceof Response) return auth;
      if (!ctx.bodyOk) return invalidBody();
      return coreToResponse(customLinkCore(store, slug, ctx.body?.slug ?? ctx.body?.customSlug));
    }
  }
  if (a === "devices" && m === "GET" && seg.length === 1) {
    const auth = bearerAuth(ctx, "read");
    if (auth instanceof Response) return auth;
    return jsonRes(devicesWithState(store));
  }
  if (a === "activity" && m === "GET" && seg.length === 1) {
    const auth = bearerAuth(ctx, "read");
    if (auth instanceof Response) return auth;
    return activityHttp(ctx, auth.scope !== "write");
  }
  if (a === "status" && m === "GET" && seg.length === 1) {
    const auth = bearerAuth(ctx, "read");
    if (auth instanceof Response) return auth;
    return jsonRes(statusPayload(store));
  }
  return null;
}

// ── MCP router (JSON-RPC over the same store) ──

const MCP_WRITE_TOOLS = new Set(["create_guest", "set_guest_active", "regenerate_guest_link", "set_custom_link"]);
const MCP_READ_TOOLS = [
  { name: "list_guests", description: "List every guest pass with derived validity, expiry, active flag and granted doors." },
  { name: "get_guest", description: "Get one guest pass by slug, with validity and granted doors." },
  { name: "list_devices", description: "List linked doors/devices with their live Home Assistant state and guest count." },
  { name: "get_activity", description: "Query the access log (newest first) with optional filters and pagination." },
  { name: "get_status", description: "Instance status: HA connectivity/version, app version, public URL and counters." },
];
const MCP_WRITE_TOOL_DEFS = [
  { name: "create_guest", description: "Create a new guest pass (same fields as the console form)." },
  { name: "set_guest_active", description: "Activate or deactivate (revoke) a guest pass by slug." },
  { name: "regenerate_guest_link", description: "Rotate a guest's personal link (new slug, bindings cleared)." },
  { name: "set_custom_link", description: "Set a personalised link slug for a guest." },
];

function rpcResult(id: unknown, result: unknown): Response {
  return jsonRes({ jsonrpc: "2.0", id: id ?? null, result });
}
function rpcError(id: unknown, code: number, message: string): Response {
  return jsonRes({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}
const textContent = (value: unknown) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

async function mcpRouter(ctx: Ctx): Promise<Response> {
  const store = ctx.store;
  let rpc: any = null;
  let parseFailed = false;
  try {
    rpc = Array.isArray(ctx.body) ? ctx.body[0] : ctx.body;
  } catch {
    parseFailed = true;
  }
  const isWriteCall = rpc?.method === "tools/call" && MCP_WRITE_TOOLS.has(rpc?.params?.name);
  const auth = bearerAuth(ctx, isWriteCall ? "write" : "read");
  if (auth instanceof Response) return auth;
  if (parseFailed || !rpc || typeof rpc !== "object") return rpcError(null, -32700, "Parse error");
  const id = rpc.id ?? null;
  const method: string = typeof rpc.method === "string" ? rpc.method : "";
  const params = rpc.params ?? {};

  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "giltza", version: APP_VERSION },
    });
  }
  if (method.startsWith("notifications/")) {
    return new Response(null, { status: 202, headers: { [MOCK_HEADER]: "1" } });
  }
  if (method === "tools/list") {
    const tools = auth.scope === "write" ? [...MCP_READ_TOOLS, ...MCP_WRITE_TOOL_DEFS] : MCP_READ_TOOLS;
    return rpcResult(id, { tools: tools.map((t) => ({ ...t, inputSchema: { type: "object" } })) });
  }
  if (method === "tools/call") {
    const name: string = params?.name ?? "";
    const args = params?.arguments ?? {};
    const guestView = auth.scope === "write" ? "full" : "read";
    const callFail = (error: string, code: string) => rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify({ error, code }) }] });
    switch (name) {
      case "list_guests":
        return rpcResult(id, textContent(store.guests.map((g) => guestMeta(store, g, guestView))));
      case "get_guest": {
        const g = args.slug ? findGuest(store, String(args.slug)) : null;
        return g ? rpcResult(id, textContent(guestMeta(store, g, guestView))) : rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify({ error: "Guest not found", code: "guest_not_found" }) }] });
      }
      case "list_devices":
        return rpcResult(id, textContent(devicesWithState(store)));
      case "get_activity": {
        const q = new URLSearchParams();
        if (args.guest) q.set("guest", String(args.guest));
        if (args.success !== undefined) q.set("success", String(args.success));
        if (args.entity) q.set("entity", String(args.entity));
        if (args.from) q.set("from", String(args.from));
        if (args.to) q.set("to", String(args.to));
        if (args.limit !== undefined) q.set("limit", String(args.limit));
        if (args.offset !== undefined) q.set("offset", String(args.offset));
        if (args.lang) q.set("lang", String(args.lang));
        const sub: Ctx = { ...ctx, query: q };
        const res = activityHttp(sub, auth.scope !== "write");
        if (!res.ok) {
          const body = (await res.clone().json().catch(() => ({}))) as { error?: string; code?: string };
          return callFail(body.error ?? "Invalid activity query", body.code ?? "invalid_body");
        }
        const rows = await res.json();
        return rpcResult(id, textContent({ rows, total: Number(res.headers.get("X-Total-Count") ?? rows.length) }));
      }
      case "get_status":
        return rpcResult(id, textContent(statusPayload(store)));
      case "create_guest": {
        if (auth.scope !== "write") return callFail("API token scope is read-only", "forbidden_scope");
        const r = createGuestCore(store, args);
        return r.ok ? rpcResult(id, textContent(r.body)) : callFail(r.error, r.code);
      }
      case "set_guest_active": {
        if (auth.scope !== "write") return callFail("API token scope is read-only", "forbidden_scope");
        const r = patchActiveCore(store, String(args.slug ?? ""), { active: args.active });
        return r.ok ? rpcResult(id, textContent(r.body)) : callFail(r.error, r.code);
      }
      case "regenerate_guest_link": {
        if (auth.scope !== "write") return callFail("API token scope is read-only", "forbidden_scope");
        const r = regenerateCore(store, String(args.slug ?? ""));
        return r.ok ? rpcResult(id, textContent(r.body)) : callFail(r.error, r.code);
      }
      case "set_custom_link": {
        if (auth.scope !== "write") return callFail("API token scope is read-only", "forbidden_scope");
        const r = customLinkCore(store, String(args.slug ?? ""), args.customSlug);
        return r.ok ? rpcResult(id, textContent(r.body)) : callFail(r.error, r.code);
      }
      default:
        return callFail(`Unknown tool: ${name}`, "not_found");
    }
  }
  if (method === "ping") return rpcResult(id, {});
  return rpcError(id, -32601, `Method not found: ${method}`);
}

// ── fetch wrapping ──

function splitPath(pathname: string): { kind: "giltza" | "v1" | "mcp" | null; seg: string[] } {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/mcp" || clean.endsWith("/mcp")) return { kind: "mcp", seg: [] };
  const gi = clean.indexOf("/api/giltza/");
  if (gi !== -1 || clean.endsWith("/api/giltza")) {
    const rest = clean.slice(gi + "/api/giltza".length).replace(/^\/+/, "");
    return { kind: "giltza", seg: rest ? rest.split("/").filter(Boolean) : [] };
  }
  const vi = clean.indexOf("/api/v1/");
  if (vi !== -1 || clean.endsWith("/api/v1")) {
    const rest = clean.slice(vi + "/api/v1".length).replace(/^\/+/, "");
    return { kind: "v1", seg: rest ? rest.split("/").filter(Boolean) : [] };
  }
  return { kind: null, seg: [] };
}

async function readBody(input: RequestInfo | URL, init?: RequestInit): Promise<string> {
  if (init?.body !== undefined && init.body !== null) {
    if (typeof init.body === "string") return init.body;
    if (init.body instanceof URLSearchParams) return init.body.toString();
    if (init.body instanceof FormData) return "";
    try {
      return String(init.body);
    } catch {
      return "";
    }
  }
  if (typeof Request !== "undefined" && input instanceof Request) {
    try {
      return await input.clone().text();
    } catch {
      return "";
    }
  }
  return "";
}

function headersOf(input: RequestInfo | URL, init?: RequestInit): Headers {
  const h = new Headers();
  const fromInit = init?.headers;
  if (fromInit) {
    new Headers(fromInit).forEach((v, k) => h.set(k, v));
  }
  if (typeof Request !== "undefined" && input instanceof Request) {
    input.headers.forEach((v, k) => {
      if (!h.has(k)) h.set(k, v);
    });
  }
  return h;
}

export function installDemoMock(): void {
  const w = window as unknown as { __giltzaDemoInstalled?: boolean };
  if (w.__giltzaDemoInstalled) return;
  w.__giltzaDemoInstalled = true;
  const original = window.fetch.bind(window);
  let store = loadStore();
  console.info("[giltza-demo] mock interceptor installed; data lives in localStorage (Reset demo data reseeds)");

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let urlStr: string;
    try {
      urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    } catch {
      return original(input as RequestInfo, init);
    }
    let url: URL;
    try {
      url = new URL(urlStr, window.location.href);
    } catch {
      console.warn("[giltza-demo] blocked unparseable request URL:", urlStr);
      return jsonRes({ error: "Blocked by the Giltza demo mock (unparseable request URL)", code: "demo_blocked" }, 403);
    }
    const { kind, seg } = splitPath(url.pathname);
    const isApi = kind !== null;

    if (!isApi) {
      if (url.origin !== window.location.origin) {
        if (PASS_HOSTS.has(url.hostname)) return original(input as RequestInfo, init);
        if (url.hostname === "photon.komoot.io") {
          console.warn("[giltza-demo] geocoder request answered locally (no external call):", urlStr);
          return new Response(JSON.stringify({ type: "FeatureCollection", features: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json", [MOCK_HEADER]: "1" },
          });
        }
        console.warn("[giltza-demo] blocked off-origin request:", urlStr);
        return jsonRes({ error: "Blocked by the Giltza demo mock (off-origin request)", code: "demo_blocked" }, 403);
      }
      return original(input as RequestInfo, init);
    }

    const method = (init?.method ?? (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET") ?? "GET").toUpperCase();
    const headers = headersOf(input, init);
    const rawBody = await readBody(input, init);
    let body: any = {};
    let bodyOk = true;
    if (rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        bodyOk = false;
      }
    }
    // Re-read the persisted store per request so changes made by another
    // demo page (e.g. a guest creating an open request) are visible here,
    // mirroring the real shared database behind the admin polling.
    store = loadStore();
    const ctx: Ctx = { store, method, query: url.searchParams, body, bodyOk, headers, slug: "" };
    // Public-health gate: the pathname router would answer the health
    // payload for ANY origin, giving every saved public URL a false ok
    // in the demo. Only same-origin probes get the mock payload (normal
    // demo health checks). Cross-origin https-public probes pass through
    // to the real network (unreachable in a sandbox; a real Giltza
    // server would answer honestly). All other cross-origin probes
    // (http/local/private) are simulated unreachable — the real
    // interpreter maps a non-200 response to the unreachable state.
    if (
      kind === "giltza" &&
      method === "GET" &&
      seg.length === 1 &&
      seg[0] === "health" &&
      url.origin !== window.location.origin
    ) {
      if (isPublicWebUrl(url.href)) return original(input as RequestInfo, init);
      console.warn("[giltza-demo] health probe to a non-public address simulated unreachable:", urlStr);
      return jsonRes(
        { error: "Blocked by the Giltza demo mock (health probe to a non-public address)", code: "demo_health_unreachable" },
        502,
        { "Access-Control-Allow-Origin": "*" },
      );
    }
    try {
      let res: Response | null = null;
      if (kind === "giltza") res = giltzaRouter(ctx, seg.map((s) => decodeURIComponent(s)));
      else if (kind === "v1") res = v1Router(ctx, seg.map((s) => decodeURIComponent(s)));
      else if (kind === "mcp") res = await mcpRouter(ctx);
      if (res) return res;
      console.info(`[giltza-demo] /api route not covered by the mock: ${method} ${url.pathname}`);
      return jsonRes({ error: "Demo mock: route not covered", code: "demo_route_not_covered" }, 404);
    } catch (e) {
      console.error("[giltza-demo] mock handler error for", method, url.pathname, e);
      return jsonRes({ error: "Demo mock internal error", code: "demo_internal_error" }, 500);
    }
  };
}
