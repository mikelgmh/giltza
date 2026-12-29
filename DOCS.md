# Giltza

Web UI for controlled home access through Home Assistant, based 100% on
guest links (`/guest/<slug>`).

## How it works

1. The add-on talks to Home Assistant through the internal Supervisor API —
   no Long-Lived Access Token needed when running as an add-on. Outside the
   add-on, open the web UI on a fresh install and complete the first-run
   wizard (see below) with your HA URL + token.
2. As admin you manage **guest links** (who enters, through which doors,
   until when) and **devices** (locks, buttons, switches, covers…) from the
   built-in web console — Home (Inicio), Access (Accesos), Devices
   (Dispositivos), Activity (Actividad), Data (Datos), API (tokens) and
   Settings (Ajustes). The interface defaults to English (falling back to
   the browser language when supported). In add-on mode, open the add-on
   and click **Open Web UI**, served via Ingress — no extra port or
   password required; standalone installs sign in normally instead (see
   **Admin access** below).
3. Guests open doors with their personal link. Every access is written to
   the **access log**.

## Admin access

- **Add-on:** open via Ingress. The Supervisor authenticates your HA user
  before proxying, so no login is needed (header alone from outside is
  rejected — see `admin-auth.ts`).
- **Standalone:** sign in at `/login` with the local Giltza administrator
  account created in the first-run wizard (username + password,
  `POST /api/giltza/auth/login`); the server answers with an HttpOnly
  `session` cookie (signed with `SESSION_SECRET`, 12 h). The Home
  Assistant URL + token are asked exactly once, in the wizard. A legacy
  install created before local accounts existed signs in one last time
  with its stored HA token (validated live: proven HA administrator
  required) to create the local account, and only then is the console
  opened. Treat a HA token like an admin password while it exists.
- **Dev only:** with `ALLOW_DEV_ADMIN=1` (and no `SUPERVISOR_TOKEN`) the
  console skips the login check for local browsing. Never set it in
  production.

`SESSION_SECRET`: set it in the environment to keep sessions valid across
database resets. When set, it must be at least 32 characters and not a
known placeholder (for example `change-me-in-production` or
`cambia-esto-en-produccion`); shorter or placeholder values are treated
as unset. When empty (or treated as unset), a safe random secret is
generated on first boot and stored in the database (`session_secret`
config row). Generate a usable value with `openssl rand -hex 32`.

## Configuration

| Option | Description                                              |
|--------|----------------------------------------------------------|
| `port` | Internal web server port (default `8099`, rarely changed) |

The add-on Configuration tab only covers networking (`port`, under
**Network**). Everything else is configured from the web UI itself
(setup wizard on first run, Settings (Ajustes) view afterwards) and
stored in the SQLite database — in add-on mode at `/data/bot.sqlite`,
which survives add-on updates and backups. Docker installs store the
SQLite file elsewhere; see **Backup and restore** below for which path
belongs to which install.

## Single instance only (no replicas)

Run exactly **one** Giltza instance (one web process, with its embedded cron
in the same container). Replicas and load balancing across Giltza processes
are unsupported: rate-limit counters, door-open locks, and WebAuthn/OIDC
challenges live in that process's memory, so replicas would silently multiply
brute-force budgets, weaken per-guest+entity usage limits and break sign-in
ceremonies. Instead, run a single instance — on Home Assistant, use the
add-on as-is. See `docs/adr/0001-single-instance.md` for the full reasoning.

## First-run setup wizard (no Configuration tab needed)

On a fresh install, opening the web UI shows a setup wizard until setup
is complete:

1. **Local administrator account** (standalone only; the add-on is
   Supervisor-managed) — username + password for `/login`. From then on
   this account is the admin credential. On a fresh standalone install
    this step runs without a session: it is accepted from a loopback/
    ingress peer without a token, and from other addresses only with
    `SETUP_TOKEN` (wizard field `setupToken`, or the `X-Setup-Token`
    header); otherwise HTTP 403 `setup_token_required`.
2. **Home Assistant** (standalone only) — URL plus token, tested live
   against `<haUrl>/api/config`.
3. **Public URL (optional)** — base URL for shareable guest links.

In the add-on the wizard is a single optional step (public URL).
Setup is complete once HA is configured (standalone: plus the local account
exists) and the wizard has been seen; the public URL stays optional.

