/**
 * Pure (browser-safe) builder for the Giltza-managed Home Assistant
 * approval automation. Single source of truth for BOTH representations:
 * - the config Giltza creates/updates in HA via its config API
 *   (`buildApprovalAutomationConfig`, credential = generated callback
 *   secret passed as action data to the rest_command), and
 * - the manual-fallback YAML the operator can paste into HA
 *   (`buildManualApprovalAutomationYaml`): a `rest_command:` block for
 *   `configuration.yaml` (credential = the HA `!secret giltza_approval_auth`
 *   reference documented in DOCS.md — never a real secret or token) plus
 *   the automation block for `automations.yaml`, which contains NO
 *   credential and NO `!secret` (the HA UI automation editor rejects
 *   `!secret` tags there).
 *
 * Mechanism (Home Assistant core, verified against HA 2026.12):
 * - There is NO core automation action named `http_request` (that name
 *   belongs to ESPHome device actions); HA core rejects an automation
 *   action without a `<domain>.<name>` service format.
 * - The standard core mechanism is the RESTful Command integration:
 *   each `rest_command.<name>` entry in `configuration.yaml` exposes an
 *   action with a templated `url`, `method`, `headers`, `payload`,
 *   `content_type` and `timeout`. In HA 2026.12 core
 *   (`components/rest_command/services.py`) the URL, payload and every
 *   header value are rendered with `variables=service.data`, i.e. the
 *   data passed when calling the action from an automation.
 * - The integration has NO config flow in 2026.12 (its manifest carries
 *   no `config_flow`, and there is no `config_flow.py`), so the
 *   `rest_command` definitions cannot be created through the HA API —
 *   they are one-time manual YAML in `configuration.yaml`, applied with
 *   the `rest_command.reload` action (Developer tools → YAML → REST
 *   commands) or a restart. Giltza therefore PREFLIGHTS their existence
 *   (GET /api/services) before creating the automation and fails with
 *   `ha_rest_command_missing` instead of POSTing a broken automation.
 *
 * Credential per representation:
 * - Managed (auto-created): the dedicated callback secret is embedded
 *   ONLY in the auto-created automation config Giltza writes into the
 *   operator's own HA, as `data.authorization` ("Bearer …") passed to
 *   `rest_command.giltza_*`; the managed-flavour `rest_command`
 *   definition renders it into the `Authorization` header with
 *   `"{{ authorization }}"`. Giltza itself stores only the SHA-256 hash.
 * - Manual copy: the write-scope Giltza API token lives in HA
 *   `secrets.yaml` under `giltza_approval_auth` and is referenced as
 *   `Authorization: !secret giltza_approval_auth` ONLY inside the
 *   `configuration.yaml` `rest_command:` block. The copied automation
 *   block (for `automations.yaml`/the UI editor) carries no credential
 *   at all — it passes only `request_id` (the notification tag).
 * The two flavours use the same `rest_command.giltza_approve_open` /
 * `giltza_deny_open` service names but different definitions; install
 * the flavour matching how you create the automation (see DOCS.md).
 * The Giltza base URL likewise lives in the `rest_command` definitions
 * (templated with `{{ request_id }}`), not in the automation config.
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
 * RESTful Command service names the automations call. The full HA
 * action names are `rest_command.giltza_approve_open` /
 * `rest_command.giltza_deny_open`; these bare names are what
 * GET /api/services lists under the `rest_command` domain and what the
 * one-time `rest_command:` block in `configuration.yaml` must define.
 */
export const APPROVAL_REST_COMMAND_SERVICE_NAMES = [
  "giltza_approve_open",
  "giltza_deny_open",
] as const;
export const APPROVAL_REST_COMMAND_APPROVE_ACTION = `rest_command.${APPROVAL_REST_COMMAND_SERVICE_NAMES[0]}`;
export const APPROVAL_REST_COMMAND_DENY_ACTION = `rest_command.${APPROVAL_REST_COMMAND_SERVICE_NAMES[1]}`;

