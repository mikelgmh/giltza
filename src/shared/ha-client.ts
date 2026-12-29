/**
 * B07: the ONE Home Assistant client. Every HA call in the app (open,
 * states, discovery, version/probes) goes through here with credentials
 * resolved by the caller (see `resolveHaConfig` in giltza.ts: explicit env
 * wins over DB). The former second client in `src/homeassistant.ts` — env
 * constants, a divergent 15s action timeout and dead utilities (N1) — was
 * deleted; `giltza.ts` re-exports this surface for existing importers.
 *
 * Canonical timeouts — the single documented source:
 *   actionMs  30_000  POST /api/services/{domain}/{service} (actuation)
 *   statesMs  15_000  GET  /api/states (full state dump)
 *   configMs  10_000  GET  /api/config (version; wizard probeHa too)
 *   probeMs   10_000  GET  /api/ (cheap reachability probe for /status)
 */

/** Canonical HA timeouts (ms). Change values HERE only. */
export const HA_TIMEOUTS = {
  actionMs: 30_000,
  statesMs: 15_000,
  configMs: 10_000,
  probeMs: 10_000,
} as const;

/**
 * B08: admin notifications must never stall the guest flow, so their call
 * gets a short dedicated cap (separate from the actuation timeout above).
 */
export const NOTIFY_TIMEOUT_MS = 3_000;

/**
 * Default service per discoverable domain — single source. B10 added
 * script/valve/input_button (10 discoverable domains). B05 expectations:
 * script + input_button are momentary (degrade unverified), valve keeps its
 * open/closed expectation.
 */
export const DOMAIN_SERVICE_MAP: Record<string, string> = {
  button: "press",
  lock: "open",
  switch: "turn_on",
  cover: "open",
  scene: "turn_on",
  automation: "trigger",
  input_boolean: "turn_on",
  script: "turn_on",
  valve: "open",
  input_button: "press",
};

export interface HaStateEntry {
  entity_id: string;
  state: string;
  friendly_name: string | null;
}

// ── B05 verified opening ────────────────────────────────────────────────────

/**
 * Verification budgets (ms), next to HA_TIMEOUTS as the single documented
 * source. The door action itself is NEVER gated on these: prior capture is
 * capped at priorFetchMs, the post-action poll stops at deadlineMs, and the
 * first poll runs immediately so the normal (already-moved) case adds no
 * perceptible delay.
 */
export const VERIFY_TIMEOUTS = {
  priorFetchMs: 2_000,
  deadlineMs: 2_500,
  intervalMs: 500,
  pollFetchMs: 1_500,
} as const;

/**
 * T18: documented worst-case server budget for one `POST /api/giltza/open`
 * (ms): HA actuation 30 s + prior-state fetch 2 s + post-action
 * verification 2.5 s + admin notification 3 s = 37.5 s. The guest client's
 * open timeout MUST stay above this (see `OPEN_CLIENT_TIMEOUT_MS` and
 * GuestView's matching constant) so a slow-but-successful opening is never
 * reported as a failure the user blindly retries. Retries of the same tap
 * attempt reuse the same Idempotency-Key, so even a client timeout that
 * fires late replays the stored result instead of re-actuating.
 */
export const OPEN_SERVER_BUDGET_MS =
  HA_TIMEOUTS.actionMs +
  VERIFY_TIMEOUTS.priorFetchMs +
  VERIFY_TIMEOUTS.deadlineMs +
  NOTIFY_TIMEOUT_MS;

/** Guest-client open timeout budget (ms): safely above the server budget. */
export const OPEN_CLIENT_TIMEOUT_MS = 50_000;

/**
 * B05: expected HA `state` after a successful service call, by domain/service
 * as observable in HA. `null` = no reliable state change exists (momentary
 * domains, toggles, stop) — those degrade to accepted-unverified, never to a
 * simulated "verified".
 */