> **Finish setup before exposing anything.** Complete both wizard steps
> on a trusted network first, and only then publish any port, reverse
> proxy, or tunnel. Until the first administrator account exists, a
> publicly reachable install can be claimed by whoever reaches the
> wizard first (non-local first-account creation needs `SETUP_TOKEN`;
> see step 1 above).

Local development shortcut: `bun run dev:seed` seeds the dev database
(local account if none exists, dummy unreachable HA, sample doors/guests)
so `bun run dev:web` skips the wizard for browsing. See README → Development.

Precedence: an explicit value in the environment (e.g. `EXTERNAL_URL`
for standalone deployments) wins; the SQLite `config` table (`ha_url`,
`ha_token`, `external_url`) fills in the gaps. The add-on Configuration
tab no longer holds app settings — the web UI is the only place that
writes them. If the tab still shows an `external_url` value from an older
version, it is ignored: remove it.

Every field is validated before anything is stored (all-or-nothing), and
saved changes apply immediately — no restart needed. Tokens are never
returned by the API (`haTokenSet` boolean only) and never logged.

## Public guest links

Guest links (`/guest/<slug>`) work anywhere the web UI is reachable. Inside
Home Assistant they use the ingress URL, which guests cannot open. To share
links publicly:

1. Make the add-on port reachable: **Configuration → Network** shows
   `8099/tcp`; keep it mapped (or set your own host port).
2. Point a reverse proxy or Cloudflare Tunnel at `http://<ha-host>:8099`
   (e.g. `https://puertas.example.com` → `http://192.168.1.10:8099`).
3. Set that public URL in the web UI (setup wizard, or Settings (Ajustes)
   later — the URL field, no trailing slash). The console will then copy
   absolute public links.

Security notes:

- Guest endpoints are public by design. In the default device-bound
  model, opening a door needs the unguessable link `slug` **plus** the
  device key bound on first visit. That is not universal: with a custom
  slug the slug itself is the credential to protect, multi-device
  accesses add a shared password for extra devices, and
  passkey-protected accesses replace the device key (per-open passkey) or
  bind a device key at link time under passkey authorization
  (linking-only passkey); see the passkey bullet below. Only the first
  browser to open a link can bind it; the admin sees the binding status
  when editing the guest and can unlink it to allow a fresh first bind.
  Failed attempts are rate-limited and logged.
- **Passkey-protected accesses** (optional per access, requires an `https`
  public URL with a domain): no device key and no password are involved —
  the first visitor enrolls a WebAuthn passkey inside the first-bind window
  and every opening then requires a fresh assertion with user verification
  (Face ID / fingerprint / PIN). Enrolling on another device requires
  confirming with that same already-linked passkey (it replaces the
  multi-device password as enrollment proof; the link alone never
  enrolls anyone). A sub-option (`Pedir passkey al abrir`) can turn the
  per-open prompt off while keeping the passkey for linking: openings
  then authorize with the device key bound at link time. Only public
  keys are stored; the admin can revoke
  individual credentials or unlink all of them (recovery path) from the
  access editor.
- In add-on mode the admin console (`/`) is served through Home Assistant
  Ingress. Direct hits to the published port get a neutral public landing
  instead: with exactly one stored guest key the browser jumps straight
  to that guest page, with several it lists them to choose from.
  Standalone is different: a visitor without an administrator session
  gets the same guest landing at `/` (same localStorage behaviour, header
  link to the sign-in), the console is served at `/` once signed in, and
  the sign-in form itself lives at `/login`. In add-on mode `/login`
  just redirects back to `/`.
- Admin endpoints additionally require the request to arrive from the
  Supervisor ingress proxy (header alone is not enough), so exposing the
  port does not grant admin access.
- Prefer HTTPS (Cloudflare Tunnel gives it to you for free).

## Approval requests

