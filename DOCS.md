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
