// Demo data store: fixtures + persisted state in localStorage.
// Everything here is fake demo data owned by the browser tab; the reset
// button clears the giltza.demo.* keys and the next load reseeds.

export const STORE_KEY = "giltza.demo.store.v1";
export const ADMIN_KEY = "giltza.demo.admin";
export const APP_VERSION = "2.35.1";
export const HA_VERSION = "2026.12.0-DEMO";
export const SEEDED_READ_TOKEN = "gz_DEMOtokenDEMOtokenDEMOtokenDEMOtokenDEMO123";

export const ANA_SLUG = "ana-demo-00112233445566778899aabbccddeeff";
export const NADIA_SLUG = "nadia-demo-55556666777788889999aaaabbbbcccc";

export interface DemoEntity {
  id: number;
  name: string;
  entity_id: string;
  domain: string;
  service: string;
  payload: string | null;
  state: string;
  created_at: string;
}

export interface DemoGrant {
  entityId: number;
  maxUses: number | null;
  uses: number;
  resetPolicy: string | null;
  usesResetAt: string | null;
}

export interface DemoSchedule {
  mode: string;
  startDate?: string | null;
  startTime?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  days?: number[] | null;
}

export interface DemoGuest {
  slug: string;
  name: string;
  /** Automatic-access-email recipient (backend contract: `email`, nullable). */
  email: string | null;
  relation: string;
  expiresAt: string | null;
  expiresLabel: string;
  expiryPreset: string | null;
  schedule: DemoSchedule | null;
  active: number;
  allowMultiDevice: number;
  requirePasskey: boolean;
  requirePasskeyToOpen: boolean;
  requireApproval: boolean;
  approvalNotifyServices: string[];
  /** Legacy alias: first selected target, or null. */
  approvalNotifyService: string | null;
  password: string | null;
  geoLat: number | null;
  geoLng: number | null;
  geoRadiusM: number | null;
  linkIssuedAt: string;
  createdAt: string;
  updatedAt: string;
  grants: DemoGrant[];
  /** Seeded "already bound" demo device (Ana): any browser counts as the
   *  registered device until an admin unlinks all bindings. */
  demoSeededBound: boolean;
}