An access can require administrator approval (`requireApproval`, editor switch
**Request opening from the administrator** / "Solicitar apertura al
administrador") instead of opening directly:

1. Enable the switch when creating/editing the access. The expanded section
   lets you pick **several notification devices** (checkbox list of HA
   `notify` services, `mobile_app_*` targets first, from
   `GET /api/services`; the global default is pre-checked on a new
   selection; at most 10). Every selected device receives the approval
   request — one unreachable phone never blocks the others. If HA
   services cannot be listed, a manual fallback accepts several
   comma-separated `domain/service` entries. Turning the switch off
   **clears** the stored choices (they are not kept ignored). With no
   per-access choice, the global `notify_domain`/`notify_service` config
   wins, then the `notify.persistent_notification` default. Via the
   APIs, `approvalNotifyServices` (a list of `domain/service` strings)
   is the field to write; the legacy singular `approvalNotifyService`
   string still works on input (and stays readable as the first
   selected target), and pre-existing single selections keep working
   unchanged — they are simply one-element lists now.
2. The guest's door button becomes **Request access** (the slide gesture is
   kept as the deliberate gesture). Pressing it creates a pending request
   (`POST /api/giltza/open-requests`) after the SAME server checks as a
   direct open (guest active/valid/schedule, door granted and not
   exhausted, device binding, passkey assertion when
   `requirePasskeyToOpen` is on, geofence at request time, open rate
   limiter) — but nothing is actuated. The guest page shows a waiting
   state and polls (`GET /api/giltza/open-requests/{id}` with the
   per-request polling token issued at creation; only its SHA-256 hash is
   stored) until the request is approved (the opened result is shown),
   denied, or expires. While the create-request POST is in flight the
   slider knob shows a spinner and the track says **Sending request…**
   (never the direct-open "Opening…" wording); once created, the knob
   stays pinned at the far end of the track with a slowly flipping
   hourglass (disabled, not busy) while the message below says the
   request was sent and is waiting for the administrator — reloading the
   page resumes exactly that pending end-state. Approval switches the
   knob to the usual green opened state; denial/expiry returns the
   slider to idle with its error message. Requests expire after
   **5 minutes**; one pending request per guest+door — a repeat tap
   returns the existing one.
   A direct `POST /api/giltza/open` on an approval access is refused
   server-side with `409 approval_required`.
3. The administrator is notified through HA — on **every** selected
   device (same `tag` = request id and the same Approve/Deny action ids
   per device, so the one HA automation below serves all phones; on iOS
   the actionable-notification category caveat in the manual fallback
   applies per device). On a `mobile_app_*` target the notification is
   actionable (HA Companion buttons **Approve** / **Deny**). Any other
   target (e.g. `persistent_notification`) can only show title/message —
   the message carries a console deep link instead; choose a Companion
   device for the buttons.
4. Approving (`POST /api/giltza/open-requests/{id}/approve`) re-validates
   the guest/grant at execution time and runs the stored request through
   the shared open execution exactly once (one HA actuation, B05
   verification, atomic use consume, audit row, post-open notification).
   A second approve replays the stored result; approving after expiry is
   rejected (`request_expired`); deny is terminal. Device/passkey/geo were
   proven at request time and are not re-verified (a passkey assertion is
   single-use).
5. **Console fallback:** the dedicated **Opening requests** screen
   (drawer navigation, with a pending-count badge) lists pending
   requests — guest, door, device, requested time and remaining
   validity — with Approve/Deny buttons, so the flow works with no
   phone at all. The Security view keeps its rate-limit sections (and
   the automation-sync warning state, when a save-time sync failed).

Trust level of decisions: approve/deny accept (a) an admin session
(console), (b) the dedicated automation callback credential below, or
(c) a **write-scope** Giltza API token used from HA. Read-scope tokens are
rejected (`forbidden_scope`). Credentials (b)/(c) can do nothing else in
Giltza besides deciding these requests — treat them like passwords anyway.

### Creating the automation in Home Assistant

The phone buttons only fire an HA event; something in HA must call Giltza
back. There is **no direct Giltza-to-phone approval channel**.

**How the callback works — and the one-time `rest_command:` prerequisite.**
Home Assistant core has no generic `http_request` automation action (that
name belongs to ESPHome device actions): an automation using it is rejected
by HA (`Service http_request does not match format <domain>.<name>`, plus
`extra_keys_not_allowed` for its `method`/`url`/`headers` keys). The
standard core mechanism is the **RESTful Command** integration: each entry
under `rest_command:` in `configuration.yaml` exposes a
`rest_command.<name>` action with a templated `url`, `headers`, `payload`,
`content_type` and `timeout`, and HA renders those templates with the data
passed when the action is called (in HA 2026.12 core,
`components/rest_command/services.py` renders url/payload/headers with
`variables=service.data`). The integration has **no config flow or UI
creation in HA 2026.12** (its manifest declares none), so the two
definitions below are one-time manual YAML in `configuration.yaml` — there
is no HA API to create them through, and Giltza does not fake one.

