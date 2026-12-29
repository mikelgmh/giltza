import { randomBytes } from "node:crypto";
import { getConfig, setConfig } from "@/db/config";
import { fetchHaServices } from "./ha-client";
import {
  APPROVAL_CALLBACK_SECRET_CONFIG_KEY,
  hashApprovalCallbackSecret,
} from "./open-request-service";
import { APPROVAL_ACTION_APPROVE, APPROVAL_ACTION_DENY } from "./admin-notify";

/**
 * Giltza-managed Home Assistant automation for approval requests.
 *
 * Fixed automation id `giltza_open_approvals` (HA config endpoint
 * `/api/config/automation/config/<id>`) with a marker alias/description.
 * Creation is an explicit admin action (console button ->
 * POST /api/giltza/approval/ha-automation), never a side effect of saving
 * a guest access. Safety rules:
 * - no automation at our id            -> create it;
 * - automation at our id WITH marker  -> update it in place (ours);
 * - automation at our id WITHOUT it   -> refuse (409
 *   `ha_automation_conflict`): it is foreign/user content, never overwritten.
 *
 * Credential: each (re)creation generates a fresh dedicated callback
 * secret. Only its SHA-256 hash is stored in Giltza (config
 * `approval_callback_secret_hash`); the plaintext is embedded ONLY in the
 * HA automation config Giltza writes to the operator's own HA (the same
 * trust domain that already holds the HA token Giltza uses) and is never
 * returned by any endpoint, logged, or shown in the UI. Its scope is
 * approve/deny of open requests and nothing else; re-creating the
 * automation rotates it (the old plaintext stops working). The manual
 * YAML path (DOCS.md) instead uses a write-scope Giltza API token kept in
 * HA `secrets.yaml`.
 */
export const APPROVAL_AUTOMATION_ID = "giltza_open_approvals";
export const APPROVAL_AUTOMATION_MARKER = "Managed by Giltza (giltza_open_approvals)";
export const APPROVAL_AUTOMATION_ALIAS = "Giltza: open approvals";

export type HaAutomationErrorCode =
  | "ha_token_missing"
  | "ha_token_cannot_create_automation"
  | "ha_automation_unsupported"
  | "ha_automation_conflict"
  | "ha_unreachable";

export class HaAutomationError extends Error {
  constructor(
    public code: HaAutomationErrorCode,
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "HaAutomationError";
  }
}

/** True when an existing automation config carries our marker. */
export function isManagedApprovalAutomation(config: unknown): boolean {
  if (!config || typeof config !== "object") return false;
  const c = config as Record<string, unknown>;
  const alias = typeof c.alias === "string" ? c.alias : "";
  const description = typeof c.description === "string" ? c.description : "";
  return alias === APPROVAL_AUTOMATION_ALIAS || description.includes(APPROVAL_AUTOMATION_MARKER);
}

/**
 * The automation config Giltza creates/updates: listens for HA Companion
 * `mobile_app_notification_action` events (action giltza_approve_open /
 * giltza_deny_open, tag = request id — see admin-notify) and calls back
 * into Giltza's token-authenticated approve/deny endpoints. Current HA
 * syntax (`triggers`/`actions` plural, `http_request` action).
 */
export function buildApprovalAutomationConfig(opts: {
  giltzaBaseUrl: string;
  callbackSecret: string;
}): Record<string, unknown> {
  const base = opts.giltzaBaseUrl.replace(/\/+$/, "");
  const callGiltza = (verb: "approve" | "deny") => ({
    action: "http_request",
    method: "POST",
    url: `${base}/api/giltza/open-requests/{{ trigger.event.data.tag }}/${verb}`,
    headers: {
      Authorization: `Bearer ${opts.callbackSecret}`,
      "Content-Type": "application/json",
    },
    content_type: "application/json",
    payload: "{}",
    timeout: 20,
  });
  return {
    id: APPROVAL_AUTOMATION_ID,
    alias: APPROVAL_AUTOMATION_ALIAS,
    description: `${APPROVAL_AUTOMATION_MARKER}. Approves/denies Giltza guest open requests from HA Companion notification actions. Safe for Giltza to update; edit manually only if you also remove the marker.`,
    triggers: [
      {
        trigger: "event",
        event_type: "mobile_app_notification_action",
        event_data: { action: APPROVAL_ACTION_APPROVE },
      },
      {
        trigger: "event",
        event_type: "mobile_app_notification_action",
        event_data: { action: APPROVAL_ACTION_DENY },
      },
    ],
    conditions: [],
    actions: [
      {
        choose: [
          {
            conditions: [
              {
                condition: "template",
                value_template: `{{ trigger.event.data.action == '${APPROVAL_ACTION_APPROVE}' }}`,
              },
            ],
            sequence: [callGiltza("approve")],
          },
          {
            conditions: [
              {
                condition: "template",
                value_template: `{{ trigger.event.data.action == '${APPROVAL_ACTION_DENY}' }}`,
              },
            ],
            sequence: [callGiltza("deny")],
          },
        ],
      },
    ],
    mode: "single",
  };
}

