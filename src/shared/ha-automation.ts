import { randomBytes } from "node:crypto";
import { getConfig, setConfig } from "@/db/config";
import { resolveHaConfig } from "./giltza";
import { fetchHaServices } from "./ha-client";
import {
  APPROVAL_CALLBACK_SECRET_CONFIG_KEY,
  hashApprovalCallbackSecret,
} from "./open-request-service";
import {
  buildApprovalAutomationConfig,
  hasLegacyHttpRequestAction,
  isCurrentApprovalAutomationShape,
  isManagedApprovalAutomation,
  APPROVAL_AUTOMATION_ID,
  APPROVAL_REST_COMMAND_SERVICE_NAMES,
} from "./approval-automation";

/**
 * Giltza-managed Home Assistant automation for approval requests.
 *
 * Fixed automation id `giltza_open_approvals` (HA config endpoint
 * `/api/config/automation/config/<id>`) with a marker alias/description.
 * The automation calls the core `rest_command.giltza_approve_open` /
 * `rest_command.giltza_deny_open` actions (there is no core
 * `http_request` action; HA 2026.12 has no config flow for RESTful
 * Command, so those definitions are one-time manual YAML in
 * `configuration.yaml`). Saving a guest access with approval ON
 * automatically syncs it (`syncApprovalAutomationOnSave`, called after
 * a successful create/edit; the explicit POST endpoint remains as the
 * retry inside the failure warning). Safety rules:
 * - no automation at our id            -> create it;
 * - automation at our id WITH marker  -> ours: leave it untouched only
 *   when it already has the current `rest_command.*` shape and its
 *   embedded callback secret still matches the stored hash; the old
 *   `http_request`-shaped config is recognised as legacy and rewritten
 *   to the new shape (reusing the matching secret) instead of being
 *   treated as unchanged, and any other managed drift is updated in
 *   place (reusing the secret when it still matches);
 * - automation at our id WITHOUT it   -> refuse (409
 *   `ha_automation_conflict`): it is foreign/user content, never overwritten.
 *
 * Preflight: before any create/update/unchanged claim, the required
 * `rest_command` services must exist in HA (GET /api/services). When
 * they do not (e.g. an HA with no `rest_command:` block configured yet)
 * the sync fails with `ha_rest_command_missing` (warning + manual
 * instructions link) and nothing is POSTed — a broken automation is
 * never claimed as created. The callback URL/base now lives in the
 * user's `rest_command` definitions, so a changed Giltza public URL is
 * applied by editing that block in `configuration.yaml`, not here.
 *
 * Credential: creation (and an explicit forced re-create) generates a
 * fresh dedicated callback secret. Only its SHA-256 hash is stored in
 * Giltza (config `approval_callback_secret_hash`); the plaintext is
 * embedded ONLY in the HA automation config Giltza writes to the
 * operator's own HA (the same trust domain that already holds the HA
 * token Giltza uses), as the `data.authorization` ("Bearer …") passed
 * to the `rest_command` actions and rendered by HA into the
 * Authorization header; it is never returned by any endpoint, logged,
 * or shown in the UI. Its scope is approve/deny of open requests and
 * nothing else; a forced re-create rotates it (the old plaintext stops
 * working), while the automatic save sync is a no-op when unchanged.
 * The manual YAML path (DOCS.md) instead uses a write-scope Giltza API
 * token kept in HA `secrets.yaml`, referenced only from the
 * `configuration.yaml` `rest_command:` block.
 */
