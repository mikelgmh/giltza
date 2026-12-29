import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { resolveHaConfig, json } from "@/shared/giltza";
import { getEffectiveConfig } from "@/shared/setup";
import {
  createOrUpdateApprovalAutomation,
  getApprovalAutomationState,
  getApprovalAutomationSyncState,
  recordApprovalAutomationSync,
  hasApprovalCallbackSecret,
  HaAutomationError,
  APPROVAL_AUTOMATION_WARNING_CODES,
  APPROVAL_AUTOMATION_ID,
} from "@/shared/ha-automation";

async function requireAdmin(request: Request, cookies: any, clientAddress?: string): Promise<Response | null> {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  return null;
}

function automationBody(
  state: { exists: boolean; managed: boolean; haReachable: boolean; legacyHttpRequest: boolean },
  callbackSecretSet: boolean,
  sync: { status: string; code: string | null; warning: boolean },
) {
  return {
    automationId: APPROVAL_AUTOMATION_ID,
    exists: state.exists,
    managed: state.managed,
    haReachable: state.haReachable,
    // A managed automation still carrying the broken pre-fix
    // `http_request` actions must never read as ok: report it as a
    // failed (warning) sync so the console prompts a retry, which
    // rewrites it to the current rest_command shape.
    legacyHttpRequest: state.legacyHttpRequest,
    callbackSecretSet,
    // Last automatic save-sync outcome (persisted): the console warning
    // shows only when this failed for a genuinely-cannot-create reason.
    automationSync: syncBody(
      state.legacyHttpRequest ? { status: "failed", code: "ha_automation_unsupported", warning: true } : sync,
    ),
  };
}

function syncBody(sync: { status: string; code: string | null; warning: boolean }) {
  return {
    status: sync.status,
    automationId: APPROVAL_AUTOMATION_ID,
    ...(sync.code ? { code: sync.code } : {}),
    warning: sync.warning,
  };
}

/**
 * Admin-session only. GET: does our managed automation exist (and does a
 * callback secret hash exist), plus the persisted outcome of the last
 * automatic save-sync (`automationSync`, warning only for
 * genuinely-cannot-create failures). POST: explicit retry used only
 * inside the console failure warning — the normal path creates/updates
 * the automation automatically when an approval guest is saved (see
 * `syncApprovalAutomationOnSave`).
 * Body: `{ giltzaBaseUrl?: string }` — base HA can reach Giltza at
 * (defaults to the configured public URL, else the request origin);
 * validated as a bare http(s) origin. Error codes:
 * `ha_token_missing` (503), `ha_token_cannot_create_automation` (403),
 * `ha_automation_conflict` (409, foreign automation at our id, untouched),
 * `ha_rest_command_missing` (502, the required `rest_command.giltza_*`
 * actions are not defined in HA `configuration.yaml` yet — nothing is
 * POSTed), `ha_automation_unsupported` (502), `ha_unreachable` (502).
 * No secret is ever returned.
 */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  const denied = await requireAdmin(request, cookies, clientAddress);
  if (denied) return denied;
  const { url, token } = await resolveHaConfig();
  const state = await getApprovalAutomationState(url, token);
  return json(automationBody(state, await hasApprovalCallbackSecret(), await getApprovalAutomationSyncState()));
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const denied = await requireAdmin(request, cookies, clientAddress);
  if (denied) return denied;

  let body: any = {};
  try {
    const text = await request.text();
    body = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  let giltzaBaseUrl = "";
  if (body.giltzaBaseUrl !== undefined && body.giltzaBaseUrl !== null && String(body.giltzaBaseUrl).trim() !== "") {
    const raw = String(body.giltzaBaseUrl).trim();
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return json({ error: "giltzaBaseUrl must be a valid http(s) URL", code: "invalid_body" }, 400);
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username || parsed.password || parsed.search || parsed.hash
    ) {
      return json({ error: "giltzaBaseUrl must be a bare http(s) origin", code: "invalid_body" }, 400);
    }
    giltzaBaseUrl = parsed.origin;
  }
  if (!giltzaBaseUrl) {
    try {
      const external = (await getEffectiveConfig()).externalUrl;
      giltzaBaseUrl = external && external.trim() !== "" ? external.trim().replace(/\/+$/, "") : new URL(request.url).origin;
    } catch {
      giltzaBaseUrl = new URL(request.url).origin;
    }
  }

  const { url, token } = await resolveHaConfig();
  try {
    const result = await createOrUpdateApprovalAutomation({ haUrl: url, haToken: token, giltzaBaseUrl });
    await recordApprovalAutomationSync({
      status: result.created ? "created" : "updated",
      automationId: result.automationId,
      warning: false,
    });
    return json({ automationId: result.automationId, created: result.created, updated: result.updated }, 201);
  } catch (e) {
    if (e instanceof HaAutomationError) {
      await recordApprovalAutomationSync({
        status: "failed",
        automationId: APPROVAL_AUTOMATION_ID,
        code: e.code,
        error: e.message,
        warning: APPROVAL_AUTOMATION_WARNING_CODES.has(e.code),
      });
      return json({ error: e.message, code: e.code }, e.status);
    }
    await recordApprovalAutomationSync({
      status: "failed",
      automationId: APPROVAL_AUTOMATION_ID,
      code: "ha_automation_unsupported",
      error: "Home Assistant automation could not be created",
      warning: true,
    });
    return json({ error: "Home Assistant automation could not be created", code: "ha_automation_unsupported" }, 502);
  }
};
