/**
 * Pure (browser-safe) builder for the Giltza-managed Home Assistant
 * approval automation. Single source of truth for BOTH representations:
 * - the config Giltza creates/updates in HA via its config API
 *   (`buildApprovalAutomationConfig`, credential = generated callback
 *   secret embedded as a Bearer token), and
 * - the manual-fallback YAML the operator saves as a separate file
 *   included from HA `configuration.yaml`
 *   (`buildManualApprovalAutomationYaml`, credential = the HA
 *   `!secret giltza_approval_auth` reference documented in DOCS.md —
 *   never a real secret or token). HA does not support `!secret` in the
 *   UI YAML editor for automations, so the manual copy deliberately does
 *   NOT target the UI-managed automations file.
 * The two differ ONLY in the Authorization representation and the
 * description (managed marker vs. manual copy); triggers, tag/action
 * parsing and callback URLs are built by the one function below.
 *
 * This module must stay free of node/server imports so the web console
 * (and the demo build) can import it directly.
 */

/** Fixed automation id (HA config endpoint `/api/config/automation/config/<id>`). */
export const APPROVAL_AUTOMATION_ID = "giltza_open_approvals";
export const APPROVAL_AUTOMATION_MARKER = "Managed by Giltza (giltza_open_approvals)";
export const APPROVAL_AUTOMATION_ALIAS = "Giltza: open approvals";

/** HA Companion action ids for approval requests (see DOCS.md automation). */
export const APPROVAL_ACTION_APPROVE = "giltza_approve_open";
export const APPROVAL_ACTION_DENY = "giltza_deny_open";

/**
 * Authorization value for the manual YAML: an HA secrets.yaml reference
 * (DOCS.md manual path stores a write-scope Giltza API token under this
 * key). Emitted raw in YAML as a `!secret` tag — never a real credential.
 */
export const APPROVAL_MANUAL_SECRET_REF = "!secret giltza_approval_auth";

const CREATED_DESCRIPTION =
  `${APPROVAL_AUTOMATION_MARKER}. Approves/denies Giltza guest open requests from HA Companion notification actions. Safe for Giltza to update; edit manually only if you also remove the marker.`;
const MANUAL_DESCRIPTION = "Manual copy of the Giltza-managed automation";

/** True when an existing automation config carries our marker. */
export function isManagedApprovalAutomation(config: unknown): boolean {
  if (!config || typeof config !== "object") return false;
  const c = config as Record<string, unknown>;
  const alias = typeof c.alias === "string" ? c.alias : "";
  const description = typeof c.description === "string" ? c.description : "";
  return alias === APPROVAL_AUTOMATION_ALIAS || description.includes(APPROVAL_AUTOMATION_MARKER);
}

/**
 * The one automation shape, parameterized only by how the callback
 * credential is represented: listens for HA Companion
 * `mobile_app_notification_action` events (action giltza_approve_open /
 * giltza_deny_open, tag = request id — see admin-notify) and calls back
 * into Giltza's approve/deny endpoints. Current HA syntax
 * (`triggers`/`actions` plural, `http_request` action).
 */
