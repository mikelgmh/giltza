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

/** Default service per discoverable domain — single source (B10 extends it). */
export const DOMAIN_SERVICE_MAP: Record<string, string> = {
  button: "press",
  lock: "open",
  switch: "turn_on",
  cover: "open",
  scene: "turn_on",
  automation: "trigger",
  input_boolean: "turn_on",
};

export interface HaStateEntry {
  entity_id: string;
  state: string;
  friendly_name: string | null;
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