export interface DemoBoundDevice {
  id: number;
  guestSlug: string;
  deviceKey: string;
  label: string | null;
  browser: string | null;
  os: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface DemoActivity {
  id: number;
  createdAt: string;
  guestSlug: string | null;
  entityId: string;
  success: boolean;
  errorCode: string | null;
  deviceLabel: string | null;
  ip: string;
}

export interface DemoToken {
  id: number;
  name: string;
  prefix: string;
  scope: "read" | "write";
  token: string;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  tokenEpoch: number;
}

export interface DemoIdempotency {
  key: string;
  fingerprint: string;
  guestSlug: string;
  entityId: string;
  status: number;
  body: string;
  createdAt: number;
}

/** One recorded approval notification dispatch (demo mock store). */
export interface DemoNotification {
  id: number;
  requestId: number;
  service: string;
  title: string;
  message: string;
  createdAt: string;
  /** URI actions as sent to a mobile_app device (demo parity payload). */
  actions?: Array<{ action: string; title: string; uri?: string; activationMode?: string; destructive?: boolean }>;
  /** Body-tap URLs as sent to a mobile_app device (iOS `url` / Android `clickAction`). */
  url?: string;
  clickAction?: string;
  /** Captured approve-button URI (demo smoke entry point). */
  approvalUri?: string;
}

export interface DemoApprovalToken {
  service: string;
  tokenHash: string;
}

export interface DemoOpenRequest {
  id: number;
  guestSlug: string;
  entityId: string;
  token: string;
  approvalTokens: DemoApprovalToken[];
  decidedVia: string | null;
  deviceLabel: string | null;
  ip: string;
  userAgent: string | null;
  geoLat: number | null;
  geoLng: number | null;
  geoAccuracy: number | null;
  status: "pending" | "approved" | "denied" | "expired";
  notifyService: string | null;
  notifyServices: string[];
  decidedBy: string | null;
  result: { success: boolean; verified: boolean | null; verification: string | null; code: string } | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

export interface DemoSmtpSettings {
  host: string;
  port: number | null;
  username: string;
  password: string;
  fromAddress: string;
  fromName: string;
  encryption: "none" | "starttls" | "tls";
}

export function defaultDemoSmtp(): DemoSmtpSettings {
  return {
    host: "smtp.example.com",
    port: 587,
    username: "",
    password: "",
    fromAddress: "no-reply@example.com",
    fromName: "Giltza DEMO",
    encryption: "starttls",
  };
}

export interface DemoStore {
  version: 1;
  seededAt: string;
  adminUsername: string;
  adminPassword: string;
  entities: DemoEntity[];
  discoverPool: Array<{ entity_id: string; friendly_name: string; domain: string; service: string; state: string }>;
  guests: DemoGuest[];
  boundDevices: DemoBoundDevice[];
  activity: DemoActivity[];
  tokens: DemoToken[];
  idempotency: DemoIdempotency[];
  openRequests: DemoOpenRequest[];
  notifications: DemoNotification[];
  setup: {
    haUrl: string;
    haTokenSet: boolean;
    externalUrl: string;
    trustedProxies: string;
    oidcEnabled: boolean;
    oidcIssuerUrl: string;
    oidcClientId: string;
    oidcClientSecretSet: boolean;
    oidcLinked: boolean;
    oidcLinkedEmail: string;
    adminTheme: string;
    /** SMTP settings (backend contract: `values.smtp`); password stays
     *  server-side in production — here it only lives in the fake store
     *  and is never exposed (only `hasPassword` is derived from it). */
    smtp: DemoSmtpSettings;
  };
  cronLastRunAt: string;
  nextTokenId: number;
  nextBindId: number;
  nextActivityId: number;
  nextRequestId: number;
  nextNotificationId: number;
}

/** Hard cap for per-access approval notify targets (mirrors production). */
export const DEMO_MAX_APPROVAL_NOTIFY_SERVICES = 10;
export const DEMO_DEFAULT_NOTIFY_SERVICE = "notify/persistent_notification";

function normalizeDemoNotifyTarget(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^([a-z0-9_]+)\/([a-z0-9_]+)$/i.exec(raw.trim());
  return m ? `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}` : null;
}

/**
 * Tolerant demo reader for stored approval notify targets: accepts the
 * legacy singular string, a plural array, a JSON-array string and a
 * comma-separated string; drops invalid entries, dedupes (order
 * preserved) and caps at 10. Mirrors production
 * `parseStoredApprovalNotifyServices`.
 */
export function parseDemoApprovalNotifyServices(value: unknown): string[] {
  let entries: unknown[] = [];
  if (Array.isArray(value)) {
    entries = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) return [];
        entries = parsed;
      } catch {
        return [];
      }
    } else if (trimmed.includes(",")) {
      entries = trimmed.split(",");
    } else {
      entries = [trimmed];
    }
  } else {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = normalizeDemoNotifyTarget(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= DEMO_MAX_APPROVAL_NOTIFY_SERVICES) break;
  }
  return out;
}

/** Strict demo validator for API input (mirrors production validation). */
export function validateDemoApprovalNotifyServices(
  value: unknown,
): { ok: true; list: string[] } | { ok: false; error: string } {
  const MESSAGE =
    'approvalNotifyServices must be a list of domain/service targets (e.g. ["notify/mobile_app_my_phone"]), at most 10, with no empty entries';
  if (value === null || value === undefined) return { ok: true, list: [] };
  let entries: unknown[];
  if (Array.isArray(value)) {
    entries = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return { ok: true, list: [] };
    if (trimmed.startsWith("[")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return { ok: false, error: MESSAGE };
      }
      if (!Array.isArray(parsed)) return { ok: false, error: MESSAGE };
      entries = parsed;
    } else if (trimmed.includes(",")) {
      entries = trimmed.split(",");
    } else {
      entries = [trimmed];
    }
  } else {
    return { ok: false, error: MESSAGE };
  }
  const list: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.trim() === "") return { ok: false, error: MESSAGE };
    const key = normalizeDemoNotifyTarget(entry);
    if (!key) return { ok: false, error: MESSAGE };
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(key);
  }
  if (list.length > DEMO_MAX_APPROVAL_NOTIFY_SERVICES) {
    return { ok: false, error: `approvalNotifyServices allows at most ${DEMO_MAX_APPROVAL_NOTIFY_SERVICES} targets` };
  }
  return { ok: true, list };
}

// ── date helpers (DB wall format "YYYY-MM-DD HH:MM:SS"): fmtDb = local walls (guest expiry/schedules), fmtDbUtc = UTC walls (DB-generated timestamps) ──

const pad = (n: number) => String(n).padStart(2, "0");