/**
 * Authorization value for the manual `rest_command:` block: an HA
 * secrets.yaml reference (DOCS.md manual path stores a write-scope
 * Giltza API token under this key). Emitted raw in YAML as a `!secret`
 * tag — never a real credential, and only in `configuration.yaml`,
 * never inside `automations.yaml`.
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

/** Every automation action name (`action:` value) anywhere in a config. */
export function collectApprovalAutomationActionNames(config: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (key === "action" && typeof value === "string") out.push(value);
        else walk(value);
      }
    }
  };
  walk(config);
  return out;
}

/**
 * True when a config still uses the pre-fix shape built around the
 * nonexistent core `http_request` action (the old builder). Such a
 * managed automation is broken on real HA and must be rewritten to the
 * `rest_command.*` shape on the next sync — never treated as unchanged.
 */
export function hasLegacyHttpRequestAction(config: unknown): boolean {
  return collectApprovalAutomationActionNames(config).includes("http_request");
}

/**
 * True when a config already has the current shape: both
 * `rest_command.giltza_*` callbacks present and no legacy `http_request`
 * action anywhere.
 */
export function isCurrentApprovalAutomationShape(config: unknown): boolean {
  const actions = collectApprovalAutomationActionNames(config);
  return (
    !actions.includes("http_request") &&
    actions.includes(APPROVAL_REST_COMMAND_APPROVE_ACTION) &&
    actions.includes(APPROVAL_REST_COMMAND_DENY_ACTION)
  );
}

/**
 * The one automation shape, parameterized only by how the callback
 * credential reaches the `rest_command`: listens for HA Companion
 * `mobile_app_notification_action` events (action giltza_approve_open /
 * giltza_deny_open, tag = request id — see admin-notify) and calls the
 * `rest_command.giltza_*` actions with the request id (and, for the
 * managed flavour only, the Bearer authorization) as action data.
 * Current HA syntax (`triggers`/`actions` plural, `action:` keys).
 * The callback URL itself lives in the `rest_command` definition in
 * `configuration.yaml` (templated with `{{ request_id }}`) — HA core
 * renders it with the data passed here — so the Giltza base URL is not
 * embedded in the automation config at all.
 */
