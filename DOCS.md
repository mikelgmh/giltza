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
   built-in web console — Inicio, Accesos, Dispositivos, Actividad, Datos,
   API (tokens) and Ajustes (open the add-on and click
   **Open Web UI**, served via Ingress — no extra port or password required).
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
(setup wizard on first run, Ajustes view afterwards) and stored in the
SQLite database, which lives in `/data` and survives add-on updates
and backups.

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
3. Set that public URL in the web UI (setup wizard, or Ajustes later —
   the URL field, no trailing slash). The console will then copy absolute
   public links.

Security notes:

- Guest endpoints are public by design: opening a door needs the
  unguessable link `slug` **plus** the device key bound on first visit.
  Only the first browser to open a link can bind it; the admin sees the
  binding status when editing the guest and can unlink it to allow a
  fresh first bind. Failed attempts are rate-limited and logged.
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
- The admin console (`/`) is only served through Home Assistant Ingress.
  Direct hits get a neutral public landing instead: with exactly one
  stored guest key the browser jumps straight to that guest page, with
  several it lists them to choose from. Standalone behaves the same way
  at `/` for a visitor without an administrator session: the guest
  landing (same localStorage behaviour, header link to the sign-in),
  the console at `/` once signed in, and the sign-in form itself at
  `/login`. In add-on mode `/login` just redirects back to `/`.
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
once, SHA-256 hash stored, `read`/`write` scopes). The token API mirrors
the console operations: list/create guests, activate/deactivate
(`PATCH /api/v1/guests/{slug}` with `{"active": …}`), regenerate links,
devices, activity and status. Interactive Scalar docs: **Documentación
API** at the bottom of the drawer (embedded in the console) or standalone
at `/docs`; the OpenAPI document is served at `/api/v1/openapi.json`.
Details and curl examples: README → "Programmatic API (v1)". An MCP
server for AI clients lives at `/api/mcp` (console **MCP** page: endpoint,
tool catalogue and connection snippets; same tokens/scopes). Guest
links can also be personalised (`POST /api/v1/guests/{slug}/custom-link`,
or from the access editor; new custom slugs must be 16-50 characters
mixing at least one letter and one digit, while already-issued shorter
slugs keep working), and a fresh link only binds its first device
within 5 minutes of issuance (see README → Security).

## Notes

- The web panel is only reachable through Home Assistant Ingress
  (authenticated with your HA login).
- To run outside Home Assistant, use the Docker Compose setup described in
  the README with the documented environment variables.
- A background cron (`src/cron.ts`, started by `run.sh` next to the web
  server) deactivates guest links past their `expires_at` every 60 s.