export function fmtDb(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** DB-convention UTC wall ("YYYY-MM-DD HH:MM:SS"): DB-generated timestamps
 *  (linkIssuedAt, activity, tokens, …) are UTC walls like `datetime('now')`
 *  in production, and shared consumers parse them as UTC. Guest `expiresAt`
 *  and schedule-adjacent stamps stay LOCAL (fmtDb) — see computeExpiry. */
export function fmtDbUtc(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function fmtDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDbLocal(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Parse a DB UTC-wall timestamp; counterpart of fmtDbUtc for the demo's
 *  own DB-convention fields (open-request expiry, API-token expiry). */
export function parseDbUtc(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function atDays(base: Date, days: number, h = 12, mi = 0, s = 0): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  d.setHours(h, mi, s, 0);
  return d;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── seed ──

function seedStore(): DemoStore {
  const now = new Date();
  const seededAt = now.toISOString();
  const today = fmtDay(now);
  const tomorrow = fmtDay(atDays(now, 1));

  const entities: DemoEntity[] = [
    { id: 1, name: "Puerta principal DEMO", entity_id: "lock.front_door", domain: "lock", service: "unlock", payload: null, state: "locked", created_at: fmtDbUtc(atDays(now, -30)) },
    { id: 2, name: "Persiana garaje DEMO", entity_id: "cover.garage_door", domain: "cover", service: "open_cover", payload: null, state: "closed", created_at: fmtDbUtc(atDays(now, -30)) },
    { id: 3, name: "Botón timbre DEMO", entity_id: "button.doorbell", domain: "button", service: "press", payload: null, state: "on", created_at: fmtDbUtc(atDays(now, -30)) },
  ];

  const baseGuest = {
    email: null as string | null,
    relation: "Visita",
    allowMultiDevice: 0,
    requirePasskey: false,
    requirePasskeyToOpen: false,
    requireApproval: false,
    approvalNotifyServices: [],
    approvalNotifyService: null,
    password: null,
    geoLat: null,
    geoLng: null,
    geoRadiusM: null,
    demoSeededBound: false,
  };

  const guests: DemoGuest[] = [
    {
      ...baseGuest,
      slug: ANA_SLUG,
      name: "Ana DEMO",
      email: "ana.demo@example.com",
      expiresAt: null,
      expiresLabel: "Permanente",
      expiryPreset: "permanent",
      schedule: null,
      active: 1,
      linkIssuedAt: fmtDbUtc(atDays(now, -21, 10, 15)),
      createdAt: fmtDbUtc(atDays(now, -21, 10, 15)),
      updatedAt: fmtDbUtc(atDays(now, -21, 10, 15)),
      grants: [
        { entityId: 1, maxUses: null, uses: 0, resetPolicy: null, usesResetAt: null },
        { entityId: 2, maxUses: null, uses: 0, resetPolicy: null, usesResetAt: null },
      ],
      demoSeededBound: true,
    },
    {
      ...baseGuest,
      slug: "luis-demo-11112222333344445555666677778888",
      name: "Luis DEMO",
      email: "luis.demo@example.com",
      expiresAt: `${tomorrow} 18:00:00`,
      expiresLabel: "Personalizado",
      expiryPreset: "custom",
      schedule: { mode: "once", startDate: tomorrow, startTime: "09:00", endDate: tomorrow, endTime: "18:00", days: [] },
      active: 1,
      linkIssuedAt: fmtDbUtc(atDays(now, -2, 9, 0)),
      createdAt: fmtDbUtc(atDays(now, -2, 9, 0)),
      updatedAt: fmtDbUtc(atDays(now, -2, 9, 0)),
      grants: [{ entityId: 1, maxUses: null, uses: 0, resetPolicy: null, usesResetAt: null }],
    },
    {
      ...baseGuest,
      slug: "marta-demo-22223333444455556666777788889999",
      name: "Marta DEMO",
      email: "marta.demo@example.com",
      expiresAt: fmtDb(atDays(now, -1, 20, 0)),
      expiresLabel: "En 7 días",
      expiryPreset: "7d",
      schedule: null,
      active: 1,
      linkIssuedAt: fmtDbUtc(atDays(now, -8, 11, 30)),
      createdAt: fmtDbUtc(atDays(now, -8, 11, 30)),
      updatedAt: fmtDbUtc(atDays(now, -8, 11, 30)),
      grants: [{ entityId: 1, maxUses: null, uses: 0, resetPolicy: null, usesResetAt: null }],
    },
    {
      ...baseGuest,
      slug: "bruno-demo-3333444455556666777788889999aaaa",
      name: "Bruno DEMO",
      email: "bruno.demo@example.com",
      expiresAt: null,
      expiresLabel: "Permanente",
      expiryPreset: "permanent",
      schedule: null,
      active: 0,
      linkIssuedAt: fmtDbUtc(atDays(now, -14, 16, 45)),
      createdAt: fmtDbUtc(atDays(now, -14, 16, 45)),
      updatedAt: fmtDbUtc(atDays(now, -14, 16, 45)),
      grants: [{ entityId: 1, maxUses: null, uses: 0, resetPolicy: null, usesResetAt: null }],
    },
    {
      ...baseGuest,
      slug: "sofia-demo-444455556666777788889999aaaabbbb",
      name: "Sofía DEMO",
      email: "sofia.demo@example.com",
      expiresAt: null,
      expiresLabel: "Permanente",
      expiryPreset: "permanent",
      schedule: null,
      active: 1,
      geoLat: 40.4168,
      geoLng: -3.7038,
      geoRadiusM: 150,
      linkIssuedAt: fmtDbUtc(atDays(now, -10, 13, 20)),
      createdAt: fmtDbUtc(atDays(now, -10, 13, 20)),
      updatedAt: fmtDbUtc(atDays(now, -10, 13, 20)),
      grants: [{ entityId: 1, maxUses: null, uses: 0, resetPolicy: null, usesResetAt: null }],
    },
    {
      ...baseGuest,
      slug: NADIA_SLUG,
      name: "Nadia DEMO",
      email: "nadia.demo@example.com",
      expiresAt: null,
      expiresLabel: "Permanente",
      expiryPreset: "permanent",
      schedule: null,
      active: 1,
      allowMultiDevice: 1,
      password: "DemoVisita1!",
      linkIssuedAt: fmtDbUtc(atDays(now, -4, 15, 5)),
      createdAt: fmtDbUtc(atDays(now, -4, 15, 5)),
      updatedAt: fmtDbUtc(atDays(now, -4, 15, 5)),
      grants: [{ entityId: 1, maxUses: 3, uses: 1, resetPolicy: "daily", usesResetAt: today }],
    },
  ];

  const boundDevices: DemoBoundDevice[] = [
    {
      id: 1,
      guestSlug: ANA_SLUG,
      deviceKey: "demo-seeded-ana-device-key",
      label: "Móvil DEMO",
      browser: "Chrome",
      os: "Android",
      ip: "203.0.113.10",
      userAgent: "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
      createdAt: fmtDbUtc(atDays(now, -20, 10, 16)),
    },
  ];

  // ── activity seed: 5 contract rows + 230 generated + 2 today = 237 ──
  const rand = mulberry32(0x61dead);
  const ips: Record<string, string> = {
    [ANA_SLUG]: "203.0.113.10",
    "luis-demo-11112222333344445555666677778888": "203.0.113.21",
    "marta-demo-22223333444455556666777788889999": "203.0.113.30",
    "bruno-demo-3333444455556666777788889999aaaa": "203.0.113.35",
    "sofia-demo-444455556666777788889999aaaabbbb": "203.0.113.44",
    [NADIA_SLUG]: "203.0.113.51",
  };
  const failCodes = ["outside_area", "outside_schedule", "device_not_registered", "entity_not_granted", "guest_inactive", "gps_inaccurate", "ha_error"];
  type Row = Omit<DemoActivity, "id">;
  const rows: Row[] = [
    { createdAt: fmtDbUtc(atDays(now, 0, 9, 12)), guestSlug: ANA_SLUG, entityId: "cover.garage_door", success: true, errorCode: "ok_verified", deviceLabel: "Móvil DEMO", ip: ips[ANA_SLUG]! },
    { createdAt: fmtDbUtc(atDays(now, 0, 11, 3)), guestSlug: NADIA_SLUG, entityId: "lock.front_door", success: true, errorCode: "ok_verified", deviceLabel: null, ip: ips[NADIA_SLUG]! },
    { createdAt: fmtDbUtc(atDays(now, -20, 10, 15)), guestSlug: ANA_SLUG, entityId: "lock.front_door", success: true, errorCode: "ok_verified", deviceLabel: "Móvil DEMO", ip: ips[ANA_SLUG]! },
    { createdAt: fmtDbUtc(atDays(now, -9, 18, 40)), guestSlug: guests[4]!.slug, entityId: "lock.front_door", success: false, errorCode: "outside_area", deviceLabel: null, ip: ips[guests[4]!.slug]! },
    { createdAt: fmtDbUtc(atDays(now, -6, 8, 5)), guestSlug: guests[1]!.slug, entityId: "lock.front_door", success: false, errorCode: "outside_schedule", deviceLabel: null, ip: ips[guests[1]!.slug]! },
    { createdAt: fmtDbUtc(atDays(now, -5, 12, 0)), guestSlug: null, entityId: "button.doorbell", success: true, errorCode: "ok_unverified", deviceLabel: null, ip: "127.0.0.1" },
    { createdAt: fmtDbUtc(atDays(now, -3, 23, 59)), guestSlug: guests[2]!.slug, entityId: "lock.front_door", success: false, errorCode: "guest_expired", deviceLabel: null, ip: ips[guests[2]!.slug]! },
  ];
  const entityByGuest: Record<string, string[]> = {
    [ANA_SLUG]: ["lock.front_door", "cover.garage_door"],
    [NADIA_SLUG]: ["lock.front_door"],
  };
  for (let i = 0; i < 230; i++) {
    const dayOffset = -1 - Math.floor(rand() * 29); // yesterday..29d ago (never today)
    const d = atDays(now, dayOffset, Math.floor(rand() * 24), Math.floor(rand() * 60), Math.floor(rand() * 60));
    if (rand() < 0.06) {
      rows.push({ createdAt: fmtDbUtc(d), guestSlug: null, entityId: "button.doorbell", success: true, errorCode: "ok_unverified", deviceLabel: null, ip: "127.0.0.1" });
      continue;
    }
    const guest = guests[Math.floor(rand() * guests.length)]!;
    const pool = entityByGuest[guest.slug] ?? ["lock.front_door"];
    const entityId = pool[Math.floor(rand() * pool.length)]!;
    const ok = rand() < 0.78;
    rows.push({
      createdAt: fmtDbUtc(d),
      guestSlug: guest.slug,
      entityId,
      success: ok,
      errorCode: ok ? (rand() < 0.8 ? "ok_verified" : "ok_unverified") : failCodes[Math.floor(rand() * failCodes.length)]!,
      deviceLabel: guest.slug === ANA_SLUG ? "Móvil DEMO" : null,
      ip: ips[guest.slug] ?? "203.0.113.99",
    });
  }
  rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const activity: DemoActivity[] = rows.map((r, i) => ({ ...r, id: i + 1 }));

  return {
    version: 1,
    seededAt,
    adminUsername: "demo-admin",
    adminPassword: "DemoAdmin1!",
    entities,
    discoverPool: [
      { entity_id: "lock.back_door", friendly_name: "Puerta trasera DEMO", domain: "lock", service: "unlock", state: "locked" },
      { entity_id: "cover.patio_awning", friendly_name: "Toldo patio DEMO", domain: "cover", service: "open_cover", state: "closed" },
      { entity_id: "switch.garden_light", friendly_name: "Luz jardín DEMO", domain: "switch", service: "turn_on", state: "off" },
    ],
    guests,
    boundDevices,
    activity,
    tokens: [
      {
        id: 1,
        name: "DEMO solo lectura",
        prefix: SEEDED_READ_TOKEN.slice(0, 12),
        scope: "read",
        token: SEEDED_READ_TOKEN,
        expiresAt: fmtDbUtc(atDays(now, 90)),
        createdAt: fmtDbUtc(atDays(now, -30)),
        lastUsedAt: null,
        revokedAt: null,
        tokenEpoch: 0,
      },
    ],
    idempotency: [],
    openRequests: [],
    notifications: [],
    setup: {
      haUrl: "https://ha-demo.invalid",
      haTokenSet: true,
      externalUrl: "",
      trustedProxies: "",
      oidcEnabled: false,
      oidcIssuerUrl: "",
      oidcClientId: "",
      oidcClientSecretSet: false,
      oidcLinked: false,
      oidcLinkedEmail: "",
      adminTheme: "sage",
      smtp: defaultDemoSmtp(),
    },
    cronLastRunAt: seededAt,
    nextTokenId: 2,
    nextBindId: 2,
    nextActivityId: activity.length + 1,
    nextRequestId: 1,
    nextNotificationId: 1,
  };
}

// ── persistence ──

let cache: DemoStore | null = null;

export function loadStore(): DemoStore {
  // localStorage is re-read on every call (not just served from the
  // in-memory cache) so a second demo page — e.g. a guest creating an
  // open request while the admin panel is open — is visible to the first
  // page's next poll, like the real shared database. The in-memory cache
  // remains the fallback when storage is unavailable.
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoStore;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.guests)) {
        if (!Array.isArray(parsed.openRequests)) parsed.openRequests = [];
        if (!Array.isArray(parsed.notifications)) parsed.notifications = [];
        if (typeof parsed.nextRequestId !== "number") parsed.nextRequestId = 1;
        if (typeof parsed.nextNotificationId !== "number") parsed.nextNotificationId = 1;
        if (!parsed.setup || typeof parsed.setup !== "object") parsed.setup = seedStore().setup;
        if (!parsed.setup.smtp || typeof parsed.setup.smtp !== "object") parsed.setup.smtp = defaultDemoSmtp();
        for (const g of parsed.guests) {
          if (g.email === undefined) g.email = null;
          g.requireApproval = g.requireApproval === true;
          // Legacy singular string (or an older plural value) becomes the list.
          const rawList = (g as { approvalNotifyServices?: unknown }).approvalNotifyServices;
          g.approvalNotifyServices = parseDemoApprovalNotifyServices(
            rawList !== undefined ? rawList : g.approvalNotifyService,
          );
          if (!g.requireApproval) g.approvalNotifyServices = [];
          g.approvalNotifyService = g.approvalNotifyServices[0] ?? null;
        }
        for (const r of parsed.openRequests) {
          const rawList = (r as { notifyServices?: unknown }).notifyServices;
          r.notifyServices = parseDemoApprovalNotifyServices(rawList !== undefined ? rawList : r.notifyService);
          if (!Array.isArray((r as { approvalTokens?: unknown }).approvalTokens)) r.approvalTokens = [];
          if ((r as { decidedVia?: unknown }).decidedVia === undefined) r.decidedVia = null;
        }
        cache = parsed;
        return cache;
      }
    }
  } catch {
    /* fall through to seed */
  }
  if (cache) return cache;
  cache = seedStore();
  saveStore(cache);
  return cache;
}

