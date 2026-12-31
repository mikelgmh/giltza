import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { getGuestBySlug } from "@/db";
import { APP_VERSION } from "@/env";
import type { ApiTokenScope } from "@/db/api-tokens";
import { authenticateApiTokenForScopes } from "@/shared/api-auth";
import { ACTIVITY_TOTAL_HEADER, activityResponse } from "@/shared/activity-api";
import { createDeviceFromBody, discoverDevices, listDevicesPage, listDevicesWithState, renameDeviceFromBody } from "@/shared/device-api";
import {
  apiTokenActor,
  createGuestFromBody,
  deleteGuestCore,
  guestWithMeta,
  listGuestsPage,
  listGuestsWithMeta,
  patchGuestActive,
  regenerateGuest,
  resetGuestUsesCore,
  revokeGuestPasskeyCore,
  setCustomGuestSlug,
  unlinkGuestDevicesCore,
  updateGuestFromBody,
  type AuditActor,
  type CoreResult,
} from "@/shared/guest-api";
import { getClientIp } from "@/shared/giltza";
import { decideOpenRequestAudited, listOpenRequestsForApi } from "@/shared/open-request-service";
import { buildSetupStatusRedacted, buildStatus } from "@/shared/status-api";

/**
 * MCP (Model Context Protocol) server over stateless Streamable HTTP,
 * mounted at `/mcp`. Same Bearer API tokens and scopes as `/api/v1`
 * (Phase 3 capabilities): read/write tokens see the read tools (write adds
 * mutations), `approve` tokens see only the open-request tools — tool
 * visibility follows the token scope in `tools/list`. All operations
 * delegate to the shared cores behind the REST surfaces.
 */

const WRITE_TOOLS = new Set(["create_guest", "update_guest", "delete_guest", "set_guest_active", "regenerate_guest_link", "set_custom_link", "create_device", "rename_device", "unlink_guest_devices", "revoke_guest_passkey", "reset_guest_uses"]);

/** Phase 3: decision tools exist only for the dedicated `approve` scope. */
const APPROVE_TOOLS = new Set(["approve_open_request", "deny_open_request"]);

const textResult = (value: unknown) => ({
  content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }],
});

const errorResult = (error: string, code: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: JSON.stringify({ error, code }) }],
});

const fromCore = (result: CoreResult<any>) =>
  result.ok ? textResult(result.body) : errorResult(result.error, result.code);

const slugSchema = z.string().min(1).describe("Guest slug (personal-link identifier, e.g. from list_guests)");