// The automation shape itself (fixed id, marker, config builder and the
// manual YAML) lives in the pure `./approval-automation` module — the
// single source of truth shared by this server sync and the console's
// "Copy automation" button. Re-exported here for existing importers.
export {
  APPROVAL_AUTOMATION_ID,
  APPROVAL_AUTOMATION_MARKER,
  APPROVAL_AUTOMATION_ALIAS,
  APPROVAL_MANUAL_SECRET_REF,
  APPROVAL_REST_COMMAND_SERVICE_NAMES,
  APPROVAL_REST_COMMAND_APPROVE_ACTION,
  APPROVAL_REST_COMMAND_DENY_ACTION,
  buildApprovalAutomationConfig,
  buildManualApprovalAutomationConfig,
  buildManualApprovalAutomationYaml,
  buildManagedApprovalRestCommandYaml,
  buildManualApprovalRestCommandYaml,
  hasLegacyHttpRequestAction,
  isApprovalAutomationSyncFailure,
  isCurrentApprovalAutomationShape,
  isManagedApprovalAutomation,
} from "./approval-automation";

export type HaAutomationErrorCode =
  | "ha_token_missing"
  | "ha_token_cannot_create_automation"
  | "ha_automation_unsupported"
  | "ha_automation_conflict"
  | "ha_rest_command_missing"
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

type FetchFn = (input: any, init?: any) => Promise<any>;

interface ExistingAutomation {
  exists: boolean;
  managed: boolean;
  /** Managed automation still using the broken pre-fix `http_request` shape. */
  legacyHttpRequest: boolean;
  config: unknown;
}