export function saveStore(store: DemoStore = loadStore()): void {
  cache = store;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    /* storage unavailable: demo keeps working in-memory for this page */
  }
}

export function isDemoAdmin(): boolean {
  try {
    return localStorage.getItem(ADMIN_KEY) === "1";
  } catch {
    return false;
  }
}

export function setDemoAdmin(on: boolean): void {
  try {
    if (on) localStorage.setItem(ADMIN_KEY, "1");
    else localStorage.removeItem(ADMIN_KEY);
  } catch {
    /* ignore */
  }
}

// ── derivations (mirror src/db/guests.ts semantics) ──

export function guestHasGeo(g: DemoGuest): boolean {
  return g.geoLat !== null && g.geoLng !== null && g.geoRadiusM !== null;
}

function mondayStr(d: Date = new Date()): string {
  const c = new Date(d);
  c.setDate(c.getDate() - ((c.getDay() + 6) % 7));
  return fmtDay(c);
}

export function effectiveUses(grant: DemoGrant, now: Date = new Date()): number {
  if (!grant.resetPolicy || grant.resetPolicy === "none") return grant.uses;
  if (!grant.usesResetAt) return 0;
  if (grant.resetPolicy === "daily") return grant.usesResetAt < fmtDay(now) ? 0 : grant.uses;
  if (grant.resetPolicy === "weekly") return grant.usesResetAt < mondayStr(now) ? 0 : grant.uses;
  return grant.uses;
}