function buildConfigWithRestCommands(opts: {
  /** Managed flavour only: full `Bearer …` value passed as data.authorization. */
  authorization?: string;
  description: string;
}): Record<string, unknown> {
  const callGiltza = (verb: "approve" | "deny") => {
    const service = verb === "approve" ? APPROVAL_REST_COMMAND_APPROVE_ACTION : APPROVAL_REST_COMMAND_DENY_ACTION;
    return {
      action: service,
      data: {
        request_id: "{{ trigger.event.data.tag }}",
        ...(opts.authorization ? { authorization: opts.authorization } : {}),
      },
    };
  };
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
 * HA (never returned by any endpoint or shown in the UI), as the
 * `data.authorization` passed to the `rest_command` actions.
 * `giltzaBaseUrl` is retained for call-site compatibility: the base URL
 * no longer appears in the automation config (it lives, templated with
 * `{{ request_id }}`, in the user's `rest_command:` definitions).
 */
export function buildApprovalAutomationConfig(opts: {
  giltzaBaseUrl: string;
  callbackSecret: string;
}): Record<string, unknown> {
  return buildConfigWithRestCommands({
    authorization: `Bearer ${opts.callbackSecret}`,
    description: CREATED_DESCRIPTION,
  });
}

/**
 * The manual equivalent of the created automation: identical triggers
 * and `rest_command` calls, but NO credential at all — it passes only
 * the request id, and the `Authorization` header comes from the HA
 * `!secret giltza_approval_auth` reference inside the separate
 * `configuration.yaml` `rest_command:` block (see
 * `buildManualApprovalRestCommandYaml`). Contains no secret, no
 * `!secret` and no `http_request`, so it validates in the HA UI editor.
 */
export function buildManualApprovalAutomationConfig(opts: {
  giltzaBaseUrl: string;
}): Record<string, unknown> {
  void opts.giltzaBaseUrl;
  return buildConfigWithRestCommands({ description: MANUAL_DESCRIPTION });
}

/**
 * The one-time `rest_command:` block for `configuration.yaml`, in the
 * flavour matching the automation representation:
 * - managed (`authorization: "{{ authorization }}"`): the auto-created
 *   automation passes the dedicated callback secret as action data and
 *   HA renders it into the Authorization header;
 * - manual (`Authorization: !secret giltza_approval_auth`): the header
 *   is the HA-secret-held write-scope Giltza API token.
 * Both URLs template the request id passed as action data. HA core
 * (2026.12 `components/rest_command/services.py`) renders url, payload
 * and header values with `variables=service.data`.
 */
function buildRestCommandYaml(opts: { giltzaBaseUrl: string; authorizationYaml: string }): string {
  const base = opts.giltzaBaseUrl.replace(/\/+$/, "");
  const entry = (verb: string) =>
    [
      `  giltza_${verb}_open:`,
      `    url: ${JSON.stringify(`${base}/api/giltza/open-requests/{{ request_id }}/${verb}`)}`,
      `    method: "post"`,
      `    headers:`,
      `      Authorization: ${opts.authorizationYaml}`,
      `      Content-Type: "application/json"`,
      `    payload: "{}"`,
      `    content_type: "application/json"`,
      `    timeout: 20`,
    ].join("\n");
  return ["rest_command:", entry("approve"), entry("deny"), ""].join("\n");
}

/** Managed-flavour `rest_command:` block (templated Authorization header). */
export function buildManagedApprovalRestCommandYaml(opts: { giltzaBaseUrl: string }): string {
  return buildRestCommandYaml({ giltzaBaseUrl: opts.giltzaBaseUrl, authorizationYaml: `"{{ authorization }}"` });
}

/** Manual-flavour `rest_command:` block (`!secret` Authorization header). */
export function buildManualApprovalRestCommandYaml(opts: { giltzaBaseUrl: string }): string {
  return buildRestCommandYaml({ giltzaBaseUrl: opts.giltzaBaseUrl, authorizationYaml: APPROVAL_MANUAL_SECRET_REF });
}

function yamlScalar(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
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
 * The copyable manual-fallback text for the "Copy automation" button:
 * TWO clearly separated blocks. Block 1 goes into `configuration.yaml`
 * (the `rest_command:` definitions, with the `!secret` Authorization
 * header; afterwards reload REST commands or restart HA). Block 2 goes
 * into `automations.yaml` via the HA UI editor (no `!secret`, no
 * credential — it calls the rest_command actions with the request id).
 */
export function buildManualApprovalAutomationYaml(opts: { giltzaBaseUrl: string }): string {
  const config = buildManualApprovalAutomationConfig(opts);
  const automationBody = yamlLines([config], 0).join("\n");
  const restBody = buildManualApprovalRestCommandYaml(opts).replace(/\n$/, "");
  return [
    "# Giltza approval automation (manual copy) — TWO blocks; paste each where it says:",
    "# 1) configuration.yaml — the rest_command definitions below (Authorization via",
    "#    the HA secret giltza_approval_auth; see DOCS.md). Afterwards reload the",
    "#    REST commands (Developer tools → YAML → REST commands) or restart Home Assistant.",
    "# 2) automations.yaml — the automation below, via the HA UI editor. It contains",
    "#    NO !secret and no credential; it only calls the two rest_command actions.",
    `# ── BLOCK 1 · configuration.yaml (rest_command) ──`,
    restBody,
    `# ── BLOCK 2 · automations.yaml (automation) ──`,
    automationBody,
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