type FetchFn = (input: any, init?: any) => Promise<any>;

interface ExistingAutomation {
  exists: boolean;
  managed: boolean;
}

async function fetchExistingAutomation(
  haUrl: string,
  haToken: string,
  fetchFn: FetchFn,
): Promise<ExistingAutomation> {
  let res: any;
  try {
    res = await fetchFn(`${haUrl}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      headers: { Authorization: `Bearer ${haToken}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HaAutomationError("ha_unreachable", 502, "Home Assistant could not be reached");
  }
  if (res.status === 404) return { exists: false, managed: false };
  if (res.status === 401 || res.status === 403) {
    throw new HaAutomationError(
      "ha_token_cannot_create_automation",
      403,
      "The configured Home Assistant token is not allowed to manage automations",
    );
  }
  if (!res.ok) {
    throw new HaAutomationError("ha_automation_unsupported", 502, "Home Assistant rejected reading the automation config");
  }
  const config = await res.json().catch(() => null);
  return { exists: true, managed: isManagedApprovalAutomation(config) };
}

/** Read-only state probe for the console (never returns any secret). */
export async function getApprovalAutomationState(
  haUrl: string,
  haToken: string,
  fetchFn: FetchFn = fetch as FetchFn,
): Promise<{ exists: boolean; managed: boolean; haReachable: boolean }> {
  if (!haUrl || !haToken) return { exists: false, managed: false, haReachable: false };
  try {
    const state = await fetchExistingAutomation(haUrl, haToken, fetchFn);
    return { ...state, haReachable: true };
  } catch {
    return { exists: false, managed: false, haReachable: false };
  }
}

/**
 * Create or update the managed automation. Generates and stores (hashed)
 * a fresh callback secret ONLY when the HA write is about to happen, so a
 * refused/conflicting call never rotates a working secret. Never returns
 * or logs the secret.
 */
export async function createOrUpdateApprovalAutomation(opts: {
  haUrl: string;
  haToken: string;
  giltzaBaseUrl: string;
  fetchFn?: FetchFn;
}): Promise<{ automationId: string; created: boolean; updated: boolean }> {
  const { haUrl, haToken } = opts;
  const fetchFn = opts.fetchFn ?? (fetch as FetchFn);
  if (!haUrl || !haToken) {
    throw new HaAutomationError("ha_token_missing", 503, "Home Assistant connection is not configured");
  }
  const existing = await fetchExistingAutomation(haUrl, haToken, fetchFn);
  if (existing.exists && !existing.managed) {
    throw new HaAutomationError(
      "ha_automation_conflict",
      409,
      "An automation with this id already exists and was not created by Giltza; it will not be overwritten",
    );
  }

  const callbackSecret = randomBytes(32).toString("base64url");
  const config = buildApprovalAutomationConfig({ giltzaBaseUrl: opts.giltzaBaseUrl, callbackSecret });

  let res: any;
  try {
    res = await fetchFn(`${haUrl}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${haToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(config),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HaAutomationError("ha_unreachable", 502, "Home Assistant could not be reached");
  }
  if (res.status === 401 || res.status === 403) {
    throw new HaAutomationError(
      "ha_token_cannot_create_automation",
      403,
      "The configured Home Assistant token is not allowed to create automations",
    );
  }
  if (!res.ok) {
    throw new HaAutomationError("ha_automation_unsupported", 502, "Home Assistant rejected creating the automation");
  }
  // Persist only the hash — from here the HA automation is the sole holder
  // of the plaintext (inside the operator's own HA config).
  await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret(callbackSecret));
  return { automationId: APPROVAL_AUTOMATION_ID, created: !existing.exists, updated: existing.exists };
}

/** Probe helper re-exported for the notify-services endpoint shape tests. */
export { fetchHaServices };

/** Whether a callback secret hash is currently stored (automation created). */
export async function hasApprovalCallbackSecret(): Promise<boolean> {
  const v = (await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY).catch(() => null))?.trim();
  return !!v;
}