export function grantRemaining(grant: DemoGrant, now: Date = new Date()): number | null {
  if (grant.maxUses === null) return null;
  return Math.max(0, grant.maxUses - effectiveUses(grant, now));
}

function timeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function inTimeWindow(startMin: number | null, endMin: number | null, nowMin: number): boolean {
  if (startMin === null || endMin === null) return false;
  if (endMin >= startMin) return nowMin >= startMin && nowMin <= endMin;
  return nowMin >= startMin || nowMin <= endMin;
}

export function deriveGuestAccessStatus(g: DemoGuest, now: Date = new Date()): string {
  if (g.expiresAt) {
    const exp = parseDbLocal(g.expiresAt);
    if (!exp || now > exp) return "caducado";
  }
  if (!g.active) return "revocado";
  const s = g.schedule;
  if (!s) return "vigente";
  const nowMin = now.getHours() * 60 + now.getMinutes();
  switch (s.mode) {
    case "once": {
      if (!s.startDate || !s.startTime) return "fuera_de_horario";
      const start = parseDbLocal(`${s.startDate}T${s.startTime}:00`);
      const end = parseDbLocal(`${s.endDate ?? s.startDate}T${s.endTime ?? "23:59"}:59`);
      if (!start || !end) return "fuera_de_horario";
      if (now < start) return "programado";
      if (now > end) return "fuera_de_horario";
      return "vigente";
    }
    case "daily":
      return inTimeWindow(timeToMinutes(s.startTime), timeToMinutes(s.endTime), nowMin) ? "vigente" : "fuera_de_horario";
    case "weekdays": {
      const day = now.getDay();
      if (day < 1 || day > 5) return "fuera_de_horario";
      return inTimeWindow(timeToMinutes(s.startTime), timeToMinutes(s.endTime), nowMin) ? "vigente" : "fuera_de_horario";
    }
    case "custom": {
      if (!Array.isArray(s.days) || s.days.length === 0) return "fuera_de_horario";
      const mondayBased = (now.getDay() + 6) % 7;
      if (!s.days.includes(mondayBased)) return "fuera_de_horario";
      return inTimeWindow(timeToMinutes(s.startTime), timeToMinutes(s.endTime), nowMin) ? "vigente" : "fuera_de_horario";
    }
    default:
      return "fuera_de_horario";
  }
}