export function expectedStateAfter(domain: string, service: string): string | null {
  switch (domain) {
    case "lock":
      if (service === "lock") return "locked";
      if (service === "unlock" || service === "open") return "unlocked";
      return null; // toggle
    case "cover":
      if (service === "open_cover" || service === "open") return "open";
      if (service === "close_cover" || service === "close") return "closed";
      return null; // stop keeps whatever position; toggle is transient
    case "switch":
    case "input_boolean":
      if (service === "turn_on") return "on";
      if (service === "turn_off") return "off";
      return null; // toggle
    case "valve":
      if (service === "open") return "open";
      if (service === "close") return "closed";
      return null; // toggle
    // Momentary / no reliable resulting state in HA:
    //  button.press, input_button.press (momentary),
    //  automation.trigger (enable state unaffected),
    //  scene.turn_on ("scenic" is not a dependable post-state),
    //  script.turn_on (runs, then falls back to off).
    default:
      return null;
  }
}

export interface HaVerifyResult {
  verified: boolean;
  expected: string | null;
}

/**
 * B05: after ONE successful actuation, poll the entity state (reads only —
 * never re-act) until it shows the expected post-state or the bounded
 * deadline passes. "Verified" requires an observable CHANGE into the
 * expected state: no prior state, an already-matching prior state, an
 * unknown/unavailable prior state, or no expectation (momentary domain)
 * all degrade to accepted-unverified instead of claiming success.
 */
export async function verifyHaAction(
  url: string,
  token: string,
  entityId: string,
  domain: string,
  service: string,
  priorState: string | null,
  opts: { deadlineMs?: number; intervalMs?: number; pollFetchMs?: number } = {},
): Promise<HaVerifyResult> {
  const expected = expectedStateAfter(domain, service);
  if (
    !expected ||
    priorState === null ||
    priorState === "unknown" ||
    priorState === "unavailable" ||
    priorState === expected
  ) {
    return { verified: false, expected };
  }
  const deadlineMs = opts.deadlineMs ?? VERIFY_TIMEOUTS.deadlineMs;
  const intervalMs = opts.intervalMs ?? VERIFY_TIMEOUTS.intervalMs;
  const pollFetchMs = opts.pollFetchMs ?? VERIFY_TIMEOUTS.pollFetchMs;
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const states = await fetchHaStates(url, token, pollFetchMs);
    const current = states?.find((s) => s.entity_id === entityId)?.state;
    if (current === expected) return { verified: true, expected };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { verified: false, expected };
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, remaining)));
  }
}

export async function fetchHaStates(
  url: string,
  token: string,
  timeoutMs: number = HA_TIMEOUTS.statesMs,
): Promise<HaStateEntry[] | null> {
  if (!url) return null;
  try {
    const res = await fetch(`${url}/api/states`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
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
      signal: AbortSignal.timeout(HA_TIMEOUTS.configMs),
    });
    if (!res.ok) return null;
    const cfg = (await res.json()) as any;
    return typeof cfg.version === "string" ? cfg.version : null;
  } catch {
    return null;
  }
}