async function fetchExistingAutomation(
  haUrl: string,
  haToken: string,
  fetchFn: FetchFn,
  timeoutMs = 10_000,
): Promise<ExistingAutomation> {
  let res: any;
  try {
    res = await fetchFn(`${haUrl}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      headers: { Authorization: `Bearer ${haToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HaAutomationError("ha_unreachable", 502, "Home Assistant could not be reached");
  }
  if (res.status === 404) return { exists: false, managed: false, legacyHttpRequest: false, config: null };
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
  const managed = isManagedApprovalAutomation(config);
  return {
    exists: true,
    managed,
    legacyHttpRequest: managed && hasLegacyHttpRequestAction(config),
    config,
  };
}

/**
 * Read-only state probe for the console (never returns any secret).
 * `legacyHttpRequest` flags a managed automation still carrying the
 * broken pre-fix `http_request` actions: such an automation must never
 * be reported as ok/unchanged — the next sync rewrites it.
 */
export async function getApprovalAutomationState(
  haUrl: string,
  haToken: string,
  fetchFn: FetchFn = fetch as FetchFn,
): Promise<{ exists: boolean; managed: boolean; haReachable: boolean; legacyHttpRequest: boolean }> {
  if (!haUrl || !haToken) return { exists: false, managed: false, haReachable: false, legacyHttpRequest: false };
  try {
    const state = await fetchExistingAutomation(haUrl, haToken, fetchFn);
    return { exists: state.exists, managed: state.managed, haReachable: true, legacyHttpRequest: state.legacyHttpRequest };
  } catch {
    return { exists: false, managed: false, haReachable: false, legacyHttpRequest: false };
  }
}

/**
 * Preflight: the `rest_command.giltza_*` actions the automation calls
 * must actually exist in HA (GET /api/services lists
 * `{domain, services: {name: …}}` entries). RESTful Command has no
 * config flow / creation API in HA 2026.12, so when they are missing
 * the sync fails with `ha_rest_command_missing` (warning + manual
 * instructions) instead of POSTing an automation HA would only ever
 * fail at runtime. Failures map like the other HA calls (network ->
 * `ha_unreachable`, 401/403 -> `ha_token_cannot_create_automation`,
 * other/unparsable -> `ha_automation_unsupported`).
 */
async function assertApprovalRestCommandsPresent(opts: {
  haUrl: string;
  haToken: string;
  fetchFn: FetchFn;
  timeoutMs?: number;
}): Promise<void> {
  let res: any;
  try {
    res = await opts.fetchFn(`${opts.haUrl}/api/services`, {
      headers: { Authorization: `Bearer ${opts.haToken}` },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch {
    throw new HaAutomationError("ha_unreachable", 502, "Home Assistant could not be reached");
  }
  if (res.status === 401 || res.status === 403) {
    throw new HaAutomationError(
      "ha_token_cannot_create_automation",
      403,
      "The configured Home Assistant token is not allowed to manage automations",
    );
  }
  if (!res.ok) {
    throw new HaAutomationError("ha_automation_unsupported", 502, "Home Assistant rejected reading the services list");
  }
  const raw = await res.json().catch(() => null);
  if (!Array.isArray(raw)) {
    throw new HaAutomationError("ha_automation_unsupported", 502, "Home Assistant rejected reading the services list");
  }
  const present = new Set<string>();
  for (const entry of raw as Array<{ domain?: unknown; services?: Record<string, unknown> }>) {
    if (entry?.domain !== "rest_command" || !entry.services || typeof entry.services !== "object") continue;
    for (const name of Object.keys(entry.services)) present.add(name);
  }
  const missing = APPROVAL_REST_COMMAND_SERVICE_NAMES.filter((name) => !present.has(name));
  if (missing.length > 0) {
    throw new HaAutomationError(
      "ha_rest_command_missing",
      502,
      "Home Assistant is missing the required rest_command actions (rest_command.giltza_approve_open / rest_command.giltza_deny_open): add the rest_command block to configuration.yaml and reload or restart Home Assistant (see the manual instructions), then retry",
    );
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

  // Preflight BEFORE generating/storing any secret or POSTing: without
  // the rest_command actions the automation could never call back.
  await assertApprovalRestCommandsPresent({ haUrl, haToken, fetchFn });

  const callbackSecret = randomBytes(32).toString("base64url");
  const config = buildApprovalAutomationConfig({ giltzaBaseUrl: opts.giltzaBaseUrl, callbackSecret });
  await postApprovalAutomationConfig({ haUrl, haToken, config, fetchFn });
  // Persist only the hash — from here the HA automation is the sole holder
  // of the plaintext (inside the operator's own HA config).
  await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret(callbackSecret));
  return { automationId: APPROVAL_AUTOMATION_ID, created: !existing.exists, updated: existing.exists };
}

/** POST the automation config to HA, mapping failures to HaAutomationError. */
async function postApprovalAutomationConfig(opts: {
  haUrl: string;
  haToken: string;
  config: Record<string, unknown>;
  fetchFn: FetchFn;
  timeoutMs?: number;
}): Promise<void> {
  let res: any;
  try {
    res = await opts.fetchFn(`${opts.haUrl}/api/config/automation/config/${APPROVAL_AUTOMATION_ID}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.haToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(opts.config),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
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
}

// ── Automatic sync after saving an approval access ─────────────────────────

/** Config key holding the last automatic-sync outcome code ("ok" or a failure code). */
export const APPROVAL_AUTOMATION_SYNC_CONFIG_KEY = "approval_automation_sync";

/**
 * Failure codes that mean "Giltza genuinely cannot create/update the HA
 * automation" — the console shows the warning + manual-instructions link
 * only for these (never for success/unchanged, never just because the
 * token was not probed yet).
 */
export const APPROVAL_AUTOMATION_WARNING_CODES: ReadonlySet<string> = new Set([
  "ha_token_cannot_create_automation",
  "ha_automation_conflict",
  "ha_automation_unsupported",
  "ha_rest_command_missing",
]);

export interface ApprovalAutomationSyncResult {
  status: "created" | "updated" | "unchanged" | "failed" | "skipped";
  automationId: string;
  /** Failure code (only when status is "failed"). Never a secret. */
  code?: string;
  error?: string;
  /** True only for genuinely-cannot-create failures (see WARNING_CODES). */
  warning: boolean;
}

/** Persist the outcome of an automation sync/create attempt (best-effort). */
export async function recordApprovalAutomationSync(result: ApprovalAutomationSyncResult): Promise<void> {
  try {
    if (result.status === "skipped") return;
    await setConfig(
      APPROVAL_AUTOMATION_SYNC_CONFIG_KEY,
      result.status === "failed" ? (result.code ?? "ha_automation_unsupported") : "ok",
    );
  } catch {}
}

/** Last recorded sync outcome, for the console warning state. */
export async function getApprovalAutomationSyncState(): Promise<{
  status: string;
  code: string | null;
  warning: boolean;
}> {
  const raw = (await getConfig(APPROVAL_AUTOMATION_SYNC_CONFIG_KEY).catch(() => null))?.trim() ?? "";
  if (raw === "" || raw === "ok") return { status: raw === "ok" ? "ok" : "never", code: null, warning: false };
  return { status: "failed", code: raw, warning: APPROVAL_AUTOMATION_WARNING_CODES.has(raw) };
}

function collectStringValues(node: unknown, out: string[]): void {
  if (typeof node === "string") {
    out.push(node);
  } else if (Array.isArray(node)) {
    for (const v of node) collectStringValues(v, out);
  } else if (node && typeof node === "object") {
    for (const v of Object.values(node as Record<string, unknown>)) collectStringValues(v, out);
  }
}

/** Bearer secrets embedded in an existing automation config (never exposed). */
function extractEmbeddedBearerSecrets(config: unknown): string[] {
  const strings: string[] = [];
  collectStringValues(config, strings);
  const secrets: string[] = [];
  for (const s of strings) {
    const m = /^Bearer\s+(.+)$/.exec(s.trim());
    if (m) secrets.push(m[1]!.trim());
  }
  return secrets;
}

/**
 * NOTE: there is deliberately no base-URL drift check anymore. The
 * current automation config embeds no Giltza URL (the URL lives,
 * templated with `{{ request_id }}`, in the user's `rest_command:`
 * definitions in `configuration.yaml`), so a moved public URL is
 * applied by editing that block — the automation itself only needs a
 * rewrite when its shape or its embedded callback secret drifted.
 */

// Serialize automatic syncs in-process: concurrent guest saves must not
// race to create duplicate automations (HA would only ever hold the one
// fixed id, but secret rotations could interleave).
let syncTail: Promise<unknown> = Promise.resolve();

/**
 * Automatic automation sync triggered by saving a guest access with
 * approval ON (create or edit). Idempotent: when our managed automation
 * already exists in the current `rest_command.*` shape and its embedded
 * callback secret still matches the stored hash, nothing is rewritten.
 * Absent -> create (fresh secret). Foreign content at our id ->
 * refused, never overwritten. A managed automation in the legacy
 * `http_request` shape (or otherwise drifted) is rewritten to the
 * current shape reusing the matching secret when it still matches.
 * Before anything is claimed created/updated/unchanged, the required
 * `rest_command` services are preflighted: when they are missing the
 * sync fails with `ha_rest_command_missing` and nothing is POSTed.
 *
 * Never throws: failures come back as `{status:"failed", code, warning}`
 * so the guest save itself always succeeds; `warning` is true only for
 * genuinely-cannot-create outcomes. The outcome is also persisted
 * (`recordApprovalAutomationSync`) so the console warning state survives
 * navigation and disappears after a later successful sync.
 */
export async function syncApprovalAutomationOnSave(opts: {
  giltzaBaseUrl?: string | null;
  haUrl?: string;
  haToken?: string;
  fetchFn?: FetchFn;
  /** Per-call HA timeout (default 5s: a save must not stall on a sick HA). */
  timeoutMs?: number;
}): Promise<ApprovalAutomationSyncResult> {
  const run = async (): Promise<ApprovalAutomationSyncResult> => {
    const base = (opts.giltzaBaseUrl ?? "").trim().replace(/\/+$/, "");
    if (!base) {
      return { status: "skipped", automationId: APPROVAL_AUTOMATION_ID, warning: false };
    }
    let haUrl = opts.haUrl;
    let haToken = opts.haToken;
    if (haUrl === undefined || haToken === undefined) {
      const resolved = await resolveHaConfig().catch(() => ({ url: "", token: "" }));
      haUrl = haUrl ?? resolved.url;
      haToken = haToken ?? resolved.token;
    }
    const fetchFn = opts.fetchFn ?? (fetch as FetchFn);
    const fail = (code: string, error: string): ApprovalAutomationSyncResult => ({
      status: "failed",
      automationId: APPROVAL_AUTOMATION_ID,
      code,
      error,
      warning: APPROVAL_AUTOMATION_WARNING_CODES.has(code),
    });
    try {
      if (!haUrl || !haToken) {
        const result = fail("ha_token_missing", "Home Assistant connection is not configured");
        await recordApprovalAutomationSync(result);
        return result;
      }
      const existing = await fetchExistingAutomation(haUrl, haToken, fetchFn, opts.timeoutMs ?? 5_000);
      if (existing.exists && !existing.managed) {
        const result = fail(
          "ha_automation_conflict",
          "An automation with this id already exists and was not created by Giltza; it will not be overwritten",
        );
        await recordApprovalAutomationSync(result);
        return result;
      }
      // Preflight BEFORE any created/updated/unchanged claim or POST:
      // the rest_command actions the automation calls must exist in HA.
      // Throws HaAutomationError (mapped by the catch below), e.g.
      // ha_rest_command_missing when configuration.yaml has no
      // giltza rest_command block yet.
      await assertApprovalRestCommandsPresent({ haUrl, haToken, fetchFn, timeoutMs: opts.timeoutMs ?? 5_000 });
      if (existing.exists && existing.managed) {
        const storedHash = (await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY).catch(() => null))?.trim() ?? "";
        const matchingSecret = storedHash
          ? extractEmbeddedBearerSecrets(existing.config).find((s) => hashApprovalCallbackSecret(s) === storedHash)
          : undefined;
        if (matchingSecret && isCurrentApprovalAutomationShape(existing.config)) {
          const result: ApprovalAutomationSyncResult = {
            status: "unchanged",
            automationId: APPROVAL_AUTOMATION_ID,
            warning: false,
          };
          await recordApprovalAutomationSync(result);
          return result;
        }
        if (matchingSecret) {
          // Legacy `http_request` shape (or other drift): rewrite to the
          // current rest_command shape reusing the same secret.
          const config = buildApprovalAutomationConfig({ giltzaBaseUrl: base, callbackSecret: matchingSecret });
          await postApprovalAutomationConfig({ haUrl, haToken, config, fetchFn, timeoutMs: opts.timeoutMs ?? 5_000 });
          const result: ApprovalAutomationSyncResult = {
            status: "updated",
            automationId: APPROVAL_AUTOMATION_ID,
            warning: false,
          };
          await recordApprovalAutomationSync(result);
          return result;
        }
      }
      const callbackSecret = randomBytes(32).toString("base64url");
      const config = buildApprovalAutomationConfig({ giltzaBaseUrl: base, callbackSecret });
      await postApprovalAutomationConfig({ haUrl, haToken, config, fetchFn, timeoutMs: opts.timeoutMs ?? 5_000 });
      await setConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY, hashApprovalCallbackSecret(callbackSecret));
      const result: ApprovalAutomationSyncResult = {
        status: existing.exists ? "updated" : "created",
        automationId: APPROVAL_AUTOMATION_ID,
        warning: false,
      };
      await recordApprovalAutomationSync(result);
      return result;
    } catch (e) {
      const result =
        e instanceof HaAutomationError
          ? fail(e.code, e.message)
          : fail("ha_automation_unsupported", "Home Assistant automation could not be synced");
      await recordApprovalAutomationSync(result);
      return result;
    }
  };
  const queued = syncTail.then(run, run);
  syncTail = queued.catch(() => undefined);
  return queued;
}

/** Probe helper re-exported for the notify-services endpoint shape tests. */
export { fetchHaServices };

/** Whether a callback secret hash is currently stored (automation created). */
export async function hasApprovalCallbackSecret(): Promise<boolean> {
  const v = (await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY).catch(() => null))?.trim();
  return !!v;
}