export function isGuestValid(g: DemoGuest, now: Date = new Date()): boolean {
  if (!g.active) return false;
  if (g.expiresAt) {
    const exp = parseDbLocal(g.expiresAt);
    if (!exp || now > exp) return false;
  }
  return deriveGuestAccessStatus(g, now) === "vigente";
}

// ── payload builders ──

export function guestRow(g: DemoGuest) {
  return {
    slug: g.slug,
    name: g.name,
    email: g.email ?? null,
    relation: g.relation,
    expiresAt: g.expiresAt,
    expiresLabel: g.expiresLabel,
    expiryPreset: g.expiryPreset,
    schedule: g.schedule,
    active: g.active,
    allowMultiDevice: g.allowMultiDevice,
    requirePasskey: g.requirePasskey,
    requirePasskeyToOpen: g.requirePasskeyToOpen,
    requireApproval: g.requireApproval,
    approvalNotifyServices: [...(g.approvalNotifyServices ?? [])],
    approvalNotifyService: g.approvalNotifyServices?.[0] ?? g.approvalNotifyService ?? null,
    hasPassword: g.password !== null,
    geoLat: g.geoLat,
    geoLng: g.geoLng,
    geoRadiusM: g.geoRadiusM,
    hasGeo: guestHasGeo(g),
    linkIssuedAt: g.linkIssuedAt,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  };
}