**Do this once, whichever path you use:** add the `rest_command:` block for
your flavour (managed flavour below, or the manual flavour in the manual
fallback) to HA `configuration.yaml`, then reload the REST commands
(Developer tools → YAML → REST commands, i.e. the `rest_command.reload`
action) or restart Home Assistant, and check in Developer tools → Actions
that `rest_command.giltza_approve_open` and `rest_command.giltza_deny_open`
now exist. Giltza preflights exactly that (`GET /api/services`) before
creating, updating or confirming the automation as unchanged: on an HA
with no such block yet, the sync fails with **`ha_rest_command_missing`** —
the access itself is still saved, the console warning links to these
instructions, and nothing is POSTed to HA. Add the block, reload/restart,
then retry (the warning's **Retry automation** button) or simply save the
access again.

**Managed creation (recommended).** Saving an access with **Request
opening from the administrator** switched on — creating or editing it,
including changing the selected notification devices — automatically
creates/updates the automation: after the save succeeds, Giltza uses the
already configured HA URL/token server-side to sync one automation with
the fixed id **`giltza_open_approvals`**
(`POST /api/config/automation/config/giltza_open_approvals`), alias
`Giltza: open approvals` and the description marker
`Managed by Giltza (giltza_open_approvals)`. There is no button to press
in the normal path; the save itself must succeed even if the sync fails
(the create/edit response carries the outcome as `approvalAutomation`).
When the sync fails, the access modal **stays open** (the access itself
is already saved) showing the warning with a **Retry automation**
button and a **Copy automation** button that copies the manual-fallback
bundle below — only the automation is pending, never the access. An
explicit `POST /api/giltza/approval/ha-automation` remains only as that
retry inside the failure warning.

Before the first managed sync can succeed, add the **managed-flavour**
`rest_command:` block to `configuration.yaml` once (with your Giltza
public URL — it must be reachable **from HA**), then reload/restart HA:

```yaml
# configuration.yaml — managed-automation flavour (add once; reload REST commands or restart HA afterwards)
rest_command:
  giltza_approve_open:
    url: "https://YOUR_GILTZA_PUBLIC_URL/api/giltza/open-requests/{{ request_id }}/approve"
    method: "post"
    headers:
      Authorization: "{{ authorization }}"
      Content-Type: "application/json"
    payload: "{}"
    content_type: "application/json"
    timeout: 20
  giltza_deny_open:
    url: "https://YOUR_GILTZA_PUBLIC_URL/api/giltza/open-requests/{{ request_id }}/deny"
    method: "post"
    headers:
      Authorization: "{{ authorization }}"
      Content-Type: "application/json"
    payload: "{}"
    content_type: "application/json"
    timeout: 20
```

- GET first, idempotently: no automation at that id → create it; ours
  (marker present) already in the current `rest_command.*` shape with its
  embedded callback secret still matching the stored hash → **left
  unchanged** (not rewritten on every save); ours still carrying the old
  broken `http_request` actions → recognised as legacy and **rewritten**
  to the `rest_command.*` shape on the next sync (reusing the matching
  secret) instead of being treated as unchanged; foreign/user content at
  that id → refused (`409 ha_automation_conflict`), never overwritten.
  Concurrent saves are serialized in-process, so duplicates cannot be
  created. The status endpoint likewise never reports `ok` for a legacy
  `http_request`-shaped automation.
- **The configured Home Assistant token must be allowed to create
  automations** (an administrator token). Permission failures map to
  `ha_token_cannot_create_automation` (401/403 from HA); missing
  `rest_command` actions map to `ha_rest_command_missing`; the console
  shows the warning plus a link to these manual instructions **only**
  when a sync actually failed for a genuinely-cannot-create reason
  (permission, foreign-id conflict, missing rest_command block, or
  unsupported endpoint) — never in the normal success/unchanged state,
  and it disappears after a later save syncs successfully. Other
  failures map to `ha_unreachable` / `ha_token_missing`. On a failed
  save the access modal stays open with the warning, the **Retry
  automation** button and a **Copy automation** button (which copies the
  manual bundle below — two clearly separated blocks, with no real
  credential — so you can paste them into HA yourself); the same
  affordances appear in the Security warning surface and when reopening
  an approval access whose last sync failed.
- Credential (managed): creation generates a fresh secret scoped to
  approve/deny only. Giltza stores only its SHA-256 hash (config
  `approval_callback_secret_hash`); the plaintext is embedded **only in
  the auto-created automation config Giltza writes into your own HA**
  (the same trust domain that already holds the HA token), as the
  `data.authorization` value (`Bearer …`) it passes to
  `rest_command.giltza_*`, which the managed-flavour definition above
  renders into the `Authorization` header via `"{{ authorization }}"`.
  It is never returned by the API or shown in the UI. The automatic
  sync does not rotate a matching secret; only the explicit retry
  re-creates it. Anyone who can read that HA automation config can read
  the secret, so protect HA admin access accordingly; the manual path
  below (your own write token in HA `secrets.yaml`) is the alternative.
- The callback URL now lives in the `rest_command:` block (templated
  with the `{{ request_id }}` passed by the automation), not in the
  automation config. If your Giltza public URL changes, edit the two
  `url:` lines in `configuration.yaml` and reload/restart HA — no
  automation rewrite is needed for that.

**Manual fallback.** Register the phone as a Home Assistant Companion
device first (Settings → Devices & services → Home Assistant Companion on
the phone; the `notify.mobile_app_*` service appears). On Android the
action buttons then work directly; on iOS, actionable notifications
additionally require notification categories configured in the Companion
app (see the HA Companion notification documentation for your app
version). Then set the automation up yourself — the **Copy automation**
button in the sync-failure warning copies exactly the two blocks below
for you, clearly separated and labelled with where each goes:

1. Put a Giltza **write-scope** API token into HA `secrets.yaml` (the
   full header value, space included — never commit it):

```yaml
# secrets.yaml
giltza_approval_auth: "Bearer gz_REPLACE_WITH_YOUR_WRITE_TOKEN"
```

2. Add the **manual-flavour** `rest_command:` block to `configuration.yaml`
   (this is the only place the `!secret` reference belongs), then reload
   the REST commands or restart HA and verify the two actions exist:

```yaml
# configuration.yaml — manual flavour (Authorization from the HA secret)
rest_command:
  giltza_approve_open:
    url: "https://YOUR_GILTZA_PUBLIC_URL/api/giltza/open-requests/{{ request_id }}/approve"
    method: "post"
    headers:
      Authorization: !secret giltza_approval_auth
      Content-Type: "application/json"
    payload: "{}"
    content_type: "application/json"
    timeout: 20
  giltza_deny_open:
    url: "https://YOUR_GILTZA_PUBLIC_URL/api/giltza/open-requests/{{ request_id }}/deny"
    method: "post"
    headers:
      Authorization: !secret giltza_approval_auth
      Content-Type: "application/json"
    payload: "{}"
    content_type: "application/json"
    timeout: 20
```

3. Add the automation below to your HA automations — via the UI editor
   (Settings → Automations & scenes) paste/create it there. This block
   contains **no `!secret` and no credential at all** (the HA UI editor
   rejects `!secret` tags inside `automations.yaml`, which is why the
   Authorization header lives in the `configuration.yaml` block above);
   it only calls the two `rest_command` actions with the request id from
   the notification event tag:

```yaml
# automations.yaml / UI editor — manual copy (no secrets in this block)
- id: "giltza_open_approvals"
  alias: "Giltza: open approvals"
  description: "Manual copy of the Giltza-managed automation"
  triggers:
    - trigger: "event"
      event_type: "mobile_app_notification_action"
      event_data:
        action: "giltza_approve_open"
    - trigger: "event"
      event_type: "mobile_app_notification_action"
      event_data:
        action: "giltza_deny_open"
  conditions: []
  actions:
    - choose:
        - conditions:
            - condition: "template"
              value_template: "{{ trigger.event.data.action == 'giltza_approve_open' }}"
          sequence:
            - action: "rest_command.giltza_approve_open"
              data:
                request_id: "{{ trigger.event.data.tag }}"
        - conditions:
            - condition: "template"
              value_template: "{{ trigger.event.data.action == 'giltza_deny_open' }}"
          sequence:
            - action: "rest_command.giltza_deny_open"
              data:
                request_id: "{{ trigger.event.data.tag }}"
  mode: "single"
```

Credential (manual): the **automation block embeds no credential**; the
`configuration.yaml` `rest_command:` block references the HA secret
`giltza_approval_auth`, which holds your **write-scope** Giltza API token
(`"Bearer gz_…"`). That is the alternative to the managed path's dedicated
callback secret, which is embedded only in the auto-created automation.
The two flavours share the `rest_command.giltza_approve_open` /
`giltza_deny_open` names but have different definitions — install the
flavour matching how your automation was created, and if you switch from
manual to managed (or back), swap the block accordingly and reload/restart
HA. `YOUR_GILTZA_PUBLIC_URL` must be reachable **from HA**. The
notification `tag` Giltza sends is the numeric request id: the automation
passes it as `request_id`, and the `rest_command` templates interpolate it
into the callback URL.

## Telegram migration note (v1.2)

Telegram is gone: no bot, no `users`/`user_entities`/`pins` tables, no PINs,
no per-Telegram-user permissions. On boot, existing databases are cleaned
automatically — the three tables are dropped (`DROP TABLE IF EXISTS`) and
the orphan `config` keys (`bot_token`, `telegram_enabled`, `admin_id`) are
deleted. There is no data migration: Telegram users have no guest-link
equivalent, so re-create access as guest links from the console. The
guest `access_log` history is kept. Old `bot_token`/`admin_id` add-on
options are ignored; remove them from your Configuration (current
`config.yaml` only documents `port`).

## `external_url` migration note

The `external_url` add-on option is gone: the web UI is now the only
place that configures the public URL (stored in the database). After
updating, a previous Configuration-tab value is lost — open the console
and the setup wizard will ask for the URL again (or set it later in
Ajustes). Standalone deployments can still override it with the
`EXTERNAL_URL` environment variable.

## Programmatic API (v1)

Tokens are created/revoked in the console's **API** view (shown
once, SHA-256 hash stored, `read`/`write` scopes). New tokens always
carry an expiry (90 days by default, selectable at creation); changing
the administrator password invalidates tokens minted before the change,
while older tokens without an expiry keep working until revoked.
Minting a `write` token from a standalone session requires password or
passkey step-up. Read-scope payloads omit guest slugs and exact geofence
coordinates. See README → **API and MCP tokens** for the full rules. The
token API mirrors the console operations: list/create guests,
activate/deactivate (`PATCH /api/v1/guests/{slug}` with `{"active": …}`),
regenerate links, devices, activity and status. Interactive Scalar docs:
**API documentation (Documentación API)** at the bottom of the drawer
(embedded in the console) or standalone at `/docs`; the OpenAPI document
is served at `/api/v1/openapi.json`.
Details and curl examples: README → "Programmatic API (v1)". An MCP
server for AI clients lives at `/api/mcp` (console **MCP** page: endpoint,
tool catalogue and connection snippets; same tokens/scopes). Guest
links can also be personalised (`POST /api/v1/guests/{slug}/custom-link`,
or from the access editor; new custom slugs must be 16-50 characters
mixing at least one letter and one digit, while already-issued shorter
slugs keep working), and a fresh link only binds its first device
within 5 minutes of issuance (see README → Security).