function buildConfigWithAuthorization(opts: {
  giltzaBaseUrl: string;
  authorization: string;
  description: string;
}): Record<string, unknown> {
  const base = opts.giltzaBaseUrl.replace(/\/+$/, "");
  const callGiltza = (verb: "approve" | "deny") => ({
    action: "http_request",
    method: "POST",
    url: `${base}/api/giltza/open-requests/{{ trigger.event.data.tag }}/${verb}`,
    headers: {
      Authorization: opts.authorization,
      "Content-Type": "application/json",
    },
    content_type: "application/json",
    payload: "{}",
    timeout: 20,
  });
  return {
    id: APPROVAL_AUTOMATION_ID,
    alias: APPROVAL_AUTOMATION_ALIAS,
    description: opts.description,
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

/**
 * The automation config Giltza creates/updates in HA: the callback
 * secret is embedded ONLY in the config written to the operator's own
 * HA (never returned by any endpoint or shown in the UI).
 */
export function buildApprovalAutomationConfig(opts: {
  giltzaBaseUrl: string;
  callbackSecret: string;
}): Record<string, unknown> {
  return buildConfigWithAuthorization({
    giltzaBaseUrl: opts.giltzaBaseUrl,
    authorization: `Bearer ${opts.callbackSecret}`,
    description: CREATED_DESCRIPTION,
  });
}

/**
 * The manual equivalent of the created config: identical shape, but the
 * credential is the HA `!secret giltza_approval_auth` reference (a
 * write-scope Giltza API token the operator keeps in HA secrets.yaml,
 * per DOCS.md). Contains NO real secret or token.
 */
export function buildManualApprovalAutomationConfig(opts: {
  giltzaBaseUrl: string;
}): Record<string, unknown> {
  return buildConfigWithAuthorization({
    giltzaBaseUrl: opts.giltzaBaseUrl,
    authorization: APPROVAL_MANUAL_SECRET_REF,
    description: MANUAL_DESCRIPTION,
  });
}

function yamlScalar(value: unknown): string {
  if (typeof value === "string") {
    // The !secret reference must stay a raw YAML tag, not a quoted string.
    return value === APPROVAL_MANUAL_SECRET_REF ? value : JSON.stringify(value);
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "null";
  return JSON.stringify(String(value));
}

/** Minimal YAML emitter for the fixed automation shape above. */
function yamlLines(node: unknown, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (Array.isArray(node)) {
    if (node.length === 0) return [`${pad}[]`];
    const out: string[] = [];
    for (const item of node) {
      if (item && typeof item === "object") {
        const sub = yamlLines(item, indent + 2);
        out.push(`${pad}- ${sub[0]!.slice(indent + 2)}`, ...sub.slice(1));
      } else {
        out.push(`${pad}- ${yamlScalar(item)}`);
      }
    }
    return out;
  }
  if (node && typeof node === "object") {
    const out: string[] = [];
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (Array.isArray(value) && value.length === 0) {
        out.push(`${pad}${key}: []`);
      } else if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) {
        out.push(`${pad}${key}: {}`);
      } else if (value && typeof value === "object") {
        out.push(`${pad}${key}:`, ...yamlLines(value, indent + 2));
      } else {
        out.push(`${pad}${key}: ${yamlScalar(value)}`);
      }
    }
    return out;
  }
  return [`${pad}${yamlScalar(node)}`];
}

/**
 * The copyable manual-fallback YAML (a one-entry list meant to be the
 * whole content of a separate included file) for the "Copy automation"
 * button: same fixed id, triggers and callbacks as the auto-created
 * automation, with the documented HA secret reference instead of any
 * real credential. The header must send the operator to a separate
 * file included from `configuration.yaml`: HA rejects `!secret` in the
 * UI YAML editor for automations ("unknown scalar tag"), while its
 * startup YAML processor resolves `!secret` in a separately included
 * file (HA docs, "Secrets in automations and scripts").
 */
export function buildManualApprovalAutomationYaml(opts: { giltzaBaseUrl: string }): string {
  const config = buildManualApprovalAutomationConfig(opts);
  const body = yamlLines([config], 0).join("\n");
  return [
    "# Giltza approval automation (manual copy) — save this content as a separate file",
    "# in your Home Assistant configuration directory (suggested: automations-giltza.yaml).",
    "# Do not add it to the UI-managed automations file: HA does not support !secret there.",
    "# In configuration.yaml, alongside your existing UI automations include, add:",
    "#   automation giltza: !include automations-giltza.yaml",
    "# Then reload automations (Settings > Tools > YAML > Automations) or restart HA.",
    "# Requires the HA secret giltza_approval_auth (see the manual instructions in DOCS.md).",
    body,
    "",
  ].join("\n");
}

/**
 * Whether a save-time automation-sync outcome means "the guest access
 * was saved but the HA automation is not in place": ANY non-success
 * status the API returns (`status: "failed"` — permission, conflict,
 * unsupported endpoint, unreachable, missing token — or an explicit
 * `warning: true`). Success/unchanged/skipped outcomes are not failures.
 */
export function isApprovalAutomationSyncFailure(
  sync: { status?: string | null; warning?: boolean } | null | undefined,
): boolean {
  if (!sync) return false;
  return sync.status === "failed" || sync.warning === true;
}