export function guestEntitiesInfo(store: DemoStore, g: DemoGuest) {
  const now = new Date();
  return g.grants
    .map((grant) => {
      const e = store.entities.find((x) => x.id === grant.entityId);
      if (!e) return null;
      return {
        id: e.id,
        name: e.name,
        entityId: e.entity_id,
        domain: e.domain,
        service: e.service,
        maxUses: grant.maxUses,
        uses: effectiveUses(grant, now),
        remaining: grantRemaining(grant, now),
        resetPolicy: grant.resetPolicy,
      };
    })
    .filter(Boolean);
}

export function guestBinds(store: DemoStore, slug: string): DemoBoundDevice[] {
  return store.boundDevices.filter((b) => b.guestSlug === slug).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function isDeviceBound(store: DemoStore, g: DemoGuest, deviceKey: string): boolean {
  if (deviceKey && guestBinds(store, g.slug).some((b) => b.deviceKey === deviceKey)) return true;
  return g.demoSeededBound && guestBinds(store, g.slug).length > 0;
}

export function guestMeta(store: DemoStore, g: DemoGuest, view: "full" | "read" = "full") {
  const row = guestRow(g);
  const full = {
    ...row,
    valid: isGuestValid(g),
    accessStatus: deriveGuestAccessStatus(g),
    deviceCount: guestBinds(store, g.slug).length,
    entities: guestEntitiesInfo(store, g),
  };
  if (view === "read") {
    const { slug: _s, geoLat: _la, geoLng: _lo, ...rest } = full;
    return rest;
  }
  return full;
}

export function accessPayload(store: DemoStore, g: DemoGuest, deviceKey: string) {
  const now = new Date();
  const binds = guestBinds(store, g.slug);
  const deviceRegistered = isDeviceBound(store, g, deviceKey);
  const allowMulti = g.allowMultiDevice === 1;
  const hasPassword = g.password !== null;
  const hasGeo = guestHasGeo(g);
  return {
    guestName: g.name,
    createdAt: g.createdAt,
    entities: g.grants
      .map((grant) => {
        const e = store.entities.find((x) => x.id === grant.entityId);
        if (!e) return null;
        return {
          name: e.name,
          entity_id: e.entity_id,
          domain: e.domain,
          service: e.service,
          state: deviceRegistered ? e.state : "unknown",
          maxUses: grant.maxUses,
          uses: effectiveUses(grant, now),
          remaining: grantRemaining(grant, now),
          resetPolicy: grant.resetPolicy,
        };
      })
      .filter(Boolean),
    expiresAt: g.expiresAt,
    expiresLabel: g.expiresLabel,
    expiryPreset: g.expiryPreset,
    schedule: g.schedule,
    valid: isGuestValid(g, now),
    accessStatus: deriveGuestAccessStatus(g, now),
    active: g.active === 1,
    allowMultiDevice: allowMulti,
    hasPassword,
    needsPassword: binds.length > 0 && allowMulti && hasPassword,
    requirePasskey: false,
    requirePasskeyToOpen: false,
    requireApproval: g.requireApproval,
    passkeyEnrolled: false,
    passkeyCount: 0,
    passkeyCredentialIds: [] as string[],
    linkable: binds.length === 0 ? true : allowMulti,
    bindExpired: false,
    bindDeadlineAt: fmtDbUtc(new Date(Date.now() + 30 * 86_400_000)),
    hasGeo,
    geoRestricted: hasGeo,
    geoRadiusM: g.geoRadiusM,
    deviceRegistered,
  };
}

export function devicesWithState(store: DemoStore) {
  return store.entities.map((e) => ({
    ...e,
    guestCount: store.guests.filter((g) => g.grants.some((gr) => gr.entityId === e.id)).length,
  }));
}

export function statusPayload(store: DemoStore) {
  const now = new Date();
  const today = fmtDbUtc(now).slice(0, 10); // activity createdAt is a UTC wall; real status counts by UTC day
  const cronAge = 5000;
  return {
    haConnected: true,
    haVersion: HA_VERSION,
    appVersion: APP_VERSION,
    externalUrl: null,
    counts: {
      guests: store.guests.length,
      activeGuests: store.guests.filter((g) => isGuestValid(g, now)).length,
      devices: store.entities.length,
      todayAccesses: store.activity.filter((a) => a.createdAt.startsWith(today)).length,
    },
    ready: true,
    readiness: {
      ready: true,
      db: true,
      ha: true,
      cron: { lastRunAt: store.cronLastRunAt, ageMs: cronAge, staleAfterMs: 180_000, ok: true },
    },
  };
}

export function healthPayload() {
  return {
    ok: true,
    app: "giltza",
    version: APP_VERSION,
    externalUrl: null,
    checks: { externalUrlConfigured: false, https: false },
  };
}

// ── activity ──

export interface ActivityRow {
  id: number;
  createdAt: string;
  guestSlug: string | null;
  guestName: string | null;
  entityId: string;
  doorName: string;
  success: boolean;
  errorCode: string | null;
  deviceLabel: string | null;
  ip: string;
  label: string;
}

export function buildActivityRows(
  store: DemoStore,
  filters: { guestSlug: string | null; entityId: string | null; success: boolean | null; from: string | null; to: string | null; lang: "es" | "en" },
): ActivityRow[] {
  const names = new Map(store.guests.map((g) => [g.slug, g.name]));
  const doors = new Map(store.entities.map((e) => [e.entity_id, e.name]));
  const okWord = filters.lang === "en" ? "Successful opening" : "Apertura correcta";
  const failWord = filters.lang === "en" ? "Failed attempt" : "Intento fallido";
  return store.activity
    .filter((a) => {
      if (filters.guestSlug && a.guestSlug !== filters.guestSlug) return false;
      if (filters.entityId && a.entityId !== filters.entityId) return false;
      if (filters.success !== null && a.success !== filters.success) return false;
      if (filters.from && a.createdAt < filters.from) return false;
      if (filters.to && a.createdAt > filters.to) return false;
      return true;
    })
    .sort((x, y) => y.createdAt.localeCompare(x.createdAt) || y.id - x.id)
    .map((a) => {
      const guestName = a.guestSlug ? (names.get(a.guestSlug) ?? null) : null;
      const doorName = doors.get(a.entityId) ?? a.entityId;
      let label = `${a.success ? okWord : failWord} · ${doorName} · ${guestName ?? "—"}`;
      if (a.errorCode) label += ` · ${a.errorCode}`;
      if (a.deviceLabel) label += ` · ${a.deviceLabel}`;
      return {
        id: a.id,
        createdAt: a.createdAt,
        guestSlug: a.guestSlug,
        guestName,
        entityId: a.entityId,
        doorName,
        success: a.success,
        errorCode: a.errorCode,
        deviceLabel: a.deviceLabel,
        ip: a.ip,
        label,
      };
    });
}

export function appendActivity(
  store: DemoStore,
  row: Omit<DemoActivity, "id" | "createdAt"> & { createdAt?: string },
): void {
  store.activity.push({
    id: store.nextActivityId++,
    createdAt: row.createdAt ?? fmtDbUtc(new Date()),
    guestSlug: row.guestSlug,
    entityId: row.entityId,
    success: row.success,
    errorCode: row.errorCode,
    deviceLabel: row.deviceLabel,
    ip: row.ip,
  });
}
