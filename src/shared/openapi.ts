import { APP_VERSION } from "@/env";

/**
 * OpenAPI 3.1 description of the programmatic v1 surface, served at
 * `GET /api/v1/openapi.json` and rendered by Scalar at `/docs`.
 * Paths are relative to the `/api/v1` server below; every operation
 * requires a Bearer API token (error codes: `token_missing`,
 * `token_invalid`, `token_revoked`, `token_expired`,
 * `token_epoch_mismatch` -> 401; `forbidden_scope` -> 403;
 * `rate_limited` -> 429). Read-scope tokens receive the read projection
 * of guest payloads: no guest `slug` and no exact `geoLat`/`geoLng`.
 */

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});

const HEADERS = {
  "X-Total-Count": {
    description: "Total number of rows matching the filters (ignores limit/offset).",
    schema: { type: "integer" },
  },
};

export const openapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Giltza API",
    version: APP_VERSION,
    description:
      "Programmatic access to Giltza guest passes: list and create passes, update/activate/revoke/delete them, regenerate links, manage doors, and inspect devices, activity and status. Authenticate with an API token (`Authorization: Bearer gz_…`) created in the admin console under **API**. Token scopes are distinct capabilities: `read` (queries), `write` (queries + pass/door mutations — but never request approvals) and `approve` (open-request listing + approve/deny only).",
  },
  servers: [{ url: "/api/v1", description: "This Giltza instance" }],
  tags: [
    { name: "Guests", description: "Guest passes (personas/accesos)" },
    { name: "Devices", description: "Linked doors/devices with live Home Assistant state" },
    { name: "Activity", description: "Access log" },
    { name: "Open Requests", description: "Guest opening requests awaiting administrator approval (read-only here)" },
    { name: "Status", description: "Health and counters" },
  ],
  security: [{ bearerAuth: [] }],
  paths: {
    "/guests": {
      get: {
        tags: ["Guests"],
        summary: "List guests",
        description:
          "All guests with derived validity and granted entities, in creation order. With NO query params the full array is returned (legacy shape). When any of limit/offset/q/active/valid is present, filters apply first (creation order preserved), then the page is sliced and the filtered total is exposed via `X-Total-Count`. `q` matches the guest name (plus the slug only for write tokens — read-scope search never leaks slug existence). `valid` uses the same validity as the `valid` field.",
        operationId: "listGuests",
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 100 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
          { name: "q", in: "query", schema: { type: "string" }, description: "Case-insensitive substring over name (and slug for write tokens)" },
          { name: "active", in: "query", schema: { type: "string", enum: ["true", "false"] } },
          { name: "valid", in: "query", schema: { type: "string", enum: ["true", "false"] }, description: "Currently usable (active and not expired/outside schedule)" },
        ],
        responses: {
          "200": {
            description: "Guests (full list, or filtered page when paging params are present)",
            headers: HEADERS,
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Guest" } },
              },
            },
          },
          "400": errorResponse("Invalid limit/offset/active/valid (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
        },
      },
      post: {
        tags: ["Guests"],
        summary: "Create a guest pass",
        operationId: "createGuest",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/GuestCreate" } },
          },
        },
        responses: {
          "201": {
            description: "Created guest (includes its shareable slug)",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Guest" } },
            },
          },
          "400": errorResponse("Invalid body (`invalid_body`, `invalid_schedule`, `weak_password`, `not_found`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
        },
      },
    },
    "/guests/{slug}": {
      parameters: [{ $ref: "#/components/parameters/Slug" }],
      get: {
        tags: ["Guests"],
        summary: "Get one guest",
        operationId: "getGuest",
        responses: {
          "200": {
            description: "The guest",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Guest" } },
            },
          },
          "401": errorResponse("Missing, invalid or revoked token"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
        },
      },
      patch: {
        tags: ["Guests"],
        summary: "Activate or deactivate a guest",
        description:
          "Sets the pass active flag. `{\"active\": false}` revokes access immediately (reversible, does not delete the guest); `{\"active\": true}` re-enables it.",
        operationId: "setGuestActive",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["active"],
                properties: {
                  active: { type: "boolean", description: "true to enable the pass, false to revoke it" },
                },
                example: { active: false },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Updated guest",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Guest" } },
            },
          },
          "400": errorResponse("Missing/invalid `active` boolean (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
        },
      },
      put: {
        tags: ["Guests"],
        summary: "Update a guest pass",
        description:
          "Partial update with the same semantics as the admin console PUT: only the fields sent change; all other values are preserved. The slug itself is not editable here (use regenerate/custom-link). `schedule` is only stored when the effective preset is `custom`; sending all three geo fields as null removes geofencing.",
        operationId: "updateGuest",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/GuestUpdate" } },
          },
        },
        responses: {
          "200": {
            description: "Updated guest",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Guest" } },
            },
          },
          "400": errorResponse("Invalid body (`invalid_body`, `invalid_schedule`, `weak_password`, `passkey_not_configured`, entity `not_found`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
        },
      },
      delete: {
        tags: ["Guests"],
        summary: "Delete a guest pass",
        description:
          "Permanently deletes the pass and everything bound to it (door grants, linked devices, passkey credentials, open requests, idempotency records). Irreversible — to merely revoke access use PATCH `{\"active\": false}`. Requires explicit `confirm: true` in the JSON body.",
        operationId: "deleteGuest",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["confirm"],
                properties: {
                  confirm: { const: true, description: "Must be exactly true to delete" },
                },
                example: { confirm: true },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Deleted",
            content: {
              "application/json": {
                schema: { type: "object", properties: { success: { type: "boolean", enum: [true] } } },
              },
            },
          },
          "400": errorResponse("Missing/invalid `confirm` (`confirm_required`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
        },
      },
    },
    "/guests/{slug}/regenerate": {
      parameters: [{ $ref: "#/components/parameters/Slug" }],
      post: {
        tags: ["Guests"],
        summary: "Regenerate a guest link",
        description:
          "Mints a fresh slug and moves the grants to it; device bindings are dropped so the new link binds once on its first visit. The previous link stops working.",
        operationId: "regenerateGuest",
        responses: {
          "200": {
            description: "Guest with the new slug",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Guest" } },
            },
          },
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
        },
      },
    },
    "/guests/{slug}/custom-link": {
      parameters: [{ $ref: "#/components/parameters/Slug" }],
      post: {
        tags: ["Guests"],
        summary: "Set a personalised link slug",
        description:
          "Changes the guest link to `/guest/<customSlug>` (16-50 chars: lowercase letters, digits, hyphens, mixing at least one letter and one digit; the link itself is the credential, so short or guessable slugs are rejected). Grants follow the guest, device bindings are dropped and the 5-minute first-bind window restarts.",
        operationId: "setCustomGuestLink",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["slug"],
                properties: {
                  slug: { type: "string", example: "familia-visita-2026", description: "Desired slug (without the /guest/ prefix): 16-50 chars mixing letters and digits, hard to guess" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Guest with the new slug",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Guest" } },
            },
          },
          "400": errorResponse("Invalid or reserved slug (`invalid_slug`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
          "409": errorResponse("Slug already taken (`slug_taken`)"),
        },
      },
    },
    "/guests/{slug}/devices": {
      parameters: [{ $ref: "#/components/parameters/Slug" }],
      delete: {
        tags: ["Guests"],
        summary: "Unlink all guest devices (binding recovery)",
        description:
          "Removes ALL device bindings (and passkey credentials) for the pass so the link can bind again from a fresh device — mirrors the console recovery action exactly. Requires explicit `confirm: true` in the JSON body.",
        operationId: "unlinkGuestDevices",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["confirm"],
                properties: { confirm: { const: true, description: "Must be exactly true to unlink" } },
                example: { confirm: true },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Unlinked",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", enum: [true] },
                    removed: { type: "integer", description: "Device bindings removed" },
                  },
                },
              },
            },
          },
          "400": errorResponse("Missing/invalid `confirm` (`confirm_required`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`)"),
        },
      },
    },
    "/guests/{slug}/credentials/{credentialId}": {
      parameters: [
        { $ref: "#/components/parameters/Slug" },
        { name: "credentialId", in: "path", required: true, schema: { type: "string" }, description: "Passkey credential id to revoke" },
      ],
      delete: {
        tags: ["Guests"],
        summary: "Revoke one guest passkey",
        description:
          "Revokes exactly one passkey credential (e.g. a lost phone), leaving other credentials and device bindings intact — mirrors the console action. Requires explicit `confirm: true` in the JSON body.",
        operationId: "revokeGuestPasskey",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["confirm"],
                properties: { confirm: { const: true, description: "Must be exactly true to revoke" } },
                example: { confirm: true },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Revoked",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", enum: [true] },
                    removed: { type: "integer", enum: [1] },
                  },
                },
              },
            },
          },
          "400": errorResponse("Missing/invalid `confirm` (`confirm_required`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest not found (`guest_not_found`) or credential not found (`credential_not_found`)"),
        },
      },
    },
    "/guests/{slug}/entities/{entityId}/reset-uses": {
      parameters: [
        { $ref: "#/components/parameters/Slug" },
        {
          name: "entityId",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Door id (numeric, as in entityIds grants) or HA entity_id string (e.g. lock.front_door)",
        },
      ],
      post: {
        tags: ["Guests"],
        summary: "Reset one grant use counter",
        description:
          "Sets that door grant's `uses` to 0 and `usesResetAt` to today, restoring the quota under its limit/reset policy. Unknown guest → 404 `guest_not_found`; unknown entity → 404 `not_found`; door known but not granted → 404 `entity_not_granted`.",
        operationId: "resetGuestUses",
        responses: {
          "200": {
            description: "Counter reset",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", enum: [true] },
                    guestSlug: { type: "string" },
                    entityId: { type: "integer", description: "Numeric door id" },
                    entity_id: { type: ["string", "null"], description: "HA entity_id" },
                    previousUses: { type: "integer", description: "Effective uses before the reset" },
                    uses: { type: "integer", enum: [0] },
                    maxUses: { type: ["integer", "null"] },
                    remaining: { type: ["integer", "null"] },
                    resetPolicy: { anyOf: [{ type: "string", enum: ["daily", "weekly"] }, { type: "null" }] },
                    usesResetAt: { type: ["string", "null"], description: "Local YYYY-MM-DD of the reset" },
                  },
                },
              },
            },
          },
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Guest (`guest_not_found`), entity (`not_found`) or grant (`entity_not_granted`) not found"),
        },
      },
    },
    "/devices": {
      get: {
        tags: ["Devices"],
        summary: "List devices with live state",
        description:
          "Linked entities plus their current Home Assistant state (`unknown` when HA is unreachable) and guest count. With NO query params the full array is returned (legacy shape). With limit/offset/q present, `q` filters by name or entity_id first (existing order preserved), then the page is sliced and the filtered total exposed via `X-Total-Count`. `active`/`valid` params are ignored for devices.",
        operationId: "listDevices",
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 100 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
          { name: "q", in: "query", schema: { type: "string" }, description: "Case-insensitive substring over name or entity_id" },
        ],
        responses: {
          "200": {
            description: "Devices (full list, or filtered page when paging params are present)",
            headers: HEADERS,
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Device" } },
              },
            },
          },
          "400": errorResponse("Invalid limit/offset (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
        },
      },
      post: {
        tags: ["Devices"],
        summary: "Link a door/device",
        description:
          "Creates the door record for a Home Assistant entity (same validation as the console). `entity_id`/`domain`/`service` are immutable after creation; there is no door delete in v1/MCP (console-only). `payload` is an optional service-call JSON object (max 2048 bytes, validated at save).",
        operationId: "createDevice",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/DeviceCreate" } },
          },
        },
        responses: {
          "201": {
            description: "Created door",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Device" } },
            },
          },
          "400": errorResponse("Missing fields or invalid payload (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "409": errorResponse("entity_id already linked (`conflict`)"),
        },
      },
    },
    "/devices/discover": {
      get: {
        tags: ["Devices"],
        summary: "Discover linkable doors",
        description:
          "Home Assistant candidates not yet linked, with `domain`+`service` mapped per door type and additive `total`/`domainCounts` over the returned candidates. When HA is unreachable: empty list with `haReachable: false`.",
        operationId: "discoverDevices",
        responses: {
          "200": {
            description: "Discoverable candidates",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/DiscoverResult" } },
            },
          },
          "401": errorResponse("Missing, invalid or revoked token"),
        },
      },
    },
    "/devices/{id}": {
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer" }, description: "Door id (from GET /devices)" },
      ],
      patch: {
        tags: ["Devices"],
        summary: "Rename a door",
        description:
          "Display name only (plus optional `payload`: set, or null to clear; absent leaves it untouched). `entity_id`/`domain`/`service` are immutable and ignored if sent.",
        operationId: "renameDevice",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/DeviceRename" } },
          },
        },
        responses: {
          "200": {
            description: "Updated door",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Device" } },
            },
          },
          "400": errorResponse("Missing/invalid `name` or payload (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is read-only (`forbidden_scope`)"),
          "404": errorResponse("Device not found (`not_found`)"),
        },
      },
    },
    "/activity": {
      get: {
        tags: ["Activity"],
        summary: "List activity (access log)",
        description:
          "Same contract as the admin console endpoint: bare-array JSON with an `X-Total-Count` header, or a CSV download with `format=csv`. Filters combine with AND.",
        operationId: "listActivity",
        parameters: [
          { name: "guest", in: "query", schema: { type: "string" }, description: "Exact guest slug" },
          { name: "success", in: "query", schema: { type: "string", enum: ["true", "false", "1", "0"] } },
          { name: "entity", in: "query", schema: { type: "string" }, description: "Exact entity_id (e.g. lock.front_door)" },
          { name: "from", in: "query", schema: { type: "string" }, description: "Inclusive lower bound: `YYYY-MM-DD` or datetime" },
          { name: "to", in: "query", schema: { type: "string" }, description: "Inclusive upper bound: date-only means whole day" },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, default: 100 }, description: "JSON: max 100. CSV: default 1000, max 5000" },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 }, description: "JSON only; ignored for CSV" },
          { name: "lang", in: "query", schema: { type: "string", enum: ["es", "en"], default: "es" }, description: "Language of the human-readable `label` field" },
          { name: "format", in: "query", schema: { type: "string", enum: ["json", "csv"], default: "json" } },
        ],
        responses: {
          "200": {
            description: "Activity rows (JSON array) or CSV download",
            headers: HEADERS,
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/ActivityItem" } },
              },
              "text/csv": { schema: { type: "string", format: "binary" } },
            },
          },
          "400": errorResponse("Invalid success/from/to/format (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
        },
      },
    },
    "/open-requests": {
      get: {
        tags: ["Open Requests"],
        summary: "List open requests (read-only)",
        description:
          "Guest opening requests created by approval-mode passes, oldest pending first (the console queue shape). Read-only: approving/denying stays in the admin console or the per-device approval link — this endpoint never decides or opens anything. Read-scope tokens get the sanitised view (guest/door names, requested-at, countdown, status; no guest slug, IP, user-agent or geo). Write-scope tokens additionally get `ip`, `browser`/`os`/`userAgent`, and geo coordinates ONLY when that request's access has geofencing enabled.",
        operationId: "listOpenRequests",
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["pending", "approved", "denied", "expired", "cancelled", "all"], default: "pending" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
          { name: "offset", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
        ],
        responses: {
          "200": {
            description: "Open requests (bare array, redaction depends on token scope)",
            headers: HEADERS,
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/OpenRequest" } },
              },
            },
          },
          "400": errorResponse("Invalid status filter (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
        },
      },
    },
    "/open-requests/{id}/approve": {
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer" }, description: "Open request id (from GET /open-requests)" },
      ],
      post: {
        tags: ["Open Requests"],
        summary: "Approve an open request (approve scope)",
        description:
          "Executes the stored door opening exactly once (same rules as a console approval; re-approving an approved request replays the stored result without re-actuating). Requires the dedicated `approve` token scope — a generic `write` token deliberately cannot do this — plus `confirm: true` in the body. Audited as `open_request.approve` with decidedBy `api_token`, decidedVia `token:<id>`.",
        operationId: "approveOpenRequest",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["confirm"],
                properties: { confirm: { const: true, description: "Must be exactly true to approve" } },
                example: { confirm: true },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Approved (with stored execution result)",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/OpenRequest" } },
            },
          },
          "400": errorResponse("Missing/invalid `confirm` (`confirm_required`) or invalid id (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is not `approve` (`forbidden_scope`)"),
          "404": errorResponse("Open request not found (`request_not_found`)"),
          "409": errorResponse("Request expired (`request_expired`) or already decided the other way (`request_not_pending`)"),
        },
      },
    },
    "/open-requests/{id}/deny": {
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer" }, description: "Open request id (from GET /open-requests)" },
      ],
      post: {
        tags: ["Open Requests"],
        summary: "Deny an open request (approve scope)",
        description:
          "Denies a pending request without actuating the door. Requires the dedicated `approve` token scope plus `confirm: true` in the body. Audited as `open_request.deny` with decidedBy `api_token`, decidedVia `token:<id>`.",
        operationId: "denyOpenRequest",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["confirm"],
                properties: { confirm: { const: true, description: "Must be exactly true to deny" } },
                example: { confirm: true },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Denied (or already denied — idempotent)",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/OpenRequest" } },
            },
          },
          "400": errorResponse("Missing/invalid `confirm` (`confirm_required`) or invalid id (`invalid_body`)"),
          "401": errorResponse("Missing, invalid or revoked token"),
          "403": errorResponse("Token scope is not `approve` (`forbidden_scope`)"),
          "404": errorResponse("Open request not found (`request_not_found`)"),
          "409": errorResponse("Request expired (`request_expired`) or already approved (`request_not_pending`)"),
        },
      },
    },
    "/status": {
      get: {
        tags: ["Status"],
        summary: "Instance status",
        description: "Home Assistant connectivity/version, app version, public URL, counters and authenticated readiness (DB probe, cron heartbeat, HA reachability). Suitable for health polls.",
        operationId: "getStatus",
        responses: {
          "200": {
            description: "Status payload",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Status" } },
            },
          },
          "401": errorResponse("Missing, invalid or revoked token"),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description:
          "API token created under API in the admin console. Format: `gz_` followed by 43 base64url characters. Tokens expire (90 days by default when minted in the console). Scopes are capabilities, not a hierarchy: `write` is required for POST/PATCH mutations (but deliberately cannot approve open requests); `approve` can only list open requests (write-level view) and approve/deny a single request; `read` gets read-projected guest payloads (no slug, no exact geofence coordinates). Insufficient scope returns `403 forbidden_scope`. Changing the administrator password invalidates previously minted tokens.",
      },
    },
    parameters: {
      Slug: {
        name: "slug",
        in: "path",
        required: true,
        schema: { type: "string" },
        description: "Guest slug (the personal-link identifier, e.g. `mikel-9f2c…`). Get it from `GET /guests`.",
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error", "code"],
        properties: {
          error: { type: "string" },
          code: { type: "string", description: "Machine-readable error code" },
        },
      },
      GuestEntity: {
        type: "object",
        properties: {
          id: { type: "integer" },
          name: { type: "string" },
          entityId: { type: "string", description: "Home Assistant entity_id" },
          domain: { type: "string" },
          service: { type: "string" },
          maxUses: { type: ["integer", "null"], description: "Per-entity use limit; null = unlimited" },
          uses: { type: "integer" },
          remaining: { type: ["integer", "null"], description: "Uses left after the reset window; null = unlimited" },
          resetPolicy: { anyOf: [{ type: "string", enum: ["daily", "weekly"] }, { type: "null" }], description: "Use-counter reset window" },
        },
      },
      GuestSchedule: {
        type: "object",
        required: ["mode"],
        description:
          "Mode `once` requires a valid `startDate` (end after start; endDate defaults to startDate, missing times default to the day bounds). Modes `daily`/`weekdays`/`custom` require `startTime`+`endTime` (overnight allowed); `custom` also requires non-empty `days`. Invalid schedules are rejected with 400 `invalid_schedule`.",
        properties: {
          mode: { type: "string", enum: ["once", "daily", "weekdays", "custom"] },
          startDate: { type: "string", description: "YYYY-MM-DD" },
          startTime: { type: "string", description: "HH:MM" },
          endDate: { type: "string", description: "YYYY-MM-DD" },
          endTime: { type: "string", description: "HH:MM" },
          days: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 }, description: "Weekdays (0 = Monday .. 6 = Sunday) for mode `custom`" },
        },
      },
      Guest: {
        type: "object",
        description:
          "Note: `active` and `allowMultiDevice` are returned as 0/1 integers (SQLite storage). The guest password hash is never exposed; `hasPassword` reports whether one is set. Read-scope tokens receive a projected guest: `slug`, `geoLat` and `geoLng` are omitted (the links and exact coordinates stay reserved to write tokens and the console).",
        properties: {
          slug: { type: "string" },
          name: { type: "string" },
          email: { type: ["string", "null"], description: "Recipient for automatic access emails (invitation on create, edited-invitation on edit); null = no mail is sent" },
          relation: { type: "string" },
          active: { type: "integer", enum: [0, 1] },
          valid: { type: "boolean", description: "Currently usable (active + not expired + within schedule)" },
          accessStatus: { type: ["string", "null"], description: "Derived status code (e.g. vigente/programado/caducado/revocado)" },
          expiresAt: { type: ["string", "null"], description: "DB datetime `YYYY-MM-DD HH:MM:SS`" },
          expiresLabel: { type: "string" },
          expiryPreset: { anyOf: [{ type: "string", enum: ["24h", "today22", "7d", "permanent", "custom"] }, { type: "null" }] },
          schedule: { anyOf: [{ $ref: "#/components/schemas/GuestSchedule" }, { type: "null" }] },
          allowMultiDevice: { type: "integer", enum: [0, 1] },
          requirePasskey: { type: "boolean", description: "Passkey enrollment model (linking proof) instead of device-key/password binding" },
          requirePasskeyToOpen: { type: "boolean", description: "When true (default with requirePasskey), every opening also requires a WebAuthn assertion; when false the passkey only gates linking and openings use the bound device key" },
          requireApproval: { type: "boolean", description: "Approval mode: guest taps create a pending request an admin must approve (console, or the per-device approval link in the HA Companion notification) before anything actuates" },
          approvalNotifyService: { type: ["string", "null"], description: "Legacy alias: first chosen HA notify target as domain/service (e.g. notify/mobile_app_my_phone), or null when none chosen (= global notify config / persistent_notification default). Cleared when requireApproval is off" },
          approvalNotifyServices: { type: "array", items: { type: "string" }, description: "Chosen HA notify targets as domain/service list (at most 10, deduped); empty = global notify config / persistent_notification default. Cleared when requireApproval is off" },
          hasPassword: { type: "boolean" },
          geoLat: { type: ["number", "null"] },
          geoLng: { type: ["number", "null"] },
          geoRadiusM: { type: ["number", "null"] },
          hasGeo: { type: "boolean" },
          createdAt: { type: "string" },
          updatedAt: { type: "string" },
          entities: { type: "array", items: { $ref: "#/components/schemas/GuestEntity" } },
        },
      },
      GuestCreate: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          email: { type: ["string", "null"], description: "Optional recipient for the automatic invitation email; absent/null/empty = no mail" },
          emailLocale: { type: "string", description: "Locale for the automatic invitation email (the caller's active UI locale, e.g. en, pt-BR, zh-CN, ja); primary subtag maps to a supported locale, absent/unsupported falls back to Spanish. Evaluated at send time, never persisted" },
          customSlug: { type: "string", description: "Optional personalised link slug; the guest URL becomes /guest/<customSlug> (16-50 chars, lowercase/digits/hyphens, at least one letter and one digit — the link itself is the credential, so short or guessable slugs are rejected; 409 slug_taken when occupied)" },
          relation: { type: "string", default: "Visita" },
          expiryPreset: { type: "string", enum: ["24h", "today22", "7d", "permanent", "custom"], default: "permanent" },
          expiresAt: { type: "string", description: "Required when expiryPreset is `custom`: `YYYY-MM-DD HH:MM:SS`" },
          schedule: { anyOf: [{ $ref: "#/components/schemas/GuestSchedule" }, { type: "null" }] },
          entityIds: { type: "array", items: { type: "integer" }, description: "Device ids granted to this guest (see GET /devices)" },
          entityLimits: {
            type: "object",
            additionalProperties: { type: ["integer", "null"], minimum: 1 },
            description: "Map of entity id -> max uses (null/missing = unlimited). Keys must be granted ids.",
          },
          entityResets: {
            type: "object",
            additionalProperties: { anyOf: [{ type: "string", enum: ["daily", "weekly"] }, { type: "null" }] },
            description: "Map of entity id -> use-counter reset window. Keys must be granted ids.",
          },
          allowMultiDevice: { type: "boolean", default: false, description: "When true, `password` is required and must be strong" },
          requirePasskey: { type: "boolean", default: false, description: "When true, the guest must enroll and use a passkey (requires an https public URL with a domain)" },
          requirePasskeyToOpen: { type: "boolean", default: true, description: "Only with requirePasskey: when false, the passkey only gates linking another device and openings authorize with the device key bound at link time (no per-open prompt)" },
          requireApproval: { type: "boolean", default: false, description: "When true, guest openings become pending requests the administrator approves or denies (5-minute expiry)" },
          approvalNotifyService: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Legacy, only with requireApproval: HA notify target(s) as domain/service receiving actionable approve/deny notifications (e.g. notify/mobile_app_my_phone); omit for the global/default target" },
          approvalNotifyServices: { type: "array", items: { type: "string" }, description: "Only with requireApproval: HA notify targets as domain/service list receiving actionable approve/deny notifications (e.g. [\"notify/mobile_app_my_phone\"]), at most 10, deduped; omit/empty for the global/default target" },
          password: { type: "string", description: "8+ chars with upper, lower, number and symbol (multi-device only)" },
          geoLat: { type: "number", description: "Geofence: lat/lng/radius must be sent together (-90..90)" },
          geoLng: { type: "number", description: "-180..180" },
          geoRadiusM: { type: "number", description: "10..5000 metres" },
        },
      },
      GuestUpdate: {
        type: "object",
        description:
          "Partial update: send only the fields to change (at least one). `slug` is not editable here and is ignored if sent. Known quirk kept from the console PUT: `schedule` is only stored when the effective `expiryPreset` is `custom` (otherwise stored as null; moving the preset away from `custom` clears a stored schedule).",
        properties: {
          name: { type: "string", description: "Non-empty when sent" },
          email: { type: ["string", "null"], description: "Recipient for the automatic edited-invitation email; empty/null clears it (no mail)" },
          emailLocale: { type: "string", description: "Locale for the automatic edited-invitation email (the caller's active UI locale); absent/unsupported falls back to Spanish. Evaluated at send time, never persisted; alone it does not count as an update" },
          relation: { type: "string", description: "Non-empty when sent" },
          expiryPreset: { type: "string", enum: ["24h", "today22", "7d", "permanent", "custom"] },
          expiresAt: { type: "string", description: "Required when expiryPreset is `custom`: `YYYY-MM-DD HH:MM:SS`" },
          schedule: { anyOf: [{ $ref: "#/components/schemas/GuestSchedule" }, { type: "null" }], description: "Only persisted with the `custom` preset" },
          entityIds: { type: "array", items: { type: "integer" }, description: "Full replacement of granted door ids (see GET /devices)" },
          entityLimits: {
            type: "object",
            additionalProperties: { type: ["integer", "null"], minimum: 1 },
            description: "Map of entity id -> max uses (null/missing = unlimited). Keys must be granted ids.",
          },
          entityResets: {
            type: "object",
            additionalProperties: { anyOf: [{ type: "string", enum: ["daily", "weekly"] }, { type: "null" }] },
            description: "Map of entity id -> use-counter reset window. Keys must be granted ids.",
          },
          active: { type: "boolean" },
          allowMultiDevice: { type: "boolean", description: "Enabling requires a stored or newly sent strong `password`" },
          requirePasskey: { type: "boolean", description: "When true, passkeys gate enrollment/linking (requires an https public URL with a domain); forces allowMultiDevice off" },
          requirePasskeyToOpen: { type: "boolean", description: "Only with requirePasskey: when false, the passkey only gates linking another device" },
          requireApproval: { type: "boolean", description: "Turning it off clears the stored notify choices" },
          approvalNotifyService: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Legacy: HA notify target(s) as domain/service, only with requireApproval effective; empty/null clears" },
          approvalNotifyServices: { type: "array", items: { type: "string" }, description: "HA notify targets as domain/service list, at most 10, deduped; empty clears the choice" },
          password: { type: "string", description: "8+ chars with upper, lower, number and symbol; empty string keeps the current password" },
          geoLat: { type: ["number", "null"], description: "Geofence: send lat/lng/radius together, or all three null to remove geofencing" },
          geoLng: { type: ["number", "null"] },
          geoRadiusM: { type: ["number", "null"], description: "10..5000 metres" },
        },
      },
      DeviceCreate: {
        type: "object",
        required: ["entity_id", "domain", "service"],
        properties: {
          name: { type: "string", description: "Display name; defaults to entity_id" },
          entity_id: { type: "string", description: "Home Assistant entity_id, e.g. lock.front_door (immutable after creation)" },
          domain: { type: "string", description: "HA domain, e.g. lock (immutable)" },
          service: { type: "string", description: "HA service to call on open, e.g. open (immutable)" },
          payload: { description: "Optional service-call payload: JSON object or JSON string, max 2048 bytes (validated at save)" },
        },
      },
      DeviceRename: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", description: "New display name (non-empty)" },
          payload: { description: "Optional service-call payload (JSON object/string, max 2048 bytes); null clears it; absent leaves it untouched" },
        },
      },
      DiscoverResult: {
        type: "object",
        properties: {
          candidates: {
            type: "array",
            items: {
              type: "object",
              properties: {
                entity_id: { type: "string" },
                friendly_name: { type: "string" },
                domain: { type: "string" },
                service: { type: "string" },
                state: { type: "string" },
              },
            },
          },
          haReachable: { type: "boolean" },
          total: { type: "integer", description: "Candidates returned (after excluding already-linked entities)" },
          domainCounts: { type: "object", additionalProperties: { type: "integer" }, description: "Candidate counts per domain over the returned list" },
        },
      },
      Device: {
        type: "object",
        properties: {
          id: { type: "integer" },
          name: { type: "string" },
          entity_id: { type: "string" },
          domain: { type: "string" },
          service: { type: "string" },
          payload: { type: ["string", "null"] },
          state: { type: "string", description: "Live HA state, or `unknown` when HA is unreachable" },
          guestCount: { type: "integer" },
        },
      },
      ActivityItem: {
        type: "object",
        properties: {
          id: { type: "integer" },
          createdAt: { type: "string" },
          guestSlug: { type: ["string", "null"] },
          guestName: { type: ["string", "null"] },
          entityId: { type: "string" },
          doorName: { type: "string" },
          success: { type: "boolean" },
          errorCode: { type: ["string", "null"] },
          deviceLabel: { type: ["string", "null"] },
          ip: { type: ["string", "null"] },
          label: { type: "string", description: "Localized summary: result · door · person [· error] [· device]" },
        },
      },
      OpenRequest: {
        type: "object",
        description:
          "Read-scope projection: guest/door names, requested-at, countdown (`expiresInSeconds`) and status only — no `guestSlug`, `ip`, `userAgent` or geo fields. Write-scope additionally returns `guestSlug`, `ip`, `browser`, `os`, `userAgent`; geo fields (`geoLat`/`geoLng`/`geoAccuracy`/`distanceM`) are present only when the request's access has geofencing enabled.",
        properties: {
          id: { type: "integer" },
          status: { type: "string", enum: ["pending", "approved", "denied", "expired", "cancelled"] },
          guestName: { type: ["string", "null"] },
          guestSlug: { type: "string", description: "Write scope only (read scope: omitted — the slug is a bearer credential)" },
          entityId: { type: "string", description: "Home Assistant entity_id" },
          entityName: { type: ["string", "null"] },
          deviceLabel: { type: ["string", "null"] },
          createdAt: { type: "string", description: "Requested-at, DB datetime `YYYY-MM-DD HH:MM:SS`" },
          expiresAt: { type: "string", description: "Decision deadline (5 minutes after creation)" },
          expiresInSeconds: { type: ["integer", "null"], description: "Seconds until expiry (0 once passed)" },
          decidedAt: { type: ["string", "null"] },
          decidedBy: { type: ["string", "null"], enum: ["console", "approval_link", "api_token", null], description: "`api_token` = decided via the approve-scope endpoints/tools (see decidedVia `token:<id>`)" },
          decidedVia: { type: ["string", "null"] },
          result: { type: "object", description: "Stored open result (approved requests only; null otherwise)", additionalProperties: true },
          ip: { type: ["string", "null"], description: "Write scope only" },
          userAgent: { type: ["string", "null"], description: "Raw User-Agent of the requesting browser; write scope only" },
          browser: { type: ["string", "null"], description: "Parsed from userAgent; write scope only" },
          os: { type: ["string", "null"], description: "Parsed from userAgent; write scope only" },
          hasGeo: { type: "boolean", description: "Write scope only: whether the access has geofencing enabled" },
          geoLat: { type: ["number", "null"], description: "Write scope + geofenced access only" },
          geoLng: { type: ["number", "null"], description: "Write scope + geofenced access only" },
          geoAccuracy: { type: ["number", "null"], description: "Write scope + geofenced access only" },
          distanceM: { type: ["integer", "null"], description: "Metres from the request fix to the access geofence centre; write scope + geofenced access only" },
        },
      },
      Status: {
        type: "object",
        properties: {
          haConnected: { type: "boolean" },
          setup: {
            type: "object",
            description:
              "Redacted setup completeness (Phase 4C): logical missing keys (haUrl/haToken/localAccount/web) and boolean flags only — never config values, URLs or secrets.",
            properties: {
              complete: { type: "boolean" },
              missing: { type: "array", items: { type: "string" } },
              haUrlSet: { type: "boolean" },
              haTokenSet: { type: "boolean" },
              externalUrlSet: { type: "boolean" },
              localAccountSet: { type: "boolean" },
              oidcConfigured: { type: "boolean" },
              setupSeen: { type: "boolean" },
              managedByAddon: { type: "boolean" },
            },
          },
          haVersion: { type: ["string", "null"] },
          appVersion: { type: "string" },
          externalUrl: { type: ["string", "null"] },
          counts: {
            type: "object",
            properties: {
              guests: { type: "integer" },
              activeGuests: { type: "integer" },
              devices: { type: "integer" },
              todayAccesses: { type: "integer" },
            },
          },
          ready: { type: "boolean", description: "True only when DB, cron heartbeat and Home Assistant all check out (authenticated readiness; the public /api/giltza/health stays liveness-only)" },
          readiness: {
            type: "object",
            properties: {
              ready: { type: "boolean" },
              db: { type: "boolean", description: "Database answered the SELECT 1 probe in time" },
              ha: { type: "boolean", description: "Home Assistant reachable" },
              cron: {
                type: "object",
                description: "Expiry-cron heartbeat (last successful tick persisted by the cron process)",
                properties: {
                  lastRunAt: { type: ["string", "null"], description: "ISO timestamp of the last successful cron tick" },
                  ageMs: { type: ["integer", "null"] },
                  staleAfterMs: { type: "integer" },
                  ok: { type: "boolean" },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;