## Backup and restore

There is no built-in backup job: back up the database file (or the
PostgreSQL dump) yourself, encrypted, off the host. The database holds
the Home Assistant token (or protects the PostgreSQL credentials) and
every access definition, so treat backups like admin credentials.

Where the data lives depends on how you installed:

- **Add-on (SQLite):** `/data/bot.sqlite`, which survives add-on updates.
- **Docker (SQLite, default Compose profile):** `/app/data/bot.sqlite`
  inside the `bot-data` volume.
- **Docker (PostgreSQL, `pg` profile):** the `pg-data` volume behind the
  `db` service; back it up with `pg_dump`, not by copying the data
  directory.
- **Local standalone run:** `bot.sqlite` in the working directory,
  unless `DATABASE_URL` points elsewhere.

To back up:

1. Stop the service (add-on stop, `docker compose stop`, or stop the
   local processes) so no write is in flight, then copy the SQLite file;
   for PostgreSQL, take a `pg_dump` of the `home_unlock` database (a dump
   taken while running is consistent — still store it encrypted).
2. Encrypt the copy with a tool you control, restrict who can read it,
   and copy it off the host (another machine or object storage you
   trust). An unencrypted copy on the same host is not a backup against
   host loss or theft.
3. Keep several dated copies and a retention you have actually tested:
   regularly restore the newest backup somewhere disposable to prove it
   still opens (see verification below). Old backups stay sensitive —
   delete expired ones securely instead of leaving them around.