// T10: structured schedule (was a free-form record). Field formats mirror
// the shared validator in db/guests.ts, which create_guest also runs for
// the cross-field rules (once end-after-start, required times/days).
const guestScheduleSchema = z
  .object({
    mode: z.enum(["once", "daily", "weekdays", "custom"]).describe("Schedule mode"),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional()
      .describe("YYYY-MM-DD (required for mode once; optional valid-from for recurring modes)"),
    startTime: z
      .string()
      .regex(/^([0-9]|[01][0-9]|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
      .nullable()
      .optional()
      .describe("HH:MM 24h (required for daily/weekdays/custom)"),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional()
      .describe("YYYY-MM-DD (mode once: defaults to startDate)"),
    endTime: z
      .string()
      .regex(/^([0-9]|[01][0-9]|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
      .nullable()
      .optional()
      .describe("HH:MM 24h (required for daily/weekdays/custom)"),
    days: z
      .array(z.number().int().min(0).max(6))
      .nullable()
      .optional()
      .describe("Weekdays 0=Monday..6=Sunday (required, non-empty, for mode custom)"),
  })
  .nullable()
  .optional()
  .describe(
    "Optional access schedule. Mode once needs a valid startDate with end after start; daily/weekdays/custom need startTime+endTime (overnight allowed); custom also needs non-empty days. Invalid schedules are rejected (invalid_schedule), never stored as permanent access",
  );

function registerTools(server: McpServer, scope: ApiTokenScope, actor: AuditActor): void {
  // Phase 3 capabilities (not a hierarchy): approve tokens see ONLY the
  // open-request tools; read/write see the read tools; write sees mutations.
  const canRead = scope !== "approve";
  const canWrite = scope === "write";
  const canApprove = scope === "approve";
  // T16: read-scope tokens receive the read projection (no guest slug, no
  // exact geofence coordinates); write tokens keep the full payload.
  const guestView = scope === "write" ? "full" : "read";

  if (canRead) {
    server.registerTool(
      "list_guests",
      {
        description: "List guest passes with derived validity, expiry, active flag and granted doors. With no params returns the full list; supply limit/offset/q/active/valid for a filtered page ({rows,total,limit,offset}). q matches name (plus slug for write tokens only).",
        inputSchema: {
          limit: z.number().int().min(1).max(100).optional(),
          offset: z.number().int().min(0).optional(),
          q: z.string().optional().describe("Case-insensitive substring over the guest name (and slug for write tokens)"),
          active: z.boolean().optional(),
          valid: z.boolean().optional().describe("True = currently usable (active and not expired/outside schedule)"),
        },
      },
      async ({ limit, offset, q, active, valid }) => {
        if (limit === undefined && offset === undefined && q === undefined && active === undefined && valid === undefined) {
          return textResult(await listGuestsWithMeta(guestView));
        }
        return textResult(await listGuestsPage({ limit: limit ?? 100, offset: offset ?? 0, q, active, valid }, guestView));
      },
    );

    server.registerTool(
      "get_guest",
      { description: "Get one guest pass by slug, with validity and granted doors.", inputSchema: { slug: slugSchema } },
      async ({ slug }) => {
        const guest = await guestWithMeta(await getGuestBySlug(slug), guestView);
        return guest ? textResult(guest) : errorResult("Guest not found", "guest_not_found");
      },
    );

    server.registerTool(
      "list_devices",
      {
        description: "List linked doors/devices with live Home Assistant state and guest count. With no params returns the full list; supply limit/offset/q for a filtered page ({rows,total,limit,offset}). q matches name or entity_id.",
        inputSchema: {
          limit: z.number().int().min(1).max(100).optional(),
          offset: z.number().int().min(0).optional(),
          q: z.string().optional(),
        },
      },
      async ({ limit, offset, q }) => {
        if (limit === undefined && offset === undefined && q === undefined) {
          return textResult(await listDevicesWithState());
        }
        return textResult(await listDevicesPage({ limit: limit ?? 100, offset: offset ?? 0, q }));
      },
    );

    server.registerTool(
      "list_discoverable_devices",
      { description: "List Home Assistant candidates not yet linked as doors (same filtering as the console discover, with total/domainCounts). Link one with create_device." },
      async () => textResult(await discoverDevices()),
    );

    server.registerTool(
      "get_activity",
      {
        description: "Query the access log (newest first). Optional filters: guest slug, success, entity_id, from/to dates, limit/offset pagination, lang (es|en) for labels.",
        inputSchema: {
          guest: z.string().optional().describe("Exact guest slug"),
          success: z.boolean().optional(),
          entity: z.string().optional().describe("Exact Home Assistant entity_id"),
          from: z.string().optional().describe("Inclusive lower bound: YYYY-MM-DD or datetime"),
          to: z.string().optional().describe("Inclusive upper bound: date-only means whole day"),
          limit: z.number().int().min(1).max(100).optional(),
          offset: z.number().int().min(0).optional(),
          lang: z.enum(["es", "en"]).optional(),
        },
      },
      async ({ guest, success, entity, from, to, limit, offset, lang }) => {
        const qs = new URLSearchParams();
        if (guest) qs.set("guest", guest);
        if (success !== undefined) qs.set("success", String(success));
        if (entity) qs.set("entity", entity);
        if (from) qs.set("from", from);
        if (to) qs.set("to", to);
        if (limit !== undefined) qs.set("limit", String(limit));
        if (offset !== undefined) qs.set("offset", String(offset));
        if (lang) qs.set("lang", lang);
        const res = await activityResponse(`http://localhost/api/v1/activity?${qs.toString()}`, { omitGuestSlug: scope !== "write" });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
          return errorResult(body.error ?? "Invalid activity query", body.code ?? "invalid_body");
        }
        const rows = await res.json();
        return textResult({ rows, total: Number(res.headers.get(ACTIVITY_TOTAL_HEADER) ?? rows.length) });
      },
    );

    server.registerTool("get_status", { description: "Instance status: Home Assistant connectivity/version, app version, public URL and guest/device/activity counters." }, async () =>
      textResult(await buildStatus()),
    );

    server.registerTool(
      "get_setup_status",
      { description: "Redacted setup completeness: complete flag, logical missing keys (haUrl/haToken/localAccount/web) and boolean flags only — never config values or secrets." },
      async () => textResult(await buildSetupStatusRedacted()),
    );
  }

  server.registerTool(
    "list_open_requests",
    {
      description: "List guest opening requests. Default status=pending. Read tokens get the sanitised view (guest/door names, requested-at, countdown, status — no slug, IP, user-agent or geo); write and approve tokens additionally get IP + user-agent and geo only when the access has geofencing enabled. Deciding is separate: approve_open_request/deny_open_request (approve scope only).",
      inputSchema: {
        status: z.enum(["pending", "approved", "denied", "expired", "cancelled", "all"]).optional().describe("Defaults to pending"),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async ({ status, limit, offset }) => {
      const { rows, total } = await listOpenRequestsForApi({
        status: status ?? "pending",
        limit: limit ?? 50,
        offset: offset ?? 0,
        scope: scope === "read" ? "read" : "write",
      });
      return textResult({ requests: rows, total });
    },
  );

  // Phase 4D static resources: same payloads/redactions as the read tools
  // for the caller's scope. Registered only for read/write tokens — an
  // approve token's resources/list is therefore empty and reads fail
  // (the SDK derives both from the registrations on this server instance).
  if (canRead) {
    const jsonResource = (uri: string, build: () => Promise<unknown>) =>
      server.registerResource(
        uri.replace("giltza://", ""),
        uri,
        { description: `Giltza ${uri.replace("giltza://", "")} (same payload as the corresponding read tool)`, mimeType: "application/json" },
        async (requestedUri: URL) => ({
          contents: [{ uri: requestedUri.href, mimeType: "application/json", text: JSON.stringify(await build()) }],
        }),
      );
    jsonResource("giltza://status", () => buildStatus());
    jsonResource("giltza://guests", () => listGuestsWithMeta(guestView));
    jsonResource("giltza://devices", () => listDevicesWithState());
  }

  if (canApprove) {
    const decideSchema = {
      id: z.number().int().describe("Open request id (from list_open_requests)"),
      confirm: z.literal(true).describe("Must be exactly true to decide"),
    };
    const decideResult = (r: { status: number; body: Record<string, unknown> }) =>
      r.status === 200
        ? textResult(r.body)
        : errorResult(String(r.body.error ?? "Decision failed"), String(r.body.code ?? "invalid_body"));
    server.registerTool(
      "approve_open_request",
      {
        description: "Approve a pending guest opening request: executes the stored door opening exactly once (same rules as a console approval). Requires confirm: true. Expired or already-decided requests do not re-actuate.",
        annotations: { destructiveHint: true },
        inputSchema: decideSchema,
      },
      async ({ id }) => decideResult(await decideOpenRequestAudited(id, "approve", actor)),
    );
    server.registerTool(
      "deny_open_request",
      {
        description: "Deny a pending guest opening request without actuating the door. Requires confirm: true.",
        annotations: { destructiveHint: true },
        inputSchema: decideSchema,
      },
      async ({ id }) => decideResult(await decideOpenRequestAudited(id, "deny", actor)),
    );
  }

  if (!canWrite) return;

  server.registerTool(
    "create_guest",
    {
      description: "Create a new guest pass. Same fields as the console form: expiryPreset (24h|today22|7d|permanent|custom), entityIds of granted doors, optional per-door use limits/resets, schedule, geo fence, and multi-device password.",
      inputSchema: {
        name: z.string().min(1),
        customSlug: z.string().min(1).optional().describe("Optional personalised link slug instead of the generated one. The link itself is the credential, so it must be hard to guess: 16-50 chars, lowercase letters/digits/hyphens, mixing at least one letter and one digit (e.g. a multi-word passphrase with numbers). Short or bare-name slugs are rejected; prefer omitting it and using the generated link"),
        relation: z.string().optional(),
        expiryPreset: z.enum(["24h", "today22", "7d", "permanent", "custom"]).optional(),
        expiresAt: z.string().optional().describe("Required for custom preset: YYYY-MM-DD HH:MM:SS"),
        schedule: guestScheduleSchema,
        entityIds: z.array(z.number().int()).optional(),
        entityLimits: z.record(z.string(), z.number().int().min(1).nullable()).optional(),
        entityResets: z.record(z.string(), z.enum(["daily", "weekly"]).nullable()).optional(),
        allowMultiDevice: z.boolean().optional(),
        requirePasskey: z.boolean().optional().describe("When true, passkeys gate enrollment/linking instead of device keys/passwords (needs an https public URL)"),
        requirePasskeyToOpen: z.boolean().optional().describe("Only with requirePasskey: false = passkey only gates linking, openings use the bound device key (default true = every opening needs an assertion)"),
        requireApproval: z.boolean().optional().describe("Approval mode: guest taps create a pending request an admin must approve/deny within 5 minutes instead of opening directly"),
        approvalNotifyService: z.union([z.string(), z.array(z.string())]).optional().describe("Legacy: only with requireApproval, HA notify target(s) as domain/service for actionable approve/deny notifications (e.g. notify/mobile_app_my_phone); omit for the global/default target"),
        approvalNotifyServices: z.array(z.string()).max(10).optional().describe("Only with requireApproval: HA notify targets as domain/service list receiving actionable approve/deny notifications (e.g. [\"notify/mobile_app_my_phone\", \"notify/mobile_app_partner\"]), at most 10; omit/empty for the global/default target"),
        password: z.string().optional().describe("Required (strong) when allowMultiDevice is true"),
        geoLat: z.number().optional(),
        geoLng: z.number().optional(),
        geoRadiusM: z.number().optional(),
        emailLocale: z.string().optional().describe("Locale for the automatic invitation email sent by this create (the caller's active UI locale, e.g. en/pt/ja); evaluated at send time, never persisted; absent/unsupported falls back to Spanish"),
      },
    },
    async (args) => fromCore(await createGuestFromBody(args, { actor })),
  );

  server.registerTool(
    "update_guest",
    {
      description: "Update an existing guest pass (partial update, same shared core as the console PUT): name, relation, expiryPreset/expiresAt, schedule (only stored with the custom preset), entityIds/entityLimits/entityResets, active, allowMultiDevice + password, requirePasskey/requirePasskeyToOpen, requireApproval + notify targets, geoLat/geoLng/geoRadiusM (all three null removes geofencing). The slug itself is not editable here.",
      inputSchema: {
        slug: slugSchema,
        name: z.string().min(1).optional(),
        relation: z.string().optional(),
        expiryPreset: z.enum(["24h", "today22", "7d", "permanent", "custom"]).optional(),
        expiresAt: z.string().optional().describe("Required for custom preset: YYYY-MM-DD HH:MM:SS"),
        schedule: guestScheduleSchema,
        entityIds: z.array(z.number().int()).optional(),
        entityLimits: z.record(z.string(), z.number().int().min(1).nullable()).optional(),
        entityResets: z.record(z.string(), z.enum(["daily", "weekly"]).nullable()).optional(),
        active: z.boolean().optional(),
        allowMultiDevice: z.boolean().optional(),
        requirePasskey: z.boolean().optional().describe("When true, passkeys gate enrollment/linking instead of device keys/passwords (needs an https public URL)"),
        requirePasskeyToOpen: z.boolean().optional().describe("Only with requirePasskey: false = passkey only gates linking, openings use the bound device key (default true = every opening needs an assertion)"),
        requireApproval: z.boolean().optional().describe("Approval mode: guest taps create a pending request an admin must approve/deny within 5 minutes instead of opening directly"),
        approvalNotifyService: z.union([z.string(), z.array(z.string())]).optional().describe("Legacy: only with requireApproval, HA notify target(s) as domain/service for actionable approve/deny notifications (e.g. notify/mobile_app_my_phone); omit for the global/default target"),
        approvalNotifyServices: z.array(z.string()).max(10).optional().describe("Only with requireApproval: HA notify targets as domain/service list receiving actionable approve/deny notifications, at most 10; empty clears the choice"),
        password: z.string().optional().describe("Strong password; required to enable allowMultiDevice without a previously set password. Empty string keeps the current password"),
        geoLat: z.number().nullable().optional().describe("Geofence latitude; send all three together, or all three null to remove geofencing"),
        geoLng: z.number().nullable().optional(),
        geoRadiusM: z.number().nullable().optional(),
        emailLocale: z.string().optional().describe("Locale for the automatic edited-invitation email sent by this update (the caller's active UI locale); evaluated at send time, never persisted; absent/unsupported falls back to Spanish. Alone it does not count as an update"),
      },
    },
    async ({ slug, ...rest }) => fromCore(await updateGuestFromBody(slug, rest, actor)),
  );

  server.registerTool(
    "delete_guest",
    {
      description: "Permanently delete a guest pass and everything bound to it (grants, devices, passkeys, open requests). Irreversible; requires confirm: true. Prefer set_guest_active with active=false for a reversible revoke.",
      annotations: { destructiveHint: true },
      inputSchema: {
        slug: slugSchema,
        confirm: z.literal(true).describe("Must be exactly true to delete"),
      },
    },
    async ({ slug, confirm }) => fromCore(await deleteGuestCore(slug, { actor, confirm: confirm === true, requireConfirm: true })),
  );

  const devicePayloadSchema = z
    .union([z.string(), z.record(z.string(), z.unknown())])
    .optional()
    .describe("Optional service-call payload: JSON object (or its JSON string), max 2048 bytes; null clears it on rename");

  server.registerTool(
    "create_device",
    {
      description: "Link a door/device: creates the door record for a Home Assistant entity. Same validation as the console (entity_id/domain/service required, 409 when already linked). entity_id/domain/service are immutable afterwards.",
      inputSchema: {
        name: z.string().optional().describe("Display name; defaults to entity_id"),
        entity_id: z.string().min(1).describe("Home Assistant entity_id, e.g. lock.front_door"),
        domain: z.string().min(1),
        service: z.string().min(1),
        payload: devicePayloadSchema,
      },
    },
    async (args) => fromCore(await createDeviceFromBody(args, actor)),
  );

  server.registerTool(
    "rename_device",
    {
      description: "Rename a door (display name only, plus optional payload). entity_id/domain/service cannot be changed here (they are immutable after creation).",
      inputSchema: {
        id: z.number().int().describe("Door id (from list_devices)"),
        name: z.string().min(1),
        payload: z.union([z.string(), z.record(z.string(), z.unknown()), z.null()]).optional(),
      },
    },
    async ({ id, name, payload }) =>
      fromCore(await renameDeviceFromBody(id, payload === undefined ? { name } : { name, payload }, actor)),
  );

  server.registerTool(
    "unlink_guest_devices",
    {
      description: "Binding recovery: unlink ALL devices bound to a guest pass (and its passkey credentials) so the link can bind again from a fresh device. Mirrors the console recovery action; requires confirm: true.",
      annotations: { destructiveHint: true },
      inputSchema: {
        slug: slugSchema,
        confirm: z.literal(true).describe("Must be exactly true to unlink"),
      },
    },
    async ({ slug, confirm }) => fromCore(await unlinkGuestDevicesCore(slug, { actor, confirm: confirm === true, requireConfirm: true })),
  );

  server.registerTool(
    "revoke_guest_passkey",
    {
      description: "Revoke exactly one passkey credential of a guest (e.g. a lost phone), leaving other credentials and device bindings intact. Requires confirm: true.",
      annotations: { destructiveHint: true },
      inputSchema: {
        slug: slugSchema,
        credentialId: z.string().min(1).describe("Passkey credential id (from the console credentials list)"),
        confirm: z.literal(true).describe("Must be exactly true to revoke"),
      },
    },
    async ({ slug, credentialId, confirm }) =>
      fromCore(await revokeGuestPasskeyCore(slug, credentialId, { actor, confirm: confirm === true, requireConfirm: true })),
  );

  server.registerTool(
    "reset_guest_uses",
    {
      description: "Reset one door use counter for a guest pass to zero (usesResetAt = today), restoring its quota under the grant use limit/reset policy. entityId is the numeric door id (from list_devices) or the HA entity_id string.",
      inputSchema: {
        slug: slugSchema,
        entityId: z.union([z.number().int(), z.string().min(1)]).describe("Door id (number) or HA entity_id (string)"),
      },
    },
    async ({ slug, entityId }) => fromCore(await resetGuestUsesCore(slug, entityId, actor)),
  );

  server.registerTool(
    "set_guest_active",
    {
      description: "Activate or deactivate (revoke) a guest pass by slug. Deactivation is reversible and does not delete the guest or its history.",
      inputSchema: { slug: slugSchema, active: z.boolean().describe("true to enable the pass, false to revoke it") },
    },
    async ({ slug, active }) => fromCore(await patchGuestActive(slug, { active }, actor)),
  );

  server.registerTool(
    "regenerate_guest_link",
    { description: "Rotate a guest's personal link: mints a fresh slug and moves grants to it. The old link stops working and device bindings are dropped.", inputSchema: { slug: slugSchema } },
    async ({ slug }) => fromCore(await regenerateGuest(slug, actor)),
  );

  server.registerTool(
    "set_custom_link",
    {
      description: "Set a personalised link slug for a guest. The slug itself is the public credential, so it must be hard to guess: 16-50 chars mixing letters and digits; short or predictable slugs are rejected and the generated link is safer. Grants follow, device bindings are dropped and the 5-minute first-bind window restarts.",
      inputSchema: { slug: slugSchema, customSlug: z.string().min(1).describe("Desired slug: 16-50 chars, lowercase letters, digits and hyphens, at least one letter and one digit, hard to guess") },
    },
    async ({ slug, customSlug }) => fromCore(await setCustomGuestSlug(slug, customSlug, actor)),
  );
}

/**
 * Handle one MCP HTTP request (stateless: a fresh server+transport per
 * request, JSON responses instead of SSE). Authentication runs first and
 * picks the allowed scopes from the called tool (Phase 3 capabilities):
 * write tools -> write only; approve/deny tools -> approve only;
 * list_open_requests -> any scope; other read tools -> read/write;
 * non-call methods (initialize, tools/list, ping) -> any valid token
 * (visibility is then filtered per scope in registerTools). A mismatched
 * scope gets a clean 403 `forbidden_scope`.
 */
export async function handleMcpRequest(request: Request, clientAddress?: string): Promise<Response> {
  let allowed: readonly ApiTokenScope[] = ["read", "write", "approve"];
  try {
    const body = await request.clone().json();
    const rpc = Array.isArray(body) ? body[0] : body;
    if (rpc?.method === "tools/call") {
      const name = rpc?.params?.name;
      if (WRITE_TOOLS.has(name)) allowed = ["write"];
      else if (APPROVE_TOOLS.has(name)) allowed = ["approve"];
      else if (name !== "list_open_requests") allowed = ["read", "write"];
    }
  } catch {
    /* malformed body: auth still runs, the transport reports the parse error */
  }

  const auth = await authenticateApiTokenForScopes(request, allowed, clientAddress);
  if (!auth.ok) return auth.response;

  const server = new McpServer({ name: "giltza", version: APP_VERSION });
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));
  registerTools(server, auth.scope, actor);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}