/** Cheap reachability probe (GET /api/) behind the admin /status flag. */
export async function checkHaConnection(url: string, token: string): Promise<boolean> {
  if (!url) return false;
  try {
    const res = await fetch(`${url}/api/`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(HA_TIMEOUTS.probeMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function callHaAction(
  url: string,
  token: string,
  entityId: string,
  domain: string,
  service: string,
  timeoutMs: number = HA_TIMEOUTS.actionMs,
  serviceData: Record<string, unknown> | null = null,
): Promise<{ success: boolean; error?: string; timedOut?: boolean }> {
  if (!url) return { success: false, error: "HA_URL is not set" };
  // B10: stored payload merges UNDER entity_id — the granted entity always
  // wins, a payload can never redirect the actuation to another entity.
  // Without payload the body is exactly the historical {"entity_id": ...}.
  const payloadBody = serviceData ? { ...serviceData, entity_id: entityId } : { entity_id: entityId };
  try {
    const res = await fetch(`${url}/api/services/${domain}/${service}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payloadBody),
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
 * B08: POST one admin notification through an HA notify-style service
 * (default notify/persistent_notification, see admin-notify.ts). Never
 * throws: any failure/timeout is reported as `false` so callers can simply
 * ignore it — a broken notification must never affect opening a door.
 */
export interface NotifyAction {
  action: string;
  title: string;
  /**
   * URI opened on tap (Companion URI actions; Android requires
   * action "URI", iOS opens an external page in the default browser
   * with action "OPEN").
   */
  uri?: string;
  /** iOS: "foreground" launches the app/browser on tap; auto-set when uri is present. */
  activationMode?: string;
  /** iOS: colours the action title red (destructive actions). */
  destructive?: boolean;
}

export interface NotifyPayload {
  title: string;
  message: string;
  /**
   * HA Companion notification data; mobile_app only. `url` is the iOS
   * body-tap URL and `clickAction` the Android one (Companion "Opening a
   * URL" docs: each accepts a full external https URL; the other platform
   * ignores the field, so both can be sent in one payload).
   */
  data?: { tag?: string; actions?: NotifyAction[]; url?: string; clickAction?: string };
}

export async function notifyHaService(
  url: string,
  token: string,
  domain: string,
  service: string,
  payload: NotifyPayload,
  timeoutMs: number = NOTIFY_TIMEOUT_MS,
): Promise<boolean> {
  const data = payload;
  if (!url) return false;
  try {
    const res = await fetch(`${url}/api/services/${domain}/${service}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface HaServiceInfo {
  domain: string;
  service: string;
}

/** GET /api/services: every service HA exposes (domain + service names). */
export async function fetchHaServices(
  url: string,
  token: string,
  timeoutMs: number = HA_TIMEOUTS.configMs,
): Promise<HaServiceInfo[] | null> {
  if (!url) return null;
  try {
    const res = await fetch(`${url}/api/services`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Array<{ domain?: unknown; services?: Record<string, unknown> }>;
    if (!Array.isArray(raw)) return null;
    const out: HaServiceInfo[] = [];
    for (const entry of raw) {
      const domain = typeof entry?.domain === "string" ? entry.domain : "";
      if (!domain || !entry?.services || typeof entry.services !== "object") continue;
      for (const service of Object.keys(entry.services)) {
        if (service) out.push({ domain, service });
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Approval-mode notify targets: HA `notify` services, mobile_app targets
 * first (only they can render actionable-notification buttons), then the
 * rest alphabetically. persistent_notification is always offered as the
 * fallback option even when HA does not list it.
 */
export function listNotifyTargets(services: HaServiceInfo[] | null): Array<HaServiceInfo & { mobileApp: boolean }> {
  const notify = (services ?? []).filter((s) => s.domain === "notify");
  const seen = new Set<string>();
  const out: Array<HaServiceInfo & { mobileApp: boolean }> = [];
  for (const s of notify) {
    const key = `${s.domain}/${s.service}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...s, mobileApp: s.service.startsWith("mobile_app_") });
  }
  out.sort((a, b) => {
    if (a.mobileApp !== b.mobileApp) return a.mobileApp ? -1 : 1;
    return a.service.localeCompare(b.service);
  });
  if (!seen.has("notify/persistent_notification")) {
    out.push({ domain: "notify", service: "persistent_notification", mobileApp: false });
  }
  return out;
}

/** Parse a stored "domain/service" notify target; null when malformed. */
export function parseNotifyTargetString(value: unknown): HaServiceInfo | null {
  if (typeof value !== "string") return null;
  const m = /^([a-z0-9_]+)\/([a-z0-9_]+)$/i.exec(value.trim());
  if (!m) return null;
  return { domain: m[1]!.toLowerCase(), service: m[2]!.toLowerCase() };
}

/**
 * Approval requests may notify several devices at once: at most this many
 * "domain/service" targets per access (hard cap, enforced server-side).
 */
export const MAX_APPROVAL_NOTIFY_SERVICES = 10;

function normalizeNotifyTargetList(entries: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const target = parseNotifyTargetString(entry);
    if (!target) continue;
    const key = `${target.domain}/${target.service}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= MAX_APPROVAL_NOTIFY_SERVICES) break;
  }
  return out;
}

/**
 * Tolerant reader for the stored approval notify targets. The existing
 * `approval_notify_service` TEXT column now holds a LIST: written values
 * are the plain "domain/service" for a single target (legacy shape, so
 * pre-existing rows and downgrade readers keep working) and a JSON array
 * string for several. This parser accepts every historical/future shape:
 * null/empty -> [], one plain target -> [target], JSON array -> its valid
 * entries, comma-separated -> its valid entries, an actual array -> its
 * valid entries. Invalid entries are dropped, duplicates removed
 * (order preserved) and the result capped at
 * {@link MAX_APPROVAL_NOTIFY_SERVICES}. Never throws.
 */
export function parseStoredApprovalNotifyServices(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return normalizeNotifyTargetList(value);
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return normalizeNotifyTargetList(parsed);
    } catch {
      /* fall through to the plain/comma shapes below */
    }
    return [];
  }
  if (trimmed.includes(",")) return normalizeNotifyTargetList(trimmed.split(","));
  return normalizeNotifyTargetList([trimmed]);
}

/**
 * Encode a validated target list for the existing TEXT column: null for
 * none, the plain "domain/service" for exactly one (byte-identical to the
 * legacy single-target storage), a JSON array string for several.
 */
export function encodeApprovalNotifyServices(list: string[]): string | null {
  const clean = normalizeNotifyTargetList(list);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0]!;
  return JSON.stringify(clean);
}

export type ApprovalNotifyServicesValidation =
  | { ok: true; list: string[] }
  | { ok: false; error: string };

/**
 * Strict validator for API input (create/edit/MCP): accepts the plural
 * LIST shape, the legacy singular string, a comma-separated string and a
 * JSON-array string (all normalized to the same list). Every entry must
 * be a non-empty "domain/service" string; duplicates are removed
 * preserving order; more than {@link MAX_APPROVAL_NOTIFY_SERVICES}
 * distinct targets is rejected. null/undefined/"" mean "no per-access
 * choice" (fall back to the global notify target).
 */
export function validateApprovalNotifyServices(value: unknown): ApprovalNotifyServicesValidation {
  const fail = (error: string): ApprovalNotifyServicesValidation => ({ ok: false, error });
  const MESSAGE =
    "approvalNotifyServices must be a list of domain/service targets (e.g. [\"notify/mobile_app_my_phone\"]), at most 10, with no empty entries";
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
        return fail(MESSAGE);
      }
      if (!Array.isArray(parsed)) return fail(MESSAGE);
      entries = parsed;
    } else if (trimmed.includes(",")) {
      entries = trimmed.split(",");
    } else {
      entries = [trimmed];
    }
  } else {
    return fail(MESSAGE);
  }
  const list: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.trim() === "") return fail(MESSAGE);
    const target = parseNotifyTargetString(entry);
    if (!target) return fail(MESSAGE);
    const key = `${target.domain}/${target.service}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(key);
  }
  if (list.length > MAX_APPROVAL_NOTIFY_SERVICES) {
    return fail(`approvalNotifyServices allows at most ${MAX_APPROVAL_NOTIFY_SERVICES} targets`);
  }
  return { ok: true, list };
}

/** Only mobile_app notify services can render actionable buttons. */
export function isMobileAppNotifyTarget(target: { domain: string; service: string }): boolean {
  return target.domain === "notify" && target.service.startsWith("mobile_app_");
}

/**
 * Best-effort iOS detection for a mobile_app notify target.
 *
 * Giltza knows a notify target only by its HA service name
 * (`notify/mobile_app_<device_id>`), which Companion derives from the
 * device name. The payload is built per target without the device OS,
 * and duplicating every action button per platform is not an option
 * (Android shows at most 3 actions), so the action id differs by a
 * NAME heuristic: a service token matching iphone/ipad/ios (or a Mac
 * name — macOS follows the iOS semantics) is treated as iOS.
 *
 * Limitation: an iPhone/iPad renamed without any of those tokens keeps
 * the Android semantics (`action: "URI"`); its body tap still works
 * because `data.url` is always sent. Conversely, only a device actually
 * named with one of those tokens can be misclassified as iOS.
 */
export function isIosMobileAppNotifyTarget(target: { domain: string; service: string }): boolean {
  if (!isMobileAppNotifyTarget(target)) return false;
  return /(?:^|_)(iphone\d*|ipad\d*|ios|macos|macbook\w*|imac\w*|macmini\w*|mac)(?:_|$)/.test(
    target.service.toLowerCase(),
  );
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