To restore:

1. Stop the service completely.
2. Replace the data: for SQLite, put the decrypted backup file back at
   the path for your install type (add-on `/data/bot.sqlite`, Docker
   `/app/data/bot.sqlite` in its volume — keep owner-only permissions);
   for PostgreSQL, restore the dump into the database with `pg_restore`
   or `psql` against a clean database.
3. Restart the service and verify (next paragraph) before handing out
   links again.

Verification after any backup or restore:

1. `GET /api/giltza/health` on your public URL answers with `ok: true`
   (liveness only — see **Operator notes**).
2. Sign in as administrator (add-on: via Ingress; standalone: `/login`)
   and confirm the Access and Devices views load with your data.
3. Do a harmless entity check: view a granted entity's live state in
   the Devices view (or via Home Assistant) rather than opening a real
   door just to test, unless a test opening is safe and intended.

Uninstalling deletes the data with it: removing the add-on, or removing
the Compose volumes (`down -v`), destroys the database unless you kept
an encrypted backup first. Take (and test) that backup before
uninstalling if you may reinstall with the same history.

## Operator notes

- **Schedules fail closed.** An invalid guest schedule is rejected when
  you save it (creation and edit both validate; the save is refused with
  `invalid_schedule`). A malformed schedule already stored in the
  database (corrupt or hand-edited) denies access instead of granting
  it — the guest stops working until an administrator fixes the schedule.
