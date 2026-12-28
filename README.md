# 🏠 Giltza

**A web console to manage home access via Home Assistant, with guest links, schedules, multi-device passwords, usage limits, geofencing, multilingual support, a token-authenticated REST API with interactive Scalar docs, and Docker deployment.**

## Contents

- [✨ Features](#features)
  - [Personal access links](#personal-access-links)
  - [Device binding](#device-binding)
  - [Usage limits](#usage-limits)
  - [Geofencing](#geofencing)
  - [Guest page](#guest-page)
  - [Admin console](#admin-console)
  - [Platform](#platform)
- [📋 Prerequisites](#prerequisites)
- [🏠 Install as a Home Assistant add-on](#install-as-a-home-assistant-add-on)
- [🚀 Quick start (local)](#quick-start-local)
- [🐳 Docker](#docker)
  - [SQLite (default)](#sqlite-default)
  - [PostgreSQL](#postgresql)
  - [Manual build](#manual-build)
- [🔌 Programmatic API (v1)](#programmatic-api-v1)
- [🔧 Environment variables](#environment-variables)
- [🌍 Exposing the console publicly](#exposing-the-console-publicly)
- [🔒 Security](#security)
  - [What protects you](#what-protects-you)
  - [Known limitations and risks](#known-limitations-and-risks)
  - [Best practices](#best-practices)
- [🗄️ Database](#database)
  - [SQLite](#sqlite)
  - [PostgreSQL](#postgresql-1)
  - [Drizzle commands](#drizzle-commands)
- [🌐 Multilingual](#multilingual)
- [🧹 Cleaning up](#cleaning-up)
- [🛠️ Development](#development)
- [🔖 Releases (automated)](#releases-automated)
- [Project structure](#project-structure)
- [📄 License](#license)

---

## ✨ Features

### Personal access links
- **Guest links** — Each person gets a unique link (`/guest/<slug>`) with access to specific entities (locks, buttons, switches — discovered from Home Assistant, never hardcoded).
- **Expiry presets & schedules** — 24h, end-of-day, 7 days, permanent, or custom: one-off calendar ranges, daily, weekdays, or picked weekdays with time windows. Expired links auto-deactivate via cron (never deleted).
- **QR codes** — Show/download the QR of any access; copy or **regenerate** links (rotation invalidates the old one and copies the new one).

### Device binding
- **Single binding by default** — A link binds to the first browser that opens it; re-posting the same key is idempotent, another device gets `409`.
- **Multi-device (optional, password-protected)** — Allow unlimited devices per access, guarded by a mandatory strong password (8+ chars, upper/lower/number/symbol, scrypt-hashed, brute-force rate-limited). New browsers link by entering the password; the taken page becomes a password prompt.
- **Passkey required (optional, per access)** — Instead of a bound device/browser key, every opening must be confirmed with a WebAuthn passkey (Face ID / fingerprint / PIN user verification). A "Require passkey to open" sub-option can demote the passkey to linking-only proof: it still gates enrolling/linking devices, but openings then authorize with the device key bound at link time and never prompt. The first person to open the link enrolls their passkey inside the normal 5-minute first-bind window; enrolling on another device afterwards requires confirming with that same already-linked passkey (a fresh assertion replaces the multi-device password as enrollment proof — holding the link alone can never enroll a new passkey). A synced passkey needs no extra enrollment at all: the same credential simply works on every device signed into that account. Only public keys are stored (per-credential revocation included), and passkeys require an `https` public URL with a domain (not an IP or plain http); enabling the option is rejected otherwise.
- **Admin device control** — See every linked device (browser, OS, IP, date), unlink all to allow a fresh bind.

### Usage limits
- **Per-entity counters** — Optional max uses per lock/device (unlimited by default). Each successful open increments the counter; exhausted entities are rejected server-side **before** touching Home Assistant.
- **Guest feedback** — Exhausted doors show as disabled with a “limit reached (X of Y)” message.

### Geofencing
- **Area-restricted access** — Optional per-access location (point + radius picked on an embedded map). The guest page asks for location permission on load (spinner → tick / error states, iOS guidance included).
- **Server-side enforcement** — Coordinates are verified with haversine on every open; outside the area the guest gets a dialog (never revealing the required location). Location is only ever sent when opening, never when linking.

### Guest page
- **Slide to open**, live lock state, bound/not-bound/taken flows, link cooldown countdown after rate limits, QR-style dialogs instead of native alerts.

### Admin console
- **Inicio / Accesos / Dispositivos / Actividad / Datos / API / MCP / Seguridad / Ajustes** — Home dashboard (chart + recent activity), people table with search + filters and an overflow menu (edit, copy link, QR, regenerate, revoke/restore, delete, linked devices, view activity), device discovery from HA, real activity log, data summary/exports, the API view for API tokens + connection examples (with a drawer link to the embedded Scalar API reference at `/docs`), the MCP page (endpoint, tool catalogue, client snippets), and the Seguridad panel (live rate-limit buckets with per-bucket unblock).
- **First-run setup wizard** — HA connection probe, public URL help, re-openable from settings.
- **Standalone admin login** — Outside the HA add-on, sign in with a local Giltza administrator account (username + password created in the setup wizard); the HA URL + token are asked exactly once in the wizard.
- **Multilingual** — Nine UI languages (es, en, pt, it, fr, de, eu, zh, ja), toggle in the header, dictionaries kept in key parity (`src/web/i18n/`, enforced by tests).

### Platform
- **Home Assistant add-on** — Ingress support (subpath-aware assets), `panel_icon`, supervisor-managed config.
- **Database** — SQLite (default) or PostgreSQL via Drizzle ORM, auto-migrated on boot.
- **Security** — Scrypt password hashing, rate limits on opens/links/password attempts, unguessable slugs + device keys (only hashes stored).
- **Docker** — Ready-to-deploy with Docker Compose.
- **Programmatic API + MCP** — Bearer-token REST v1 (`/api/v1/*`) for Home Assistant and scripts, an MCP server (`/api/mcp`) for AI clients, and Scalar docs at `/docs` (see below).
- **Automated releases** — semantic-release on push to `main` (see below).

---

## 📋 Prerequisites

- A **Home Assistant** instance (Supervisor add-on, or standalone with a Long-Lived Access Token)
- [Bun](https://bun.sh) (for development) or [Docker](https://docker.com) (for deployment)

---

## 🏠 Install as a Home Assistant add-on

1. In Home Assistant, go to **Settings > Add-ons > Add-on Store**.
2. Click the **⋮** menu (top-right corner) > **Repositories**, add
   `https://github.com/mikelgmh/giltza`, then close the dialog.
3. Search for **Giltza** in the store and open it.
4. Click **Install**, then **Start**.
5. Optionally enable **Show in sidebar**, **Watchdog**, and **Auto update**.

To update to the latest version, just click **Update** and then **Restart**
in the add-on page.

On first launch, complete the setup wizard in the web console — set your
public URL there if you want guest links to work away from home
(see “Exposing the console publicly” below).

---

## 🚀 Quick start (local)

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
bun run start        # web console (http://localhost:8099) + expiry cron
```

Or run each part separately:

```bash
bun run dev:web      # web console with hot reload
bun run dev:cron     # expiry cron with watch mode
```

> **Just browsing locally?** `bun run dev:seed` seeds the dev database (local admin if none exists, a dummy unreachable HA, sample doors/guests) so `bun run dev:web` skips the wizard — see [Development](#development). Running it is idempotent, and it refuses to run inside the add-on.

Open http://localhost:8099, complete the first-run wizard — step 1 creates
your local Giltza administrator account (username + password), step 2 asks
for the Home Assistant URL + token once. From then on, `/` is the public
guest home (the saved accesses of the browser importing it; with a valid
administrator session it opens the console instead) and the administrator
signs in at http://localhost:8099/login with that local account — the
home header links there ("Sign in" / "Iniciar sesión").

> ⚠️ **Finish the wizard before exposing the port.** On a virgin install,
> wizard step 1 necessarily starts unauthenticated, so anyone who can
> reach the address while setup is incomplete could create (claim) the
> first administrator account. Complete both wizard steps on a trusted
> network first, and only then publish the port or attach a reverse
> proxy/tunnel. While setup is incomplete with a public URL configured,
> the server logs a loud warning about exactly this.

---

## 🐳 Docker

### SQLite (default)

```bash
docker compose up -d
```

The SQLite database is stored in a Docker volume (`bot-data`).

### PostgreSQL

```bash
docker compose --profile pg up -d
```

This starts both a PostgreSQL container and an app instance configured for PostgreSQL.

Stop with:

```bash
docker compose --profile pg down
```

### Manual build

```bash
docker build -t giltza .
docker run --env-file .env -v bot-data:/app/data giltza
```

---

---

## 🔌 Programmatic API (v1)

Giltza exposes a token-authenticated REST API so Home Assistant automations
and your own scripts can inspect and manage guest passes without a browser
session — for example, revoke a cleaner's access when you leave home, or
create a temporary pass from a calendar automation.

### API tokens

Create and revoke tokens in the console's **API** view. A token is
shown **once** at creation (`gz_…`); only its SHA-256 hash is stored — the
list only ever shows a short display prefix, scope, creation/last-used dates
and status. Scopes:

- `read` — list/inspect guests, devices, activity and status.
- `write` — everything above, plus create passes, activate/deactivate them
  (`PATCH …/guests/{slug}` with `{"active": false}`) and regenerate links.

Revoking is immediate. Treat tokens like passwords: a leaked `write` token
can manage passes, but it cannot change Home Assistant connection settings,
door definitions or admin accounts. Never use the admin session cookie or
your HA token as an API token.

### Endpoints

| Method & path | Scope | Description |
|---|---|---|
| `GET /api/v1/guests` | read | All guests (`valid`, `accessStatus`, granted `entities`) |
| `POST /api/v1/guests` | write | Create a pass (same body as the console form) |
| `GET /api/v1/guests/{slug}` | read | One guest |
| `PATCH /api/v1/guests/{slug}` | write | `{"active": true/false}` — activate/deactivate (reversible) |
| `POST /api/v1/guests/{slug}/regenerate` | write | Rotate the guest link (old one stops working) |
| `POST /api/v1/guests/{slug}/custom-link` | write | Set a personalised slug (e.g. `/guest/mikel`); drops bindings + fresh bind window |
| `GET /api/v1/devices` | read | Doors with live HA state (`unknown` if HA is unreachable) |
| `GET /api/v1/activity` | read | Access log: filters, `X-Total-Count` header, CSV via `format=csv` |
| `GET /api/v1/status` | read | HA connectivity/version, app version, counters |

First version intentionally has no guest DELETE and no full-edit PUT in v1 —
deactivation is the reversible off switch.

```bash
BASE=http://localhost:8099/api/v1
curl -H "Authorization: Bearer gz_..." "$BASE/guests"
curl -X PATCH -H "Authorization: Bearer gz_..." -H "Content-Type: application/json" \
  -d '{"active": false}' "$BASE/guests/<slug>"
```

Errors are JSON `{ "error", "code" }`: `401` for `token_missing` /
`token_invalid` / `token_revoked`, `403 forbidden_scope` when a read token
tries to write, `400` for invalid bodies, `404 guest_not_found`.

### Interactive docs (Scalar)

Open **Documentación API** at the bottom of the console drawer (or from
API → Conexión): the Scalar reference is embedded in the console and
also served standalone at `/docs`, with a built-in "try it" console — paste
your token under **Authentication** to call the API from the browser. The
OpenAPI 3.1 document lives at `/api/v1/openapi.json` (generated from
`src/shared/openapi.ts`, kept in sync with the handlers in `src/shared/*-api.ts`).

Home Assistant native entities (one switch/sensor/button per person) are a
planned integration built on this API; until then, `rest_command` or any
script with a `write` token covers automations.

### MCP server

The same tokens also unlock an MCP (Model Context Protocol) server for AI
assistants at `/api/mcp` (Streamable HTTP, stateless). The console **MCP**
page shows the endpoint URL, the tool catalogue and copy-ready connection
snippets. Tools: `list_guests`, `get_guest`, `list_devices`, `get_activity`,
`get_status` (any scope) and `create_guest`, `set_guest_active`,
`regenerate_guest_link`, `set_custom_link` (write scope only — read tokens do not see them).

```bash
claude mcp add --transport http giltza http://localhost:8099/mcp \
  --header "Authorization: Bearer gz_..."
```

## 🔧 Environment variables

> **Add-on installs don't need any of this for authentication.**
> When installed as a Home Assistant add-on, sign-in and permissions go
> through Home Assistant itself (Supervisor-managed): `HA_URL` and `HA_TOKEN`
> are provided by the Supervisor and must **not** be set. The variables below
> are for **standalone** installs (local / Docker) only.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `HA_URL` | Standalone only | — | Home Assistant URL (e.g. `https://home.example.com`). Not needed as an add-on (Supervisor-managed) |
| `HA_TOKEN` | Standalone only | — | Home Assistant Long-Lived Access Token. Not needed as an add-on (Supervisor-managed) |
| `SESSION_SECRET` | ❌ | (generated + stored in DB) | Static secret to sign standalone admin sessions |
| `DATABASE_PROVIDER` | ❌ | `sqlite` | `sqlite` or `postgres` |
| `DATABASE_URL` | ❌ | `bot.sqlite` | Connection string |
| `DB_PASSWORD` | ❌* | — (no default) | PostgreSQL password. Required for the `pg` compose profile / postgres provider; generate with `openssl rand -base64 32`. Empty or `changeme` fails fast at boot |
| `TRUSTED_PROXIES` | ❌ | — (loopback only) | Comma-separated proxy IPs trusted for `X-Forwarded-For` (rate limiting). Needed when the proxy runs on another host. Env wins if set; otherwise set it in the web console (Ajustes / setup wizard), no restart needed |
| `EXTERNAL_URL` | ❌ | — | Public base URL for shareable guest links |
| `PORT` | ❌ | `8099` | HTTP port for the web console |

Copy `.env.example` to `.env` and fill in your values.

---

## 🌍 Exposing the console publicly

Guest links (`/guest/<slug>`) only work outside your home if the web
console is reachable from the internet over **https**. Inside your LAN the
links work with the local address; for access from anywhere else:

**Requirements**

- The server's port (`PORT`, default `8099`) reachable from outside.
- A public **https** address: reverse proxy (Nginx, Caddy, Cloudflare
  Tunnel), Nabu Casa, DuckDNS, or your own domain/IP with a certificate.
- Set that address as `EXTERNAL_URL` (standalone) or in the web console
  (setup wizard / Ajustes) so the console copies absolute public links.

**Reverse proxy example (Caddy)**

```caddyfile
puertas.example.com {
    reverse_proxy 192.168.1.10:8099
}
```

Caddy issues the certificate automatically. With Nginx use certbot (or your
own certs) and preserve the original host + protocol so the app sees who the
browser asked for (required by the CSRF same-origin check):

```nginx
proxy_pass http://192.168.1.10:8099;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

(Caddy's `reverse_proxy` preserves `Host` and sets `X-Forwarded-*` by default.)

**Security warnings**

- The admin console is protected by your **Home Assistant login** (Ingress
  in the add-on, URL + token standalone): never expose plain http, and use
  a strong, unique HA token for Giltza.
- Guest links are unguessable and bound to the first browser that opens
  them, but anyone holding a link + bound device can open doors — share
  them only with the intended guest.
- Keep Giltza and Home Assistant updated.

**Migration note:** up to v1.1 Giltza included a Telegram bot; it has been
removed — access is managed exclusively with guest links (see `DOCS.md`).

## 🔒 Security

Giltza guards **physical access to your home**. This is the honest threat model:
what each mechanism protects, and what it does **not**.

### What protects you

- **Unguessable guest links** — Each access gets a unique `/guest/<slug>` URL.
  The slug is the credential: a readable name prefix plus 128 bits of
  cryptographic randomness (`crypto.randomBytes`, hex-encoded). Link rotation
  (`regenerate`) invalidates the old URL and drops old device bindings.
  The public guest-status endpoint is rate-limited (30 req/min/IP) so slugs
  cannot be probed at speed.
- **Single device binding + hashed device keys** — A link binds to the first
  browser that opens it; re-posting the same key is idempotent, any other device
  gets `409`. The browser key travels in the `X-Device-Key` header (never in
  the URL, so it stays out of logs and history); the server stores only its
  **SHA-256 hash**, never the key itself.
- **Optional multi-device passwords** — Multi-device access requires a strong
  password (8+ chars, upper/lower/number/symbol), stored as **scrypt** hashes and
  rate-limited against brute force (10 attempts / 10 min per IP + link).
- **Optional passkey requirement (WebAuthn)** — Per access, openings can require
  a passkey assertion signed with user verification against a fresh single-use
  challenge (verified server-side before any HA actuation, signature counter
  tracked). The credential replaces the copyable browser `deviceKey` entirely:
  a leaked link (or a copied device key) cannot open anything without the
  authenticator, and only public keys are stored. Enrollment follows the usual
  rules (5-minute first-bind window for the first credential; any later
  enrollment must be authorized by a fresh assertion from an
  already-enrolled credential — the passkey replaces the multi-device
  password as enrollment proof, never the link alone). Requires an `https` public URL whose host is a
  registrable domain (WebAuthn RP ID) — IP/plain-http installs cannot enable it.
- **Server-side enforcement** — Expiry, schedules, per-device use limits, and
  geofencing are all re-checked on the **server on every open**, before touching
  Home Assistant. Exhausted entities are rejected without actuating anything,
  and the use counter is incremented atomically (`UPDATE … WHERE uses < max_uses`)
  so concurrent opens cannot overshoot the limit.
- **Geofencing without leaking the target** — Guests only learn whether an area
  restriction exists (plus an approximate radius); the exact point lives only on
  the server and in the admin console, and `outside_area` errors never reveal it.
  The guest page sends a fresh GPS fix at open time, the server discards
  absurdly imprecise fixes, and unbound browsers get live states masked as
  `unknown`.
- **Signed admin sessions** — Standalone sign-in uses a local Giltza
  administrator account (username + password, scrypt-hashed) created in
  wizard step 1; the Home Assistant token is asked once, in wizard step 2,
  and is never an admin credential again (legacy installs migrate once
  with a proven-admin check against the stored HA). Login issues an
  HMAC-signed `HttpOnly`, `SameSite=Lax` session cookie (12h TTL), with
  the `Secure` flag whenever the login arrived over HTTPS. Session-cookie state changes additionally pass a
  same-origin check (`Origin`/`Referer` vs `Host`/`EXTERNAL_URL`). In add-on mode,
  admin requests must arrive through the Supervisor ingress proxy (peer-IP
  checked, fail-closed: unresolvable Supervisor IPs deny, never trust), so a
  forged `X-Ingress-Path` header from outside is rejected.
- **API tokens (programmatic access)** — `/api/v1/*` authenticates with dedicated Bearer tokens (`gz_…`, 256-bit random) created in the API view; only their SHA-256 hashes are stored (the list shows a short prefix, scope, dates and status), scopes are `read`/`write`, revocation is immediate, and every use stamps `lastUsedAt`. The plaintext token is shown exactly once at creation. A leaked `write` token can create/revoke/regenerate passes but cannot change HA connection settings, door definitions or admin accounts.
- **First-bind window** — A newly issued link (creation, regeneration, custom slug, or admin unlink) can bind its first device only within **5 minutes** (`link_issued_at`); after that, a never-bound link stops working until it is reissued. Already-bound devices keep working. The console's post-creation waiting dialog supervises this window live (polling bound-device count) and returns to the editor on timeout without losing the form. Regenerating or customising a link from the console reopens that waiting dialog, and the access table/editor show the live countdown while a link is unbound.
- **Legacy migration behind a websocket-blocking proxy** — The one-time
  legacy migration (creating the first local account on an install that
  predates local accounts) requires a *proven* Home Assistant
  administrator, checked live against the stored HA URL. If your reverse
  proxy strips websocket upgrades (`Upgrade`/`Connection` headers), that
  check cannot complete and the migration correctly fails closed with
  `403` — even with the right token. This is deliberate: the migration
  claims the first administrator account, so an unverifiable role must
  never pass, and this must not be "worked around" by disabling the
  check. To migrate legitimately in that situation, either allow the
  websocket upgrade on the proxy path to Home Assistant, or temporarily
  point the stored HA URL at Home Assistant's direct LAN address,
  perform the migration (create the local account), and restore the
  public HA URL afterwards.
- **Rate limits** — Opens (5/min/IP), device binds (20/min/IP), guest-status
  reads (30/min/IP), guest passwords (10/10 min per IP+slug **and** globally
  per slug), and admin sign-in (10/10 min per IP+account **and** globally per
  account, so rotating IPs does not multiply the guessing budget) are
  throttled in memory. The client IP
  comes from the socket peer; `X-Forwarded-For` is only trusted from loopback
  or `TRUSTED_PROXIES` peers, so attackers cannot rotate buckets by forging
  headers. Limits reset on restart and are not shared across instances.
- **Least-privilege container** — The image pins its base (`oven/bun:1.4`) and
  drops to an unprivileged user at runtime (the entrypoint fixes volume
  ownership first). PostgreSQL deployments fail fast without a strong
  `DB_PASSWORD` (there is no default credential), and the SQLite file holding
  the HA token is created with `0600` permissions.

### Known limitations and risks

- **Anyone holding a link + its bound device can open doors.** Treat links like
  keys: share only with the intended guest, revoke when done, rotate if leaked.
- **GPS can be spoofed.** Geofencing verifies the coordinates the phone
  *reports*; mock-location apps and emulators can lie. Fresh fixes at open time
  plus server-side accuracy rejection raise the bar for casual misuse, but it is
  not a security boundary against a determined attacker.
- **No PIN on the guest phone (unless passkey is required).** If the bound phone is unlocked and unattended,
  its owner (or anyone holding it) can open the granted doors. There is no
  per-open authentication on the guest side by design — except on accesses
  with the optional passkey requirement, where every opening needs the
  enrolled authenticator with user verification (Face ID / fingerprint / PIN).
- **Plain HTTP exposes everything.** Without HTTPS, slugs, device keys, guest
  passwords, the admin session, and guest GPS coordinates travel in cleartext.
  **Always put a TLS reverse proxy (Caddy, Nginx, Cloudflare Tunnel) in front
  of any publicly reachable install** — plain `http://` is LAN-only. When the
  public URL is https, the server emits `Strict-Transport-Security` and warns
  loudly at boot if `EXTERNAL_URL` is not https. Your proxy must preserve
  `Host` and forward the real protocol (`X-Forwarded-Proto`), otherwise the
  CSRF same-origin check cannot tell your console apart from an attacker's page.
- **The HA token is all-powerful.** Giltza needs a Home Assistant long-lived
  token that can actuate your devices; that token is stored (env/DB) and can do
  everything that HA user can. Use a **dedicated HA user + token only for
  Giltza**, rotate it periodically, keep database backups encrypted, and rely on
  the `0600` SQLite file permissions (plus volume ownership) as one layer only.
- **Rate limits are per-instance and in-memory.** A restart clears them. Set
  `TRUSTED_PROXIES` when the proxy runs on another host, and run behind a
  trusted reverse proxy that sanitizes `X-Forwarded-For`.
- **`ALLOW_DEV_ADMIN=1` is hard-disabled in production (dev only).** It is
  ignored when `NODE_ENV=production` (fatal log + boot refusal) — never set it
  outside local development without Home Assistant. Additionally, do not browse
  untrusted pages while logged in as admin.

### Best practices

1. Serve publicly only over **https** (see “Exposing the console publicly”).
2. Use a **dedicated, minimal HA user/token** for Giltza; rotate it.
3. Give every guest the **shortest expiry** that works, plus schedules/use
   limits where it matters; **revoke or delete** accesses you no longer need.
4. **Rotate links** (`regenerate`) instead of forwarding old ones.
5. Keep **Giltza and Home Assistant updated**, and run `bun audit` on your
   deployments; see [SECURITY_NOTES.md](SECURITY_NOTES.md) for the current
   audited findings list.

---

## 🗄️ Database

### SQLite

No setup needed. The database is auto-created.

```
DATABASE_PROVIDER=sqlite
DATABASE_URL=bot.sqlite
```

### PostgreSQL

```
DATABASE_PROVIDER=postgres
DATABASE_URL=postgres://giltza:password@host:5432/giltza
```

### Drizzle commands

```bash
bun run db:generate    # Generate migration files
bun run db:push        # Push schema to database
bun run db:migrate     # Run pending migrations
bun run db:studio      # Open Drizzle Studio GUI
```

---

## 🌐 Multilingual

Supported languages: `es` (Spanish, source), `en` (English), `pt`
(Portuguese), `it` (Italian), `fr` (French), `de` (German), `eu` (Basque),
`zh` (Chinese) and `ja` (Japanese) — nine in total.

The console language toggles in the header. Web dictionaries live in
`src/web/i18n/` and are kept in key parity across all nine languages
(enforced by tests). Guest pages use the same dictionaries. The Scalar API
reference at `/docs` keeps Scalar's own English UI; the spec descriptions
are in English too.

---

## 🧹 Cleaning up

Before committing, you can safely delete local SQLite journal files and editor settings:

```bash
rm bot.sqlite-shm bot.sqlite-wal
rm -rf .vscode
```

These are auto-generated or local-only files. All are already in `.gitignore`.

---

## 🛠️ Development

```bash
bun run dev:web       # Web console with hot reload
bun run dev:cron      # Expiry cron with watch mode
bun run dev:seed      # Seed dev DB: skip the wizard, sample doors/guests, dummy HA
bun run db:studio     # Browse database with Drizzle Studio
bun test              # Unit tests (Bun; uses a throwaway test.sqlite)
bun run test:e2e      # Playwright e2e (all APIs mocked — no DB or HA needed)
bun run build:web     # Production build
```

`dev:seed` is the local-browsing shortcut: it creates a local admin
(`dev` / `Dev12345!` when none exists yet — an existing account is kept),
points HA at an unreachable dummy (`127.0.0.1:9`, which the app tolerates
with `unknown` device states), marks setup as seen, and adds sample doors,
guests and activity. It refuses to run when `SUPERVISOR_TOKEN` is set.

See [CONTRIBUTING.md](CONTRIBUTING.md) for branches, Conventional Commits,
and how to run tests/build.

## 🔖 Releases (automated)

Pushes to `main` run `semantic-release`: the version is derived from
Conventional Commit messages (`feat:` → minor, `fix:` → patch), and
`package.json`, `src/env.ts` (`APP_VERSION`), `config.yaml`, and
`CHANGELOG.md` are bumped and tagged automatically. Never bump the version
by hand — just write proper commit messages. Details in
[CONTRIBUTING.md](CONTRIBUTING.md) (including the one-time GitHub
workflow-permissions setup).

## Project structure

```
src/
├── cron.ts               # Guest-link expiry cron (runs next to the web server)
├── env.ts                # Environment / add-on options resolution
├── shared/
│   ├── auth.ts           # Signed admin sessions
│   ├── admin-auth.ts     # Ingress vs session admin check (+ dev bypass)
│   ├── setup.ts          # Effective config + validation + HA probes
│   ├── giltza.ts         # Guest expiry, HA actions, rate-limit helpers
│   ├── ha-client.ts      # The single Home Assistant API client
│   ├── geo.ts            # Geofencing helpers (geolib)
│   ├── guest-password.ts # Multi-device password rules
│   ├── user-agent.ts     # Browser/OS parsing for linked devices
│   ├── guest-api.ts      # Shared guest cores (console + v1 API)
│   ├── activity-api.ts   # Shared activity response (JSON/CSV + total header)
│   ├── status-api.ts     # Shared status payload
│   ├── device-api.ts     # Shared device list + live HA state
│   ├── api-auth.ts       # Bearer API-token auth and scopes for /api/v1
│   ├── openapi.ts        # OpenAPI 3.1 spec served at /api/v1/openapi.json
│   ├── mcp.ts            # MCP server tools (shared cores, /api/mcp)
│   └── local-account.ts  # Local admin account rules
├── db/                   # Drizzle schemas (sqlite/pg): guests, entities, API tokens, access log, config
└── web/
    ├── components/       # AccessConsole (all views), ApiDocs (Scalar), SetupWizard, guest views, ui/ primitives
    ├── pages/            # index/login/guest pages, docs.astro (Scalar), api/giltza/ (session APIs), api/v1/ (token APIs), mcp.ts (MCP endpoint)
    └── i18n/             # es/en/pt/it/fr/de/eu/zh/ja dictionaries (key parity)
scripts/dev-seed.ts       # Optional: seed the dev DB (skip wizard, sample data)
```

---

## 📄 License

Open source. Contributions welcome.
