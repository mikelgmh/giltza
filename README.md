# Giltza

Giltza is a web console for managing home access through Home Assistant. An administrator creates a personal guest link for each person and grants that link specific Home Assistant entities (locks, buttons, switches, and similar devices discovered from Home Assistant) for a defined period or schedule. Guests open granted doors from a mobile web page. Every open attempt is checked on the server and recorded in an activity log. Giltza runs as a Home Assistant add-on (through Supervisor ingress) or as a standalone service, locally or in Docker. The console is available in nine interface languages, and a token-authenticated REST API and MCP server expose the same operations to Home Assistant automations, scripts, and AI clients.

**Live demo:** [mikelgmh.github.io/giltza](https://mikelgmh.github.io/giltza/) — fully interactive mock data running entirely in your browser (no backend, no Home Assistant).

> **Please read before exposing Giltza:** Giltza is not a certified access-control system. No penetration test and no dependency CVE scan were performed as part of the 2026-12-05 audit recorded in [SECURITY_NOTES.md](SECURITY_NOTES.md) — run `bun audit` on your deployment and verify the items listed there. HTTPS is mandatory for any publicly reachable install: plain HTTP is for LAN use on a trusted network only.

## Contents

- [Features](#features)
  - [Personal access links](#personal-access-links)
  - [Device binding](#device-binding)
  - [Usage limits](#usage-limits)
  - [Geofencing](#geofencing)
  - [Guest page](#guest-page)
  - [Admin console](#admin-console)
  - [Platform](#platform)
- [Prerequisites](#prerequisites)
- [Install as a Home Assistant add-on](#install-as-a-home-assistant-add-on)
- [Quick start (local)](#quick-start-local)
- [Docker](#docker)
  - [SQLite (default)](#sqlite-default)
  - [PostgreSQL](#postgresql)
  - [Manual build](#manual-build)
- [Configuration and environment variables](#configuration-and-environment-variables)
- [Exposing the console publicly](#exposing-the-console-publicly)
- [Security](#security)
  - [Threat model and trust boundaries](#threat-model-and-trust-boundaries)
  - [Guest link credentials](#guest-link-credentials)
  - [First-bind window](#first-bind-window)
  - [Device binding enforcement](#device-binding-enforcement)
  - [Multi-device passwords](#multi-device-passwords)
  - [Passkeys (WebAuthn)](#passkeys-webauthn)
  - [Server-side enforcement on open](#server-side-enforcement-on-open)
  - [Geofencing enforcement](#geofencing-enforcement)
  - [Administrator authentication](#administrator-authentication)
    - [Add-on mode: Supervisor ingress](#add-on-mode-supervisor-ingress)
    - [Standalone mode: local administrator account](#standalone-mode-local-administrator-account)
    - [Administrator passkeys (standalone only)](#administrator-passkeys-standalone-only)
    - [Pocket ID / OIDC sign-in (standalone only)](#pocket-id--oidc-sign-in-standalone-only)
    - [Legacy migration behind websocket-blocking proxies](#legacy-migration-behind-websocket-blocking-proxies)
    - [First-run setup risk](#first-run-setup-risk)
  - [API and MCP tokens](#api-and-mcp-tokens)
  - [Rate limiting](#rate-limiting)
  - [Transport and deployment hardening](#transport-and-deployment-hardening)
  - [Secrets handling](#secrets-handling)
  - [Known limitations and residual risks](#known-limitations-and-residual-risks)
  - [Operator checklist](#operator-checklist)
  - [Incident response](#incident-response)
- [Programmatic API v1](#programmatic-api-v1)
  - [API tokens](#api-tokens)
  - [Endpoints](#endpoints)
  - [Interactive documentation](#interactive-documentation)
  - [MCP server](#mcp-server)
- [Database](#database)
  - [SQLite database](#sqlite-database)
  - [PostgreSQL database](#postgresql-database)
  - [Drizzle commands](#drizzle-commands)
- [Multilingual](#multilingual)
- [Development](#development)
- [Releases (automated)](#releases-automated)
- [Project structure](#project-structure)
- [License](#license)

## Features

### Personal access links

- Each person gets a unique guest link at `/guest/<slug>` with access to specific entities. Entities are locks, buttons, switches, covers, and similar devices discovered from Home Assistant; nothing is hardcoded.
- Expiry presets are 24 hours, today until 22:00, 7 days, permanent, or custom. Custom access can use a one-off calendar range, a daily time window, a weekday (Monday to Friday) window, or picked weekdays with a time window.
- Expired links are deactivated automatically by a background cron that runs every 60 seconds. Deactivation never deletes the access or its history. Schedules are evaluated on the server for each open attempt.
- The console can show or download a QR code for any access, copy its link, and regenerate its link. Regeneration invalidates the old link, drops existing device bindings, and starts a new first-bind window (see [Security](#security)).
- Personalised slugs are optional. A custom slug makes the link `/guest/<custom>`; see [Guest link credentials](#guest-link-credentials) for the format and the security trade-off.

### Device binding

- By default a link binds to the first browser that opens it. Re-posting the same device key is idempotent, and a different device is rejected with HTTP 409.
- Multi-device access is optional and password-protected. When it is enabled, a strong password is mandatory and unlimited additional devices can bind after entering it. New browsers are shown a password prompt instead of the taken page.
- Passkeys are an optional per-access alternative to device binding and passwords. The first visitor enrolls a WebAuthn passkey; linking another device afterwards requires confirming with that same already-linked passkey, never the link alone. A sub-option can require the passkey on every opening, or use it only for linking (openings then authorize with the device key bound at link time). Requires an `https` public URL with a domain. See [Passkeys (WebAuthn)](#passkeys-webauthn).
- Administrators can list the devices bound to an access (browser, operating system, IP address, and bind date) and unlink all of them to allow a fresh first bind.

### Usage limits

- Each granted entity can have an optional maximum number of uses. Unlimited is the default. A successful open increments the counter for that entity.
- Counters can optionally roll over on a daily window (local midnight) or a weekly window (Monday).
- Exhausted entities are rejected on the server before Home Assistant is touched. On the guest page they are shown as disabled with a limit-reached message.

### Geofencing

- An access can optionally be restricted to an area: a point plus a radius (10 to 5000 metres) picked on a map in the admin console.
- The guest page asks for location permission and shows progress and error states, with guidance for denied permission.
- A fresh GPS fix is requested when the guest opens a door and sent only at open time, never at link or bind time. The server checks the coordinates on every open and shows a dialog when the guest is outside the area, without revealing the required point.

### Guest page

- Guests open doors with an arm-and-slide control, see live lock state for granted entities, and follow bound, not-bound, and already-taken flows.
- The page shows when the invitation ends and the time remaining (in days or hours, or no end date), any access schedule, and each door's remaining openings out of its limit (or unlimited, with the renewal date when a daily or weekly reset applies).
- A guest link can be installed to the home screen as a standalone app that launches that invitation directly (on iOS, via Share then "Add to Home Screen"). The service worker is network-only and never caches API responses, so there is no offline viewing or opening and a revoked or expired state cannot be resurrected from cache.
- After a rate limit, the page shows a cooldown countdown based on the server-provided retry delay instead of polling aggressively.
- Results are shown in in-page dialogs rather than native browser alerts.

### Admin console

The console views are named below in English. The interface defaults to English and is available in nine languages, selectable with the language selector (see [Multilingual](#multilingual)):

- **Home**: dashboard with a chart and recent activity.
- **Access**: people table with search and filters, plus an overflow menu per access (edit, copy link, QR code, duplicate access, regenerate, revoke or restore, delete, linked devices, view activity).
- **Devices**: discover entities from Home Assistant and link them as doors/devices. Linked devices can be renamed and given an optional advanced service payload.
- **Activity**: the access log, with filters and CSV export.
- **Data**: summary counters (total people and passes by state - active, expired, revoked - devices, total events, today's accesses, last access, app version, Home Assistant connection, and public URL) and exports (passes CSV, devices CSV, and the whole dataset as JSON).
- **API**: API token management and connection examples, with a link to the embedded Scalar API reference at `/docs`.
- **API documentation**: the interactive Scalar reference, also served standalone at `/docs` (see [Interactive documentation](#interactive-documentation)).
- **MCP**: MCP endpoint URL, tool catalogue, and copy-ready client snippets.
- **Security**: live rate-limit buckets with per-bucket unblock.
- **Settings**: Home Assistant connection, public URL, trusted proxies, the language selector, a way to reopen the setup wizard, and - in standalone installs only - changing the local administrator password (password change shares the sign-in rate-limit buckets; see [Rate limiting](#rate-limiting)).

Global search: Ctrl/Cmd+K opens the search palette (also available from the header search), which searches people and devices and offers navigation actions (all views, New access, Add device, API documentation, Settings, and - in standalone installs only - Change password). On mobile it opens inside the drawer.

The first-run setup wizard configures the installation. In standalone mode, step 1 creates the local Giltza administrator account and step 2 stores the Home Assistant URL and token. In add-on mode the wizard only asks for the optional public URL, because Home Assistant is Supervisor-managed. Progress is saved atomically after validation and a live Home Assistant probe, and saved changes apply without a restart.

Outside the add-on, the administrator signs in at `/login` with the local account. The Home Assistant token is not asked again after setup. The nine interface languages are selected with the language selector in the Settings view (and on guest pages); English is the default (see [Multilingual](#multilingual)).

### Platform

- Home Assistant add-on with ingress support (subpath-aware assets), `panel_icon`, and Supervisor-managed connection settings.
- SQLite by default or PostgreSQL, through Drizzle ORM, created and migrated automatically on boot.
- Docker image and Docker Compose deployment (see [Docker](#docker)).
- Token-authenticated REST API v1 at `/api/v1/*`, Scalar documentation at `/docs`, and an MCP server at `/mcp` (see [Programmatic API v1](#programmatic-api-v1)).
- Automated releases with semantic-release on push to `main` (see [Releases (automated)](#releases-automated)).
- Access is managed exclusively through guest links. Earlier versions included a Telegram bot, removed in v1.2. There is no migration of Telegram users: recreate their access as guest links. On boot, older databases are cleaned automatically (legacy Telegram tables and orphan config keys are dropped; guest access history is kept).

## Prerequisites

- A Home Assistant instance, either as a Supervisor add-on or standalone with a Long-Lived Access Token for Giltza.
- [Bun](https://bun.sh) for development, or [Docker](https://docker.com) for deployment.
- For passkeys (guest passkeys and administrator passkeys), an `https` public URL whose host is a registrable domain. Browsers will not create or sign WebAuthn credentials for plain-HTTP origins or IP literals; loopback is allowed for local development only (see [Passkeys (WebAuthn)](#passkeys-webauthn) and [Administrator passkeys (standalone only)](#administrator-passkeys-standalone-only)).
- For public guest links away from home, the server port reachable from outside plus a reverse proxy or tunnel terminating HTTPS in front of it, with that public address saved as the public URL. Inside your LAN the links work with the local address (see [Exposing the console publicly](#exposing-the-console-publicly)).
- Home Assistant entities in these discoverable domains, each with the default service used to open it: `button` (`press`), `lock` (`open`), `switch` (`turn_on`), `cover` (`open`), `scene` (`turn_on`), `automation` (`trigger`), `input_boolean` (`turn_on`), `script` (`turn_on`), `valve` (`open`), and `input_button` (`press`). Of these, the momentary domains — `button`, `input_button`, `automation`, `scene`, and `script` — have no reliable resulting state to observe, so openings through them actuate and are accepted without state verification; the remaining domains (`lock`, `cover`, `switch`, `input_boolean`, `valve`) are verified against the expected state where the service supports it.
- Bun version note (known inconsistency, not a requirement to reconcile by hand): the Docker image pins `oven/bun:1.4`, while the GitHub Actions workflows install Bun as `latest`. Development and CI may therefore run a newer Bun than the shipped image.

## Install as a Home Assistant add-on

1. In Home Assistant, go to Settings, then Add-ons, then Add-on Store.
2. Click the menu (top-right corner), choose Repositories, add `https://github.com/mikelgmh/giltza`, then close the dialog.
3. Search for Giltza in the store and open it.
4. Click Install, then Start.
5. Optionally enable Show in sidebar, Watchdog, and Auto update.

To update, click Update and then Restart on the add-on page.

On first launch, complete the setup wizard in the web console. Set the public URL there if guest links should work away from home (see [Exposing the console publicly](#exposing-the-console-publicly)).

## Quick start (local)

### 1. Clone and configure

```bash
git clone https://github.com/mikelgmh/giltza.git
cd giltza
cp .env.example .env
# Edit .env with your HA_URL and HA_TOKEN
```

### 2. Install and run

```bash
bun install
bun run build:web
bun run start        # web console (http://localhost:8099) plus expiry cron
```

Or run each part separately:

```bash
bun run dev:web      # web console with hot reload
bun run dev:cron     # expiry cron with watch mode
```

> Just browsing locally? `bun run dev:seed` seeds the dev database (local admin if none exists, a dummy unreachable Home Assistant, sample doors and guests) so `bun run dev:web` skips the wizard. See [Development](#development). Running it is idempotent, and it refuses to run while `SUPERVISOR_TOKEN` is set.

Open http://localhost:8099 and complete the first-run wizard. Step 1 creates your local Giltza administrator account (username and password). Step 2 asks for the Home Assistant URL and token once. After setup, `/` is the public guest home (the saved accesses of the browser that imported them), or the console when a valid administrator session is present. Administrators sign in at http://localhost:8099/login with the local account; the guest home header links there.

> Finish the wizard before exposing the port. On a virgin standalone install, wizard step 1 starts without a session, but the server accepts first-account creation only from a trusted local peer (loopback or peer-verified HA ingress) or with a valid `SETUP_TOKEN` (enter it in wizard step 1, or send it as the `X-Setup-Token` header / `setupToken` body field); any other peer is refused with HTTP 403 `setup_token_required`. Complete both wizard steps on a trusted network first, and only then publish the port or attach a reverse proxy or tunnel. While setup is incomplete with a public URL configured, the server logs a loud warning about exactly this. See [First-run setup risk](#first-run-setup-risk).

## Docker

### SQLite (default)

```bash
docker compose up -d
```

This builds and starts the `bot` service, which publishes port `8099` on the host (`8099:8099` in `docker-compose.yml`). Open http://localhost:8099 and complete the first-run wizard. The SQLite database is stored in the `bot-data` Docker volume at `/app/data/bot.sqlite`. The published port makes the console reachable beyond the host as well, so finish the wizard on a trusted network before exposing it further (see [First-run setup risk](#first-run-setup-risk)).

### PostgreSQL

```bash
docker compose --profile pg up -d
```

The `pg` profile does not replace the default SQLite service: it adds a PostgreSQL container (`postgres:16-alpine`, service `db`) and a second app instance (`bot-pg`) configured for PostgreSQL alongside `bot`, so the command above starts all three services. The two app instances are separate installations with separate databases. `bot` (SQLite) publishes `8099:8099` and `bot-pg` (PostgreSQL) publishes `8100:8099`, so both can run side by side without colliding: open http://localhost:8099 for the SQLite instance or http://localhost:8100 for the PostgreSQL instance. The PostgreSQL port itself is not published on the host; `db` is reachable only on the Compose network. Set a strong `DB_PASSWORD` in `.env` first; there is no default password, and an empty or `changeme` value fails fast at boot (see [Transport and deployment hardening](#transport-and-deployment-hardening)).

To run only the PostgreSQL stack, stop the default `bot` service if it is running and name `bot-pg` explicitly (this starts `bot-pg` and its `db` dependency, not `bot`):

```bash
docker compose stop bot
docker compose --profile pg up -d bot-pg
```

Open http://localhost:8100 for the PostgreSQL instance.

Stop with:

```bash
docker compose --profile pg down
```

### Manual build

```bash
docker build -t giltza .
docker run -p 8099:8099 --env-file .env -v bot-data:/app/data giltza
```

The `-p 8099:8099` publishes the app port on the host. Open http://localhost:8099 and complete the first-run wizard.

## Configuration and environment variables

Add-on installs do not need any of this for authentication. In add-on mode, sign-in and permissions go through Home Assistant via Supervisor ingress, and the Home Assistant connection is Supervisor-managed (internal URL `http://supervisor/core` with the Supervisor token). Do not set `HA_URL` or `HA_TOKEN` in add-on mode. The variables below are for standalone installs (local and Docker) unless stated otherwise.

Configuration precedence: an explicit environment value wins. The database `config` table (populated by the setup wizard or Settings) fills in the gaps. The add-on Configuration tab only covers networking (`port`); everything else is configured in the web UI and stored in the database.

| Variable | Required | Default | Description |
|---|---|---|---|
| `HA_URL` | Standalone, unless set in the wizard | - | Home Assistant URL (such as `https://home.example.com`). Not needed as an add-on. Can also be stored by wizard step 2. |
| `HA_TOKEN` | Standalone, unless set in the wizard | - | Home Assistant Long-Lived Access Token. Not needed as an add-on. Use a dedicated, minimal Home Assistant user for Giltza (see [Secrets handling](#secrets-handling)). Can also be stored by wizard step 2. |
| `SESSION_SECRET` | No | Generated and stored in the database | Secret used to sign standalone admin sessions (HMAC-SHA-256). When set, it must be at least 32 characters and not a known placeholder; shorter or placeholder values are treated as unset (the database random secret is used instead). Generate one with `openssl rand -hex 32`. Set it in the environment to keep sessions valid across database resets. Changing it invalidates existing sessions. |
| `SETUP_TOKEN` | No (non-local first setup) | Unset | One-time token that allows creating the first local administrator account from a non-local address (see [First-run setup risk](#first-run-setup-risk)). Present it as the `X-Setup-Token` header or the `setupToken` body field (alias `GILTZA_SETUP_TOKEN`; the `setup_token` body field is also accepted). Generate with `openssl rand -hex 32` and remove it once setup is complete. |
| `DATABASE_PROVIDER` | No | `sqlite` | `sqlite` or `postgres`. |
| `DATABASE_URL` | No | `bot.sqlite` | Connection string. Docker Compose sets `/app/data/bot.sqlite`; the add-on uses `/data/bot.sqlite` automatically. |
| `DB_PASSWORD` | Required for PostgreSQL | None (no default) | PostgreSQL password for the `pg` Compose profile or the `postgres` provider. Generate one with `openssl rand -base64 32`. Empty or `changeme` fails fast at boot. |
| `TRUSTED_PROXIES` | No | Loopback only | Comma-separated socket-peer IPs trusted to supply `X-Forwarded-For` for rate limiting. Needed when the reverse proxy runs on another host. The environment value wins; otherwise set it in Settings or the setup wizard, with no restart needed. |
| `EXTERNAL_URL` | No | - | Public base URL (for example `https://doors.example.com`, no trailing slash) used to copy absolute public guest links. Can also be set in the wizard or Settings. If the environment value is not an `https` URL, the server warns at boot (see [Transport and deployment hardening](#transport-and-deployment-hardening)). |
| `PORT` | No | `8099` | HTTP port for the web console. In add-on mode the configured add-on port option is propagated as `PORT`. |
| `OIDC_ENABLED` | No (Pocket ID sign-in) | Unset (disabled) | Enables Pocket ID / OIDC sign-in (standalone only). Accepts `1`, `true`, or `yes` (case-insensitive). Normally configured in the web console (Settings); the environment value wins over the console value. See [Pocket ID / OIDC sign-in (standalone only)](#pocket-id--oidc-sign-in-standalone-only). |
| `OIDC_ISSUER_URL` | No (Pocket ID sign-in) | Unset | OIDC issuer URL for Pocket ID; the discovery-document suffix is accepted and stripped. Normally configured in Settings; environment wins. |
| `OIDC_CLIENT_ID` | No (Pocket ID sign-in) | Unset | OIDC client ID issued by Pocket ID. Normally configured in Settings; environment wins. |
| `OIDC_CLIENT_SECRET` | No (Pocket ID sign-in) | Unset | OIDC client secret issued by Pocket ID. Normally configured in Settings; environment wins. Never returned by the setup API (only whether one is stored). The callback URL to register on the Pocket ID client is `<EXTERNAL_URL>/api/giltza/auth/oidc/callback` (see [Pocket ID / OIDC sign-in (standalone only)](#pocket-id--oidc-sign-in-standalone-only)); linking itself always happens in the console, never via environment variables. |
| `ALLOW_DEV_ADMIN` | No, development only | Unset | Local-development bypass only: with `ALLOW_DEV_ADMIN=1` and no `SUPERVISOR_TOKEN`, the console skips the login check so it can be browsed locally. Never set this in production. It is hard-disabled when `NODE_ENV=production` (fatal log plus boot refusal). |

Copy `.env.example` to `.env` and fill in your values.

## Exposing the console publicly

Guest links (`/guest/<slug>`) work outside your home only if the web console is reachable from the internet over HTTPS. Inside your LAN the links work with the local address. For access from anywhere else:

Requirements:

- The server port (`PORT`, default `8099`) reachable from outside.
- A public HTTPS address: a reverse proxy (Nginx, Caddy, Cloudflare Tunnel), Nabu Casa, DuckDNS, or your own domain or IP with a certificate.
- That address set as `EXTERNAL_URL` (standalone environment) or in the web console (setup wizard or Settings), so the console copies absolute public links.

After configuring it, verify reachability: the Access and Settings views probe `GET /api/giltza/health` on the configured public URL from the browser and report whether it is reachable (with a version-mismatch warning), unreachable, or not configured, with a Retry action. The endpoint is unauthenticated by design; see [Transport and deployment hardening](#transport-and-deployment-hardening) for exactly what it exposes.

Reverse proxy example (Caddy):

```caddyfile
doors.example.com {
    reverse_proxy 192.168.1.10:8099
}
```

Caddy issues the certificate automatically and, by default, preserves `Host` and sets `X-Forwarded-*` headers. With Nginx, use certbot (or your own certificates) and preserve the original host and protocol so the application sees which host the browser asked for. This is required by the admin same-origin check:

```nginx
proxy_pass http://192.168.1.10:8099;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

Your proxy must also sanitize client-supplied `X-Forwarded-For` (see [Rate limiting](#rate-limiting)), and must forward `X-Forwarded-Proto` so the session cookie gets its `Secure` flag when appropriate. In add-on mode administration goes through Supervisor ingress, and in standalone mode it uses the local Giltza administrator account, not the Home Assistant token.

For the full requirements and the reasons behind them, see [Transport and deployment hardening](#transport-and-deployment-hardening) and the [Operator checklist](#operator-checklist).

## Security

Giltza controls physical access to a home. This section describes what each mechanism protects, what it does not protect, and what an operator must configure. The dated source-code audit in [SECURITY_NOTES.md](SECURITY_NOTES.md) (2026-12-05) records findings H1-H3, M1-M10, and L1-L4 and a "To verify" list; where current code differs from that audit, this README follows the code.

### Threat model and trust boundaries

Assets to protect:

- Guest link slugs, which are bearer credentials for opening granted doors.
- Bound guest devices: the browser (and its stored device key) a link is bound to.
- Multi-device guest passwords, where enabled.
- The standalone administrator account, its password, and live admin session cookies.
- The Home Assistant long-lived token Giltza uses server-side. It can act as its Home Assistant user, so it is effectively full Home Assistant control for anyone who obtains it.
- API and MCP bearer tokens, and the database and its backups, which contain or protect the items above.
- The integrity of the activity log, and guest privacy (GPS coordinates sent at open time).

Trust boundaries:

- Public guest link: anyone who holds the URL, with no account, can reach the guest endpoints. The slug, plus a successful device bind, is the credential.
- Bound guest device: a browser holding the device key in `localStorage`. Possession of the link and of that browser (or a copy of its key) is treated as possession of a key to the granted doors.
- Standalone admin session: a browser holding the signed `session` cookie. State-changing requests with that cookie must also pass the same-origin check described below.
- Home Assistant Supervisor ingress: in add-on mode, the admin console is trusted only when the request arrives through the Supervisor ingress proxy, verified by socket peer IP. A published port does not by itself grant admin access.
- Home Assistant long-lived token: a server-side credential presented to the Home Assistant API. It is stored in the environment or database and must be treated accordingly.
- API and MCP bearer tokens: non-browser credentials for `/api/v1/*` and `/mcp`, scoped read, write or approve.
- Reverse proxy: terminates TLS and forwards `Host`, `X-Forwarded-Proto`, and `X-Forwarded-For`. Giltza relies on those headers only under the conditions described below (preserved `Host`; forwarded client IP trusted only from loopback or listed proxies).
- Container and database host: the container filesystem, volumes, database file, and backups. File permissions are one layer, not a substitute for encrypted backups and host access control.

What Giltza is not:

- It is not a substitute for a physical lock standard or a certified access-control system. It is an authorization layer in front of Home Assistant entities you already control.
- A valid link plus its bound device is effectively a key. Anyone holding both can open the granted doors within the access validity, schedule, use limits, and geofence (where configured).
- Server-side checks verify what the client reports. In particular, GPS coordinates are verified as reported; they are not proof of physical presence against a determined attacker (see [Known limitations and residual risks](#known-limitations-and-residual-risks)).
- No penetration test and no dependency CVE scan were run as part of the 2026-12-05 audit. Do not read this section as such an audit of your deployment.

### Guest link credentials

The slug is the guest-link credential. Generated slugs have the form:

```text
<readable-name-prefix>-<32 lowercase hex characters>
```

- The readable prefix is derived from the guest name (lowercased, accents removed, non-alphanumeric runs replaced with hyphens). It is cosmetic, for recognition in URLs and logs. All guessing resistance comes from the suffix.
- The suffix is 16 bytes (128 bits) from `crypto.randomBytes`, hex-encoded to 32 lowercase characters. The full slug therefore still matches the URL-safe pattern `^[a-z0-9-]+$`.
- This replaced an earlier `Math.random` suffix (4 characters, about 21 bits). `Math.random` is not a cryptographic random generator, and 21 bits was brute-forceable, especially combined with an unthrottled guest-status oracle. The guest-status endpoint is now rate-limited (see [Rate limiting](#rate-limiting)). Existing links created before the change keep working; only newly created and regenerated slugs use 128 bits.
- Uniqueness is enforced (slug is the primary key, with a collision-retry loop on generation).

Regeneration (link rotation) mints a fresh generated slug, moves the guest's entity grants to it, deletes the old device bindings, and resets `link_issued_at`. The old link stops working. Bindings are deliberately not carried over: the browser key is stored under the old slug, so a moved binding could never match again. The access-log history stays under the old slug as an audit trail.

Personalised (custom) slugs:

- Format: 16 to 50 characters, lowercase letters, digits, and hyphens, starting and ending with a letter or digit, mixing at least one letter and one digit. A fixed reserved list is rejected (covering internal routes such as `api`, `login`, `docs`, `mcp`, `guest`, `admin`, `setup`, and `settings`, plus internal view identifiers). An occupied slug returns HTTP 409 `slug_taken`. The minimum applies to newly set custom slugs only; custom slugs issued before this policy keep working.
- Setting a custom slug follows the same move as regeneration: grants follow the guest, device bindings are dropped, and the first-bind window restarts.
- Trade-off: a custom slug has no random suffix, so its guessing resistance is exactly the unpredictability of the string you choose. Short values and values without a digit are rejected for new custom slugs (see the format above), but even a compliant value is guessable if it follows an obvious pattern. If you use a custom slug, choose a long, hard-to-guess value (for example a multi-word passphrase with digits). Otherwise prefer the generated slug.

### First-bind window

A newly issued link can bind its first device only within 5 minutes of issuance. The anchor is `link_issued_at`, set at creation, on regeneration, on setting a custom slug, and when an administrator unlinks bound devices.

- While bound count is zero and the window has passed, the link is not linkable and a bind attempt is rejected (`bind_window_expired`). A never-bound link stops working until it is reissued (regenerate the link or set a custom slug, which resets the anchor).
- Devices that are already bound keep working after the window expires. The window gates only the first bind; it does not expire bound devices.
- Additional devices under multi-device access are gated by the multi-device password, not by this window.
- In the console, the post-creation waiting dialog supervises the window live (polling bound-device count) and returns to the editor on timeout without losing the form. Regenerating or customising a link from the console reopens that waiting dialog, and the access table/editor show the live countdown while a link is unbound.
- Legacy rows without `link_issued_at` fall back to `created_at` as the anchor (in practice already expired); reissue the link rather than relying on those rows.

### Device binding enforcement

- Single binding by default: the first browser to bind wins. Re-posting the same device key is idempotent (success with `already: true`). A different device key when at least one device is bound, without multi-device access, is rejected with HTTP 409 `device_already_registered`.
- The browser generates its device key with `crypto.randomUUID()` and stores it in `localStorage` under a per-slug key (`giltza.device.<slug>`).
- Where the key travels: the shipped guest page sends it in the `X-Device-Key` request header for the guest-status read, and in the JSON request body for bind and open requests. It is never placed in the URL by the shipped client, so it stays out of browser history and URL logs.
- Legacy fallback (residual exposure): the guest-status endpoint still accepts `?deviceKey=` (or `?device_key=`) as a query parameter for older cached clients; the header takes precedence when both are present. For those stale clients the key can still appear in server and proxy access logs and browser history until caches turn over. The fallback is accepted for backwards compatibility and should be removed in a later release.
- The server stores only the SHA-256 hash of the device key (`device_hash`, unique per guest slug), never the raw key. Registration also records the client IP and user agent for the admin device list.
- Administrator device control: the console lists bound devices (label, parsed browser and OS, IP, bind date; never hashes) and can unlink all devices for an access. Unlinking removes every binding and, when bindings existed, resets `link_issued_at` so the next device can bind within a fresh 5-minute window.
- Bind attempts are rate-limited per client IP (see [Rate limiting](#rate-limiting)), and failed attempts are logged.

### Multi-device passwords

Multi-device access is opt-in per guest access. When enabled, a password is mandatory; server-side validation rejects weak passwords (`weak_password`). The policy, shared with the local administrator account, is:

- Length: minimum 8 characters, maximum 128 characters.
- Character classes: at least one lowercase letter, one uppercase letter, one digit, and one symbol (non-alphanumeric character).

Storage and verification:

- Passwords are hashed with scrypt (N=16384, r=8, p=1, 16-byte random salt, 32-byte derived key) and verified with a constant-time comparison. Plaintext passwords are never stored or returned; APIs expose only a `hasPassword` boolean.
- Flow: if a link already has a bound device and multi-device access with a password is enabled, a new browser is shown a password prompt (the taken page becomes a password prompt). Entering the correct password binds that additional device; unlimited devices can bind this way, each after presenting the password. A missing password returns `password_required`; a wrong password returns `invalid_password`.
- Brute-force throttling: password attempts are rate-limited both per IP plus slug and globally per slug (see [Rate limiting](#rate-limiting)), so rotating source IPs does not multiply the guessing budget for a given link.

### Passkeys (WebAuthn)

Passkey protection is opt-in per guest access and mutually exclusive with the multi-device password model above: enabling it automatically disables the password option in the admin console, and the server likewise forces it off when a pass is created or updated with `requirePasskey: true`. Requires an `https` public URL whose host is a registrable domain (the WebAuthn RP ID; loopback is allowed for development), because browsers will not create or sign credentials for plain-HTTP origins or IP literals. Enabling the option is rejected when a configured public URL cannot serve WebAuthn.

- Enrollment replaces device binding: the first visitor creates a passkey instead of binding a device key, inside the same first-bind window (see [First-bind window](#first-bind-window)). Only the credential public key is stored (base64url COSE, in `guest_credentials`), never any private key material, which never leaves the authenticator.
- Additional devices: enrolling on a new device requires a fresh authentication assertion from an already-enrolled credential — the same passkey originally linked — verified server-side before anything is stored (`passkey_existing_required` when absent, `passkey_invalid` when verification fails). The passkey therefore replaces the multi-device password as the enrollment proof; holding the link alone can never enroll a new passkey. A synced passkey (iCloud/Google/Microsoft account) needs no separate enrollment per device: the same credential simply asserts on every device signed into that account. Device-bound authenticators (for example Windows Hello on one machine) each keep their own credential, created only under authorization of an already-enrolled one.
- Per-open verification (`requirePasskeyToOpen`, default on when passkeys are enabled): every opening additionally requires a fresh, single-use assertion with user verification (Face ID, fingerprint, or PIN), checked in the server-side open flow before Home Assistant is called; signature counters are tracked for clone detection, and synced authenticators reporting a constant zero counter are accepted only in the zero-to-zero case. With the sub-option off, the passkey gates linking only: at link time the browser's device key is bound under the same passkey authorization, and openings then authorize with that device key without any prompt. In this tier the legacy device-bind endpoint remains closed; linking always goes through the passkey endpoints.
- Administration: the console lists the enrolled credentials for an access (label, device type, synced versus device-bound, last used) and can revoke them individually; unlinking all devices, regenerating the link, setting a custom slug, or deleting the access also drops the credentials of the old link.

### Approval requests (`requireApproval`)

Opt-in per guest access: instead of opening directly, the guest's slide creates a pending request (5-minute expiry, one per guest+door) that notifies the administrator — with tappable Approve/Deny buttons when the chosen notify target is a Home Assistant Companion (`mobile_app_*`) device — or can be decided from the console's Opening requests screen. The notification buttons are URI actions: each selected device receives its own per-device approval token (only its SHA-256 hash is stored, bound to that request + device) embedded in a link to a public Giltza approval page, where the administrator confirms the decision — no HA automation, `rest_command`, or `configuration.yaml` step involved (see [DOCS.md](DOCS.md#approval-requests)). Approving runs the stored request through the exact same open execution (checks, one HA actuation, verification, use consume, audit) exactly once; denying is terminal, the first decision wins across devices, and a direct `/open` call on an approval access is refused server-side.

### Server-side enforcement on open

Every open attempt is re-checked on the server before Home Assistant is called. The public open endpoint applies, in order: the open rate limit; guest exists, is active, and is currently valid (expiry and schedule); the requested entity is granted to this guest; the entity is not exhausted; the presenting device key is registered for this guest (or, on passkey accesses with per-open verification enabled, a valid assertion from an enrolled credential is presented instead); geofence checks where configured; and a re-check of the grant and exhaustion immediately before actuation. Only then is exactly one Home Assistant service call made, after which the resulting state is verified where the domain supports it and the use counter is consumed on success. Failures are recorded in the activity log with a motive code.

Expiry and schedules:

- Expiry presets: `24h` (24 hours), `today22` (today at 22:00, or tomorrow at 22:00 if that time has passed), `7d` (7 days), `permanent` (no expiry), and `custom` (explicit `expiresAt`, required for this preset).
- Schedule modes: `once` (calendar date and time range), `daily` (time window every day), `weekdays` (Monday to Friday time window), and `custom` (picked weekdays, 0 = Monday to 6 = Sunday, plus time window). Overnight windows such as 22:00 to 06:00 are supported.
- A background cron runs every 60 seconds and deactivates guests whose `expires_at` has passed. It deactivates; it never deletes. Recurring schedules are evaluated per request, not by the cron.

Per-entity use limits:

- Each grant has `maxUses` (null means unlimited) and a `uses` counter, with an optional reset policy (`daily` at local midnight, `weekly` on Monday, or none for a lifetime total). Effective uses are computed after applying any rollover.
- Exhausted entities are rejected before any Home Assistant call (`entity_exhausted`), and the guest page shows them disabled with a limit-reached message.
- Consumption after a successful Home Assistant call is a single conditional atomic update: increment only where `max_uses IS NULL OR uses < max_uses` (or the reset window has rolled over), returning the updated row; zero rows updated is reported as `exhausted` instead of silently overshooting. All use consumption goes through this one code path.
- Bounded race-window caveat: across separate processes, concurrent opens that both pass the pre-check can both actuate before either consumes, so overshoot is bounded to at most one extra actuation in that exact race window (the counted limit still caps). In the normal single-process deployment, opens for the same guest and entity are serialized in-process, so a concurrent twin re-reads the grant and is rejected before actuating. If the atomic path is unavailable in a database driver, the code falls back to a non-atomic read-plus-write with a loud server warning, rather than degrading silently.

### Geofencing enforcement

Geofencing is opt-in per access and supplementary. It is not a security boundary against a determined attacker (see [Known limitations and residual risks](#known-limitations-and-residual-risks)).

- Configuration: a center point (latitude, longitude) plus a radius in metres, validated to latitude -90 to 90, longitude -180 to 180, and radius 10 to 5000. The exact point is stored on the server and shown only in the admin console.
- What the guest learns: the guest-status response exposes only whether a geofence exists (`hasGeo`) and the configured radius (`geoRadiusM`). It never exposes the center coordinates.
- At open time, and only at open time, the guest page requests a fresh GPS fix and sends latitude, longitude, and reported accuracy with the open request. Location is never sent at link or bind time. Missing coordinates on a geofenced access are rejected (`outside_area`).
- The server computes distance with a haversine implementation (geolib) and rejects opens outside the radius (`outside_area`). Error responses never reveal the required point, and neither responses nor the activity log store guest coordinates.
- Accuracy filter: a fix claiming accuracy worse than `max(1000 metres, 5 times the radius)` is rejected as too imprecise to decide distance (`gps_inaccurate`, a distinct code). An absent or unparseable accuracy claim is treated as sufficient (nothing to judge), so older clients keep working. The filter is deliberately lenient so ordinary indoor GPS still opens; it filters garbage fixes, it does not stop spoofing.
- Related disclosure control: for unbound browsers, live entity states in the guest-status response are masked as `unknown`. Names, counters, expiry, schedule, and radius are still returned before linking because the guest page needs them; exact geofence coordinates are never disclosed.

### Administrator authentication

There are two admin authentication modes. Add-on mode needs no Giltza login. Standalone mode uses a local Giltza administrator account and a signed session cookie.

| Mode | Credential | How it is verified |
|---|---|---|
| Add-on (Home Assistant Supervisor ingress) | The authenticated Home Assistant user, asserted by the Supervisor ingress proxy | Ingress header trusted only when the socket peer is the Supervisor (see below) |
| Standalone (local or Docker) | Local Giltza administrator username and password, created in setup wizard step 1 | Scrypt password check at `/login`; HMAC-signed `session` cookie afterwards |

#### Add-on mode: Supervisor ingress

- The Supervisor authenticates the Home Assistant user and proxies the request with an `X-Ingress-Path` header. There is no Giltza password in this mode.
- The header alone is not trusted. In add-on mode the request is accepted as ingress admin only when the TCP socket peer IP is one of the resolved Supervisor addresses (the `supervisor` and `hassio` hostnames are resolved and cached). A loopback peer is also trusted. A missing client address is denied.
- Fail-closed behaviour: if Supervisor addresses cannot be resolved (empty set, non-loopback peer), ingress authentication is denied with a server warning, never granted. The header-trust fallback only applies outside add-on mode, which returns earlier.
- Consequence: a forged `X-Ingress-Path` header sent from outside the Supervisor network (for example through the published port) is rejected. Publishing port 8099 for public guest links does not by itself grant admin access; admin endpoints additionally require ingress identity or, in standalone mode, a valid session.
- `config.yaml` publishes `8099/tcp` so a reverse proxy or tunnel can reach the guest pages. Admin APIs still require the checks above.

#### Standalone mode: local administrator account

- Account creation: wizard step 1 creates the single local administrator account (username and password). Usernames are 3 to 64 characters, starting with a letter or digit and then letters, digits, `.`, `_`, or `-`; they are stored normalized (trimmed, lowercased) so uniqueness and login are case-insensitive. Passwords must satisfy the same strong policy as multi-device guest passwords (8 to 128 characters with upper, lower, digit, and symbol) and are stored only as scrypt hashes (parameters as in [Multi-device passwords](#multi-device-passwords)). On a fresh install (no local account and no complete Home Assistant config yet), step 1 is accepted without a session only from a trusted local peer — a loopback effective client or peer-verified HA ingress (see [First-run setup risk](#first-run-setup-risk)) — or with the one-time `SETUP_TOKEN` presented as the `X-Setup-Token` header or the `setupToken` body field (`setup_token` also accepted); other peers fail closed with HTTP 403 `setup_token_required`, and a public client arriving through a same-host reverse proxy (loopback socket, public `X-Forwarded-For`) is judged by its forwarded address. The wizard step 1 form includes an optional setup-token field for this case. Only one local account can exist; later creation attempts return HTTP 409.
- Home Assistant credentials are separate: the Home Assistant URL and token are collected once, in wizard step 2 (tested live against Home Assistant before saving), or supplied by environment. They are never used as the admin credential afterwards. Sessions are signed with an independent secret (`SESSION_SECRET` or the generated database secret), never derived from the Home Assistant token, so rotating the Home Assistant token does not by itself invalidate admin sessions.
- Normal sign-in: `POST /api/giltza/auth/login` with username and password, checked against the scrypt hash. Unknown username and wrong password return the same generic HTTP 401 (`invalid_credentials`), with no user-enumeration signal. Sign-in attempts are rate-limited per IP plus account and globally per account (see [Rate limiting](#rate-limiting)); a successful sign-in resets those buckets.
- Session cookie: login issues a `session` cookie signed with HMAC-SHA-256, subject fixed, with a 12-hour TTL. Attributes are `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` is appended only when the login request arrived over HTTPS (directly, or via `X-Forwarded-Proto: https` from the proxy), so plain-HTTP LAN logins keep working. Logout clears the cookie (mirroring the `Secure` flag) and also revokes the presented token server-side in a durable denylist until its expiry, so a copied cookie stops working immediately, not only in that browser.
- `SESSION_SECRET` handling: the environment variable, when set to a usable value (at least 32 characters and not a known placeholder), wins. Otherwise a random secret (32 random bytes, hex-encoded) is generated on first boot and stored in the database (`session_secret` config row). Set `SESSION_SECRET` in the environment to keep sessions valid across database resets. Known placeholder values (for example `change-me-in-production` and `cambia-esto-en-produccion`, matched case-insensitively) and any value shorter than 32 characters — in the environment or stored in the database — are treated as unset and are never accepted for signing or verification (generate a usable value with `openssl rand -hex 32`); if no usable secret can be obtained (for example database unavailable and no environment secret), session creation refuses and verification denies everything (fail closed).
- Same-origin check (second CSRF layer): state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api/giltza/*` that carry a `session` cookie and are not ingress-authenticated must be same-origin. When the browser sends `Origin` (or, failing that, `Referer`), its host must match one of: the request URL host, the `Host` header, or the host of the configured `EXTERNAL_URL`. Requests with neither header (non-browser clients such as curl) are allowed. An unparseable source or request URL is denied. `X-Forwarded-Host` is deliberately not trusted in this check, because client code can control it; operators behind a reverse proxy must preserve `Host` (the `EXTERNAL_URL` host covers proxies that rewrite it to an internal name).
- Why Astro `checkOrigin` is disabled under ingress: `astro.config.ts` sets `security.checkOrigin: false`. The Supervisor ingress proxy rewrites `Host` while the browser sends the public Home Assistant `Origin`, so Astro's Origin-versus-Host check would reject legitimate console `POST`/`PATCH`/`DELETE` requests. Enforcement instead lives in `src/web/middleware.ts` using `isSameOriginRequest` above. Ingress-authenticated (peer-verified) requests skip this check, and public guest endpoints carry no session cookie, so they are unaffected.

#### Administrator passkeys (standalone only)

Administrator passkeys are an alternative way to sign in to a standalone console. They are not needed in add-on mode, where Supervisor ingress is the identity; the passkey endpoints refuse add-on installs.

- Enrollment: while signed in with the local administrator session, enrolling a passkey additionally requires the current administrator password (step-up, checked under the shared login rate limits). Only the credential public key is stored, never private key material, which never leaves the authenticator. Requires an `https` public URL with a registrable domain (loopback allowed for local development), for the same WebAuthn reason as guest passkeys.
- Sign-in: on the `/login` page, a fresh passkey assertion with user verification issues the ordinary admin session cookie — the same session a password sign-in mints. Attempts share the login rate-limit buckets, and a successful sign-in resets them like a password login.
- Revocation: an administrator passkey can be revoked individually from the signed-in console. Password sign-in is unaffected, so revoking the last passkey is safe; the local username and password always remain as a fallback.

#### Pocket ID / OIDC sign-in (standalone only)

Pocket ID sign-in via OpenID Connect is an alternative way to sign in to a standalone console. It is not needed in add-on mode, where Supervisor ingress is the identity; the OIDC endpoints refuse add-on installs. Configuration (enabled flag, issuer URL, client ID, and client secret) is normally saved in Settings, with the `OIDC_*` environment variables as the equivalent that wins over the console (see [Configuration and environment variables](#configuration-and-environment-variables)). The linked identity itself is never configured by environment: linking is always a deliberate in-console action, and only the linked identity is stored (in the database configuration).

- Linking: from Settings, while signed in, linking requires an admin session plus the current local password (step-up, checked under the shared login rate limits). The browser is then sent to the Pocket ID provider to sign in there. The provider redirects back to `<EXTERNAL_URL>/api/giltza/auth/oidc/callback` (register exactly that address as the callback URL on the Pocket ID client; when no public URL is configured, the request origin is used instead). The callback still requires the same admin session to be present, then stores the verified Pocket ID subject (`sub`) and email as the linked identity and returns to the console. The email is display-only; the subject is the identity that matters.
- Sign-in: only the linked Pocket ID subject can sign in with Pocket ID. A Pocket ID account that authenticates at the provider but is not the linked one is refused at the callback (with a generic redirect back to sign-in, never a reason oracle). On success the ordinary admin session cookie is issued and the browser lands on the console. Username-and-password sign-in remains available as a fallback whether or not Pocket ID is linked.
- Unlinking: from Settings, while signed in, the linked Pocket ID identity can be removed. Pocket ID sign-in then stops being available until an identity is linked again; password sign-in is unaffected.

#### Legacy migration behind websocket-blocking proxies

Installs created before local accounts existed migrate once: the operator signs in one last time with the stored Home Assistant token (body `haToken` only; any caller-supplied `haUrl` is ignored and the stored effective Home Assistant URL is always used). The token is validated live against that Home Assistant, including a websocket `auth/current_user` probe, and migration additionally requires a proven Home Assistant administrator (`isAdmin` must be true). Success issues a narrow migration session (subject `ha-migration`, 10-minute TTL) that authenticates nothing except creating the first local account, and it dies as soon as a local account exists. Once a local account exists, this migration mode is refused.

Websocket caveat: the proven-admin check runs over the Home Assistant websocket API. If a reverse proxy strips websocket upgrades (`Upgrade`/`Connection` headers) on the path to Home Assistant, the check cannot complete, the role is unknown rather than proven, and migration correctly fails closed with HTTP 403 (`not_admin`), even with the correct token. This is by design: migration claims the first administrator account, so an unverifiable role must never pass. Do not disable this check. Legitimate workarounds:

1. Allow the websocket upgrade on the proxy path to Home Assistant (forward `Upgrade` and `Connection` for the websocket endpoint), then retry the migration.
2. Temporarily point the stored Home Assistant URL at Home Assistant's direct LAN address, perform the migration (create the local account), and restore the public Home Assistant URL afterwards.

#### First-run setup risk

Wizard step 1 starts without a session on a virgin standalone install (no local account and no complete Home Assistant config yet), but the endpoint accepts first-account creation only from a trusted local peer or with a valid one-time enrollment token. A public peer without a valid `SETUP_TOKEN` is refused (HTTP 403, `setup_token_required`), so merely reaching the address during incomplete setup no longer allows claiming the first administrator account.

- What counts as local: a peer-verified HA ingress request, or a loopback socket peer with no forwarded client address (no `X-Forwarded-For`/`X-Real-IP`) or with a loopback forwarded client address (the first `X-Forwarded-For` entry, falling back to `X-Real-IP`). A missing or unknown client address fails closed. From any other address, set `SETUP_TOKEN` before first boot (alias `GILTZA_SETUP_TOKEN`; generate with `openssl rand -hex 32`) and present it as the `X-Setup-Token` header or the `setupToken` body field in wizard step 1 (the `setup_token` body field is also accepted); remove it once setup is complete.
- Finish setup on a trusted network before exposing anything: complete both wizard steps (local administrator account, then Home Assistant) over the LAN first, and only then publish the port or attach a reverse proxy or tunnel.
- While setup is incomplete and a public URL is configured, the server logs a loud warning once per public URL telling the operator to finish the wizard before exposing the port. The unauthenticated setup-status response in that state is redacted (configured Home Assistant URL, public URL, and trusted-proxy list are blanked).
- After the account exists, account creation is closed (HTTP 409 if an account already exists), and legacy installs with a complete stored Home Assistant config require a session or the proven-admin migration described above before the first account can be created.
- In add-on mode there is no local account to claim: the wizard is a single optional public-URL step behind Supervisor ingress.

### API and MCP tokens

Programmatic access (`/api/v1/*` and `/mcp`) uses dedicated bearer tokens, created and revoked in the console API view. Rules:

- Format and entropy: tokens start with the `gz_` prefix followed by 32 random bytes (`crypto.randomBytes`), base64url-encoded (256 bits of randomness). The plaintext token is shown exactly once, at creation time.
- Storage: only the SHA-256 hash of the token is stored. The token list shows only a short display prefix (the first characters of the token, including `gz_`), plus name, scope, creation date, last-used date, and revoked/status information. Revoked tokens are kept as a soft-revoked audit trail (`revokedAt`), not deleted.
- Scopes: `read` allows list and inspect operations (guests, devices, activity, status). `write` includes everything `read` does, plus exactly these extra operations: create a guest pass, activate or deactivate a guest (`PATCH /api/v1/guests/{slug}` with `{"active": ...}`), regenerate a guest link, and set a personalised link (`POST /api/v1/guests/{slug}/custom-link`). The same split applies to MCP tools (see [MCP server](#mcp-server)). `approve` is a separate, narrow capability: it can list open requests (with the write-level context: IP/user-agent and geo only on geofenced accesses) and approve or deny a single pending request — nothing else (no guest/device reads or mutations). A `write` token deliberately cannot approve requests, so a broad write credential never doubles as a door-opening credential.
- What even a `write` token cannot do: the v1 and MCP surfaces expose no endpoints for Home Assistant connection settings, API-token administration, or administrator accounts, and door deletion stays console-only. A leaked `write` token can manage guest passes within the exposed surface; it cannot reconfigure the Home Assistant connection, redefine doors, create or revoke tokens, or change admin credentials. Those remain session/ingress-admin operations in the console. The legacy console-only `GET/PUT /api/giltza/config` endpoint (pre-wizard HA connection editing) is deprecated and kept only for compatibility; use the setup wizard/Ajustes instead.
- Revocation is immediate: a revoked token is rejected on every subsequent call (`token_revoked`). Each use stamps `lastUsedAt` on a best-effort basis, at most once per minute per token.
- Expiry: every token minted through the console always carries an expiry — 90 days by default, selectable at creation (a relative lifetime of 1 to 3650 days, or an explicit future timestamp). An expired token is rejected (`token_expired`). Tokens minted before expiry existed have no expiry stored and keep working until revoked (or until the password-change invalidation below); new tokens cannot be minted without one.
- Write-token step-up: minting a `write` token from a standalone local administrator session requires re-authentication — the current password or a fresh administrator passkey assertion. Minting a `read` token needs no step-up; minting an `approve` token requires the same step-up as `write`. Sessions authenticated through Supervisor ingress (add-on mode) mint without step-up, because Home Assistant already authenticated that user; a standalone session with no local account to step up against fails closed and cannot mint write tokens.
- Password-change invalidation: changing the local administrator password invalidates every API/MCP token minted before the change (they are rejected with `token_epoch_mismatch`); tokens minted afterwards work normally.
- Read-scope payloads are minimised: a `read` token never receives guest slugs or exact geofence coordinates (`geoLat`/`geoLng`) in guest payloads — the slug is itself a bearer credential — and activity rows for `read` tokens omit the guest slug as well. The geofence radius is still returned. `write` tokens and the console keep the full payload. See [Programmatic API v1](#programmatic-api-v1) for endpoints.
- Errors: missing token returns HTTP 401 `token_missing`; unknown token returns HTTP 401 `token_invalid`; revoked token returns HTTP 401 `token_revoked`; expired token returns HTTP 401 `token_expired`; a token minted before the last administrator password change returns HTTP 401 `token_epoch_mismatch`; a token attempting an operation outside its scope (e.g. a `read` token writing, or a `write` token approving) returns HTTP 403 `forbidden_scope`.
- Never reuse the standalone admin session cookie or the Home Assistant long-lived token as an API token. Create a separate token per client, with the least scope that client needs (see [Programmatic API v1](#programmatic-api-v1)).

### Rate limiting

All limiters are fixed-window (the window starts at the first attempt in the window), in-memory, per instance, and reset on restart. Blocked requests return HTTP 429 with a JSON body containing `code: "rate_limited"` and `retryAfter` (seconds until the window resets). No `Retry-After` HTTP response header is emitted; clients should read the JSON field. A successful admin sign-in (or password change) resets that account's sign-in buckets.

| Surface | Limit | Key |
|---|---|---|
| Door opens (`POST /api/giltza/open`) | 5 per minute | Client IP |
| Device binds (`POST /api/giltza/guests/{slug}/devices`) | 20 per minute | Client IP |
| Guest-status reads (`GET /api/giltza/guests/{slug}/access`) | 30 per minute | Client IP |
| Multi-device guest password attempts | 10 per 10 minutes per IP + slug, and 10 per 10 minutes globally per slug | IP + slug; slug |
| Admin sign-in, and password change (shared buckets) | 10 per 10 minutes per IP + account, and 10 per 10 minutes globally per account | IP + account identity; account identity |

Notes on interpretation:

- "Per IP" always means per derived client IP (below), not per raw header value.
- The global per-account and per-slug buckets bound guessing even when source IPs rotate. Trade-off: an attacker can lock an account (or a guest password) for at most one window at a time by exhausting the global bucket.
- The Security panel (Security view) shows live buckets for every limiter (who is blocked, why, and until when) and lets an administrator unblock a single bucket. Panel data is in-memory and per instance, like the limiters themselves.

How the client IP is derived (`getClientIp`):

- The socket peer address (provided by the server adapter) is authoritative for untrusted callers. If the peer is present and is neither loopback nor a listed trusted proxy, that peer IP is the client identity and forwarding headers are ignored, so a direct attacker cannot rotate rate-limit buckets by forging `X-Forwarded-For`. Such an untrusted peer that sends forwarding headers is merely recorded as a suggested proxy candidate for the wizard/Settings UI; it is never trusted automatically.
- Forwarding headers are honoured only on a trusted path: when the socket peer is loopback (same-host proxy, the documented setup) or is listed in `TRUSTED_PROXIES` (environment value wins over the database value from Settings/wizard). On that path the first `X-Forwarded-For` entry is used, falling back to `X-Real-IP`, then `unknown`. When no socket peer is available (for example tests or a direct local run), the headers are used as before.
- Operator requirement: if your reverse proxy runs on another host (not loopback), you must list its IP in `TRUSTED_PROXIES` and your proxy must sanitize `X-Forwarded-For` (strip or rewrite client-supplied values), otherwise rate limiting either buckets every guest behind the proxy IP or trusts spoofable headers.

Limitation: limiters live in process memory only. A restart clears all buckets, and multiple instances do not share counters. They are a brute-force brake for the single-instance deployment Giltza targets, not a distributed quota.

### Transport and deployment hardening

- HTTPS is mandatory for any publicly reachable install; plain HTTP is LAN-only. Without TLS, the following travel in cleartext between client and server: guest slugs, device keys, multi-device guest passwords, the admin session cookie, API/MCP bearer tokens, and precise guest GPS coordinates. Giltza itself serves plain HTTP and terminates TLS at the operator's proxy (Caddy, Nginx, Cloudflare Tunnel, Nabu Casa, or a tunnel); it does not redirect to HTTPS.
- HSTS: when the EFFECTIVE public URL is an `https` URL — the `EXTERNAL_URL` environment variable, or the address saved in the web console (setup wizard or Settings) when the env value is unset — every response carries `Strict-Transport-Security: max-age=31536000; includeSubDomains`, pinning compliant browsers to HTTPS for future visits. No HSTS is emitted when the effective URL is `http` or unset. The decision is resolved through a short-lived (60 s) in-process cache, invalidated immediately when the URL is saved in the console.
- Security headers: HTML documents carry a Content-Security-Policy anchored on `default-src 'self'`, `object-src 'none'` and `frame-ancestors 'none'` (with `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` — the guest slug is a credential in the URL path and must never leak via Referer — and a minimal `Permissions-Policy` that only allows same-origin geolocation). The narrow allowances are Astro's inline island bootstrap scripts/styles and the exact external origins the app fetches from (CARTO basemap tiles/styles, the MapLibre demo-tile fallback, and Photon place search). API responses carry the document-independent subset (nosniff, frame denial, no-referrer). Two same-origin framing cases keep `frame-ancestors 'self'`/`SAMEORIGIN` instead of `'none'`/`DENY`: `/docs` (embedded in a same-origin iframe by the admin console) and Supervisor ingress (the Home Assistant frontend frames the add-on panel same-origin).
- Boot warning: `run.sh` warns loudly at boot whenever the `EXTERNAL_URL` environment variable does not start with `https://` (including when unset), because traffic then travels in cleartext. Behind a TLS-terminating proxy, set `EXTERNAL_URL` to the public HTTPS address.
- Public health endpoint: `GET /api/giltza/health` is unauthenticated by design (with `Access-Control-Allow-Origin: *`) so any browser can verify that the configured public URL really reaches this server; it returns only `ok`, the app name (`giltza`), the version, the configured public URL (or `null`), and the derived booleans `externalUrlConfigured` and `https` - no secrets, tokens, or hashes.
- Session `Secure` flag: as described under [Standalone mode: local administrator account](#standalone-mode-local-administrator-account), the cookie gets `Secure` when the login arrived over HTTPS, detected from the request URL or `X-Forwarded-Proto`. Your proxy must forward the real protocol (`X-Forwarded-Proto`) or the flag will not be set behind a TLS proxy.
- Proxy requirements (see the retained examples in [Exposing the console publicly](#exposing-the-console-publicly)): preserve the original `Host` header (required for the admin same-origin check to tell your console from an attacker's page; `EXTERNAL_URL` covers host-rewriting proxies), forward `X-Forwarded-Proto`, and sanitize `X-Forwarded-For` (with `TRUSTED_PROXIES` configured when the proxy is off-host, per [Rate limiting](#rate-limiting)).
- Add-on mode notes: administration requires peer-verified Supervisor ingress as described above, so the published `8099` port needed for public guest links does not expose the admin APIs. Guest links still need HTTPS in front of the port when reachable from the internet; ingress alone is not reachable by guests.
- Least-privilege container: the image pins its base (`oven/bun:1.4`, not a floating tag) and runs the server processes as the unprivileged `app` user (uid 10001). The container starts as root only so the entrypoint can fix volume ownership, then drops privileges with `gosu` before starting the web server and cron. `.dockerignore` excludes `.env`, SQLite files, `node_modules`, and VCS/editor files from the build context.
- Volume ownership caveat: fresh volumes inherit the image-owned data directory. Pre-existing root-owned volumes from older installs are repaired by the entrypoint for the known data locations and SQLite files (it never touches the Supervisor-owned `/data/options.json`). Custom database paths outside those locations can still need a one-time manual ownership fix; the server logs a fatal, specific error if the database is not writable instead of failing silently later.
- PostgreSQL password fail-fast: deployments refuse to start when the PostgreSQL password is empty or the old default `changeme` (the application throws a clear error, and the Compose `db` service receives no default password). Generate a strong value with `openssl rand -base64 32` and store it in `.env` as `DB_PASSWORD`. There is intentionally no default credential.
- SQLite file permissions: the SQLite database file is created with owner-only permissions (`0600`, best effort) because it holds the Home Assistant token. Treat this as one layer only; the host-side visibility of add-on storage is Supervisor-managed (see the verification list below).

### Secrets handling

- The Home Assistant long-lived token is all-powerful for its Home Assistant user, and Giltza must store it (environment or database) to call the Home Assistant API; Home Assistant REST tokens are not scoped to individual entities. Anyone who reads the database file, a backup, the environment, or add-on options material obtains full control as that Home Assistant user. Server-side calls are correctly limited to granted entities, but the stored credential itself is not.
- Use a dedicated, minimal Home Assistant user and token only for Giltza. Do not reuse your personal administrator token. Rotate the token periodically in Home Assistant, and update the Giltza configuration (environment or Settings/wizard) after rotation.
- Keep database backups encrypted, and restrict who can read the database file, backups, and `.env`. The `0600` SQLite permissions help inside the container; they do not protect backups or host-side copies.
- The Home Assistant token is never returned by the setup API: setup values expose only `haTokenSet` (a boolean), never the token itself, and tokens are never logged.
- `ALLOW_DEV_ADMIN=1` is a development-only bypass (no `SUPERVISOR_TOKEN`, non-add-on, local browsing) that skips the admin login check. It is hard-disabled in production: with `NODE_ENV=production` the bypass returns denied with a fatal log line, and both `run.sh` and the cron entrypoint refuse to boot in that combination. Never set it on a deployed or publicly reachable instance.

### Known limitations and residual risks

Read these as accepted risks, not as problems the mechanisms above claim to solve:

- Anyone holding a guest link plus its bound device (browser or copied device key) can open the granted doors. Treat links like keys: share only with the intended guest, revoke when done, and rotate if leaked. Forwarding a link forwards access until it expires, is revoked, hits its use limit, or is rotated.
- There is no per-open PIN or re-authentication on the guest phone by design for device-key accesses. An unlocked, unattended bound phone is sufficient for whoever holds it to open the granted doors. (The multi-device password gates adding devices; it is not a per-open prompt.) Passkey-protected accesses with per-open verification enabled are the exception: every opening requires the enrolled authenticator with user verification.
- GPS geofencing is spoofable. The server verifies the coordinates the phone reports; mock-location apps, rooted phones, and emulators can report arbitrary coordinates, with or without plausible accuracy values. Fresh fixes at open time and the accuracy filter raise the bar for casual misuse and garbage fixes only. Geofencing is not a boundary against a determined attacker holding a link and device key.
- Slug-validity oracle remains, at throttled rates: the guest-status endpoint distinguishes HTTP 404 (unknown slug) from HTTP 200 (known slug) at up to 30 requests per minute per IP. This is accepted because the guest page needs a "not found" state and 128-bit generated slugs make even a slow oracle impractical. Predictable custom slugs weaken this protection (see [Guest link credentials](#guest-link-credentials)).
- The legacy `?deviceKey=` query fallback on the guest-status endpoint still exposes device keys to URL logging (server logs, proxy logs, browser history) for stale cached clients that use it, until they refresh to the header-based client.
- Rate limits are per-instance and in-memory: a restart clears brute-force buckets, multiple instances each have their own budget, and the global per-account/per-slug buckets can be exhausted by an attacker to lock out legitimate sign-in or password attempts for one window.
- The same-origin check allows header-less non-browser requests (no `Origin`/`Referer`) by design, and `SameSite=Lax` does not cover every legacy-browser edge case. Do not browse untrusted pages while signed in as administrator.
- The application does not enforce HTTPS by itself: it serves plain HTTP, emits HSTS only when the effective public URL (env or console-saved) is HTTPS, and relies on the operator's TLS proxy. A misconfigured or missing proxy exposes every credential and coordinate listed above in cleartext.
- The Home Assistant token remains a static, plaintext, all-powerful stored credential by necessity. Rotation automation and backup encryption are operator responsibilities, not features Giltza provides.
- Dependency and runtime verification status (from SECURITY_NOTES.md, 2026-12-05, "To verify"): that audit was a source-code review plus unit tests and a production build. It did not run a penetration test or a dependency CVE scan (`bun audit` was not run as part of it; run `bun audit` on your deployment and review pinned versions). It also left unverified on real deployments: Supervisor IP resolution on a real HassOS install (the fail-closed branch assumes the happy path works), reverse-proxy header handling (that the proxy strips client-supplied `X-Forwarded-For` and that the console works through it), host-side permissions of add-on database backups, and Docker image behaviour of the pinned base with the privilege-dropping entrypoint on fresh and pre-existing volumes. Verify these in your environment; do not treat the audit notes as a clean bill for your deployment.

### Operator checklist

1. Serve the console publicly only over HTTPS, behind a TLS reverse proxy or tunnel you control. Plain HTTP is for LAN use only.
2. Finish the setup wizard on a trusted network before publishing any port, proxy, or tunnel (see [First-run setup risk](#first-run-setup-risk)). If the first account must be created from a non-local address, set `SETUP_TOKEN` first and enter it in wizard step 1.
3. Create a dedicated, minimal Home Assistant user and long-lived token used only by Giltza. Rotate the token periodically and after any suspected exposure. Never reuse it as an API token or admin credential.
4. Give every guest the shortest expiry that works, plus schedules and per-entity use limits where they matter. Prefer deactivation (reversible) for temporary removal and deletion only when the access is permanently retired.
5. Revoke or delete accesses you no longer need. Do not leave permanent, unlimited accesses lying around.
6. Rotate links (`regenerate`) instead of forwarding old links. Remember that regeneration drops device bindings and starts a new 5-minute first-bind window, so hand the new link to the guest promptly.
7. Unlink devices when a guest changes phone or a device is lost, stolen, or retired (see [Incident response](#incident-response)).
8. Create separate API tokens per client with the least scope they need (`read` unless writes are required). Revoke tokens you no longer use, and never reuse the admin session cookie or the Home Assistant token as an API token.
9. When the reverse proxy runs on another host, list it in `TRUSTED_PROXIES` and make sure the proxy sanitizes `X-Forwarded-For`. Preserve `Host` and forward `X-Forwarded-Proto`.
10. Keep Giltza and Home Assistant updated. Run `bun audit` on your deployment and review the results; see the verification status in [Known limitations and residual risks](#known-limitations-and-residual-risks).
11. Back up the database only in encrypted form, with access restricted to the application owner. Backups contain the Home Assistant token (or protect the PostgreSQL credentials) and all access definitions.
12. Do not browse untrusted pages while signed in as administrator, and sign out (or let the 12-hour session expire) when finished on a shared machine.
13. Review the Activity log regularly for unexpected failures, exhausted-limit hits, geofence rejections, and binds you do not recognise. Use the Security panel to inspect rate-limit buckets and unblock legitimate users you have verified.

### Incident response

Short, practical steps, in the order that limits damage first. All actions below are existing console/API features.

- Leaked guest link: regenerate the link from the Access view or `POST /api/v1/guests/{slug}/regenerate` with a `write` token. Rotation invalidates the old link immediately and drops its device bindings, so the leaked URL and the previously bound device stop working. If the access should simply be off for now, deactivate it instead (console revoke/restore, or `PATCH {"active": false}`), which is reversible. Delete the access only when it is permanently retired.
- Lost or stolen bound phone: in the console, unlink all devices for that access (the access's linked-devices action in the Access view, or the Devices device list for the guest), so the stored device-key hash can no longer be presented. Deactivate the access if the phone might be used before you can hand over a replacement, then reissue the link (regenerate, or unlink followed by a fresh bind within the new 5-minute window) for the replacement device. Also change the multi-device password if the access uses one and the phone may have known it.
- Leaked API token: revoke it immediately in the API view (or via the admin token endpoint). Revocation takes effect on the next call. Check the token's `lastUsedAt` in the list and review the Activity log for actions you do not recognise, then issue a replacement token (least scope) only if the client still needs access.
- Suspected Home Assistant token compromise: revoke and rotate the token in Home Assistant (profile security/long-lived tokens), then update the Giltza configuration (environment `HA_TOKEN` or Settings/wizard) with the new token. Review the Activity log for opens you did not authorise; note that Giltza's own activity records show guest-slug attempts, while direct Home Assistant misuse of the leaked token would appear in Home Assistant's own history. Giltza admin sessions are unaffected by the Home Assistant rotation (independent signing secret), so rotate the token for the Home Assistant side, not as a session remedy.
- Suspected admin compromise: deactivate affected guest passes first (Access view revoke, or API `PATCH {"active": false}` with a still-trusted `write` token), then change the local administrator password and rotate `SESSION_SECRET` so existing session cookies stop verifying. Review the Activity log and the Security rate-limit panel, unlink devices and regenerate links for accesses you cannot account for, and revoke API tokens you did not create. Treat the database as exposed if the host or backups may have been read (rotate the Home Assistant token as above as well).

## Programmatic API v1

Giltza exposes a token-authenticated REST API so Home Assistant automations and your own scripts can inspect and manage guest passes without a browser session. For example, revoke a cleaner's access when you leave home, or create a temporary pass from a calendar automation.

### API tokens

Create and revoke tokens in the console's API view. A token is shown once at creation (`gz_...`); only its SHA-256 hash is stored. The list shows a short display prefix, scope, creation and last-used dates, and status. Scopes:

- `read`: list and inspect guests, devices, activity, and status.
- `write`: everything above, plus creating passes, activating or deactivating them, regenerating links, and setting personalised links.

Revoking is immediate. New tokens expire by default after 90 days (selectable at creation), minting a `write` token from a standalone session requires password or passkey step-up, and changing the administrator password invalidates earlier tokens; legacy tokens without an expiry keep working until revoked. Treat tokens like passwords. A leaked `write` token can manage passes within the exposed surface, but it cannot change Home Assistant connection settings, door definitions, or admin accounts. Never use the admin session cookie or your Home Assistant token as an API token. See [API and MCP tokens](#api-and-mcp-tokens) for storage, expiry, step-up, read-scope minimisation, and limits.

### Endpoints

| Method and path | Scope | Description |
|---|---|---|
| `GET /api/v1/guests` | read | All guests (`valid`, `accessStatus`, granted `entities`) |
| `POST /api/v1/guests` | write | Create a pass (same body as the console form) |
| `GET /api/v1/guests/{slug}` | read | One guest |
| `PATCH /api/v1/guests/{slug}` | write | `{"active": true/false}` to activate or deactivate (reversible) |
| `POST /api/v1/guests/{slug}/regenerate` | write | Rotate the guest link (old one stops working, bindings dropped) |
| `POST /api/v1/guests/{slug}/custom-link` | write | Set a personalised slug (16-50 chars mixing letters and digits); drops bindings and starts a fresh bind window |
| `GET /api/v1/devices` | read | Linked doors/devices with live Home Assistant state (`unknown` if Home Assistant is unreachable) |
| `GET /api/v1/activity` | read | Access log: combinable filters, `X-Total-Count` header, CSV via `format=csv` |
| `GET /api/v1/status` | read | Home Assistant connectivity and version, app version, public URL, counters |

The first version intentionally has no guest DELETE and no full-edit PUT in v1. Deactivation is the reversible off switch.

```bash
BASE=http://localhost:8099/api/v1
curl -H "Authorization: Bearer gz_..." "$BASE/guests"
curl -X PATCH -H "Authorization: Bearer gz_..." -H "Content-Type: application/json" \
  -d '{"active": false}' "$BASE/guests/<slug>"
```

Request-body limit: requests to `/api/*` whose `Content-Length` exceeds 64 KiB (65,536 bytes) are rejected with HTTP 413 (`payload_too_large`) before routing. The public open endpoint (`POST /api/giltza/open`) additionally bounds chunked bodies while reading, so an over-cap chunked body is rejected the same way before JSON parsing; it also bounds `slug` and `entity_id` to 256 characters and `deviceKey` to 512 (over-long fields return HTTP 400 `invalid_body`).

Errors are JSON objects with `error` and `code` fields:

| HTTP status | Codes | Meaning |
|---|---|---|
| 401 | `token_missing`, `token_invalid`, `token_revoked`, `token_expired`, `token_epoch_mismatch` | No token, unknown token, revoked token, expired token, or token minted before the last administrator password change |
| 403 | `forbidden_scope` | A `read` token attempted a write operation |
| 400 | `invalid_body`, `weak_password`, `invalid_slug`, `not_found` | Invalid request body or referenced entity |
| 404 | `guest_not_found` | No guest with that slug |
| 409 | `slug_taken` | Personalised slug already in use (custom-link only) |
| 413 | `payload_too_large` | Request body over the 64 KiB cap (see the request-body limit above) |

### Interactive documentation

Open API documentation at the bottom of the console drawer, or from the Connection section of the API view. The Scalar reference is embedded in the console and also served standalone at `/docs`, with a built-in try-it console. Paste your token under Authentication to call the API from the browser. The OpenAPI 3.1 document lives at `/api/v1/openapi.json` (generated from `src/shared/openapi.ts`, kept in sync with the handlers in `src/shared/*-api.ts`).

Home Assistant native entities (one switch, sensor, or button per person) are a planned integration built on this API. Until then, `rest_command` or any script with a `write` token covers automations.

### MCP server

The same tokens also unlock an MCP (Model Context Protocol) server for AI clients. It is mounted at `/mcp` (Streamable HTTP, stateless, JSON responses). The console MCP page shows the endpoint URL, the tool catalogue, and copy-ready connection snippets.

Tools available to any valid token: `list_guests`, `get_guest`, `list_devices`, `get_activity`, `get_status`. Tools available only to `write` tokens: `create_guest`, `set_guest_active`, `regenerate_guest_link`, `set_custom_link`. Write tools are not registered for `read` tokens, so a read token does not see them in `tools/list`; calling one with a read token returns HTTP 403 `forbidden_scope`. The `approve_open_request`/`deny_open_request` tools exist only for `approve` tokens (which see no guest/device tools at all); `list_open_requests` is visible to every scope, sanitised for `read` and full-context for `write`/`approve`.

```bash
claude mcp add --transport http giltza http://localhost:8099/mcp \
  --header "Authorization: Bearer gz_..."
```

## Database

The database is created and migrated automatically on boot for both providers; no separate setup step is required.

### SQLite database

```dotenv
DATABASE_PROVIDER=sqlite
DATABASE_URL=bot.sqlite
```

Defaults by mode: local runs use `bot.sqlite` in the working directory; Docker Compose uses `/app/data/bot.sqlite` in the `bot-data` volume; the add-on uses `/data/bot.sqlite`, which survives add-on updates and backups. The file is created with owner-only permissions (`0600`); see [Transport and deployment hardening](#transport-and-deployment-hardening).

### PostgreSQL database

```dotenv
DATABASE_PROVIDER=postgres
DATABASE_URL=postgres://giltza:password@host:5432/giltza
DB_PASSWORD=<strong-password>
```

For the Compose `pg` profile, set `DB_PASSWORD` (generate with `openssl rand -base64 32`); Compose builds `DATABASE_URL` from it. The application also fails fast at boot if the password in `DATABASE_URL` is empty or `changeme`. In standalone setups `DATABASE_URL` carries the password itself.

### Drizzle commands

```bash
bun run db:generate    # Generate migration files
bun run db:push        # Push schema to database
bun run db:migrate     # Run pending migrations
bun run db:studio      # Open Drizzle Studio GUI
```

Older databases are cleaned automatically on boot: legacy Telegram tables (`users`, `user_entities`, `pins`) and orphan config keys (`bot_token`, `telegram_enabled`, `admin_id`) are dropped. Guest access history (`access_log`) is kept.

## Multilingual

Supported languages (nine in total), with English first as the default: `en` English, `es` Spanish, `pt` Portuguese, `it` Italian, `fr` French, `de` German, `eu` Basque, `zh` Chinese, and `ja` Japanese.

Selection: a dropdown selector in the console Settings view and on guest pages. The choice is stored in the `lang` cookie for one year. On first visit, before any choice is stored, the initial language is the browser language when supported (its primary subtag, so `es-ES` selects Spanish and `pt-BR` selects Portuguese) and English otherwise. Missing translations fall back to English. Web dictionaries live in `src/web/i18n/` and are kept in key parity across all nine languages, enforced by tests. Guest pages use the same dictionaries. The Scalar API reference at `/docs` keeps Scalar's own English UI, and the spec descriptions are in English too.

## Development

```bash
bun run dev:web       # Web console with hot reload
bun run dev:cron      # Expiry cron with watch mode
bun run dev:seed      # Seed dev DB: skip the wizard, sample doors/guests, dummy HA
bun run db:studio     # Browse database with Drizzle Studio
bun test              # Unit tests (Bun; uses a throwaway test.sqlite)
bun run test:e2e      # Playwright e2e (all APIs mocked; no DB or HA needed)
bun run build:web     # Production build
```

`dev:seed` is the local-browsing shortcut. It creates a local admin (`dev` / `Dev12345!` when none exists yet; an existing account is kept), points Home Assistant at an unreachable dummy (`127.0.0.1:9`, which the app tolerates with `unknown` device states), marks setup as seen, and adds sample doors, guests, and activity. It refuses to run when `SUPERVISOR_TOKEN` is set. These seeded credentials are for local development only; never seed a deployed instance.

See [CONTRIBUTING.md](CONTRIBUTING.md) for branches, Conventional Commits, canonical configuration (`src/env.ts`, plus `/data/options.json` in add-on mode; never use a relative SQLite path inside the container, persistent storage is `/data`), admin API auth rules, i18n parity, and how to run tests and the build.

Cleaning up before committing: local SQLite journal files and editor settings are safe to delete (they are already in `.gitignore`):

```bash
rm bot.sqlite-shm bot.sqlite-wal
rm -rf .vscode
```

## Releases (automated)

Pushes to `main` run the tests and the production build, then `semantic-release`. The version is derived from Conventional Commit messages (`feat:` to minor, `fix:`/`perf:` to patch, a `BREAKING CHANGE` in the body to major; `docs`, `test`, `chore`, `refactor`, and `ci` do not trigger a release by themselves). `package.json`, `src/env.ts` (`APP_VERSION`), `config.yaml`, and `CHANGELOG.md` are bumped and tagged automatically, and a GitHub release is created. Never bump the version by hand and never commit with a `release:` prefix; the release bot owns those commits. Details, including the one-time GitHub workflow-permissions setup, are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Project structure

```text
src/
+-- cron.ts                # Guest-link expiry cron (runs next to the web server)
+-- env.ts                 # Environment / add-on options resolution
+-- shared/
|   +-- auth.ts            # Signed admin sessions, session secret, logout revocation
|   +-- admin-auth.ts      # Ingress vs session admin check, same-origin check, dev bypass
|   +-- session-cookie.ts  # Session cookie attributes (Secure over HTTPS)
|   +-- setup.ts           # Effective config + validation + HA probes
|   +-- giltza.ts          # Guest expiry, HA re-exports, client-IP / trusted-proxy resolution
|   +-- ha-client.ts       # The single Home Assistant API client
|   +-- geo.ts             # Geofencing helpers (geolib haversine, accuracy filter)
|   +-- guest-password.ts  # Guest multi-device password rules (shared with local admin)
|   +-- rate-limit.ts      # Fixed-window in-memory limiters + registry for the security panel
|   +-- user-agent.ts      # Browser/OS parsing for linked devices
|   +-- guest-api.ts       # Shared guest cores (console + v1 API + MCP)
|   +-- activity-api.ts    # Shared activity response (JSON/CSV + total header)
|   +-- status-api.ts      # Shared status payload
|   +-- device-api.ts      # Shared device list + live HA state
|   +-- api-auth.ts        # Bearer API-token auth and scopes for /api/v1 and MCP
|   +-- openapi.ts         # OpenAPI 3.1 spec served at /api/v1/openapi.json
|   +-- mcp.ts             # MCP server tools (shared cores, served at /mcp)
|   +-- local-account.ts   # Local admin account rules
+-- db/                    # Drizzle schemas (sqlite/pg): guests, entities, devices, API tokens, access log, config, local accounts
+-- web/
|   +-- components/        # AccessConsole (all views), ApiDocs (Scalar), SetupWizard, guest views, ui/ primitives
|   +-- pages/             # index/login/guest pages, docs.astro (Scalar), mcp.ts (MCP endpoint), api/giltza/ (session APIs), api/v1/ (token APIs)
|   +-- i18n/              # es/en/pt/it/fr/de/eu/zh/ja dictionaries (key parity)
scripts/dev-seed.ts        # Optional: seed the dev DB (skip wizard, sample data)
```

## License

Licensed under the MIT License. See [LICENSE](LICENSE) for details. Contributions welcome.