- **HSTS follows the effective public URL.** The
  `Strict-Transport-Security` header is emitted when the effective
  public URL is HTTPS — the `EXTERNAL_URL` environment value, or the
  address saved in the web console (wizard or Settings (Ajustes)) when
  the environment value is unset. It is not env-only.
- **`NODE_ENV=production` is set by the shipped artifacts, not by you.**
  The Docker image sets it in its final stage (the Home Assistant add-on
  uses the same image, so it inherits this), and Compose sets it for both
  services. `run.sh` and the cron only enforce the resulting guards.
  Consequently the `ALLOW_DEV_ADMIN=1` bypass is refused at boot in
  production, and outside production it only works from a proven loopback
  peer — a LAN or public peer with the variable set no longer gets in.
- **Public health is liveness only; readiness is authenticated.**
  `GET /api/giltza/health` needs no login, is CORS-open by design, and
  exposes only `ok`, `app`, `version`, the configured public URL (or
  `null`), and the derived booleans `checks.externalUrlConfigured` and
  `checks.https` — no secrets, database state, or Home Assistant state.
  The authenticated status payloads (`/api/giltza/status` for the console,
  `/api/v1/status` for token callers) additionally expose how ready the
  install is: `ready` plus `readiness` with `db` (database answered),
  `ha` (Home Assistant reachable), and `cron` heartbeat detail
  (`lastRunAt`, `ageMs`, `staleAfterMs`, `ok`). Use the public endpoint
  only to prove reachability; use an authenticated status call to prove
  doors can actually open.
- **Door opening accepts an `Idempotency-Key`.** `POST /api/giltza/open`
  honours an optional `Idempotency-Key` header (the guest page sends a
  fresh one per tap and reuses it only for the automatic retry of that
  tap). Records are keyed by that key alone, with a payload fingerprint
  (guest, entity, device key, coordinates, passkey credential); they live
  5 minutes. Replaying the same key with the same payload returns the
  stored response (with an `Idempotent-Replay: true` header) without
  actuating Home Assistant again; reusing the key with a different
  payload is refused with `409 idempotency_conflict`. Without the header,
  behaviour is unchanged (no deduplication).

## Notes

- In add-on mode the web panel is reached through Home Assistant Ingress
  (authenticated with your HA login); standalone installs serve the same
  console after local sign-in (see **Admin access**).
- To run outside Home Assistant, use the Docker Compose setup described in
  the README with the documented environment variables.
- A background cron (`src/cron.ts`, started by `run.sh` next to the web
  server) deactivates guest links past their `expires_at` every 60 s.
