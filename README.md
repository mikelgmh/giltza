# 🏠 Giltza

**A web console to manage home access via Home Assistant, with guest links, schedules, multi-device passwords, usage limits, geofencing, multilingual support, and Docker deployment.**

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
- **Accesos / Dispositivos / Actividad / Ajustes** — People table with search + filters and an overflow menu (edit, copy link, QR, regenerate, revoke/restore, delete, linked devices), device discovery from HA, real activity log, public-URL settings.
- **First-run setup wizard** — HA connection probe, public URL help, re-openable from settings.
- **Standalone admin login** — Outside the HA add-on, sign in with a local Giltza administrator account (username + password created in the setup wizard); the HA URL + token are asked exactly once in the wizard.
- **Multilingual** — English (default) and Spanish, toggle in the header, dictionaries in lockstep (`src/web/i18n/`).

### Platform
- **Home Assistant add-on** — Ingress support (subpath-aware assets), `panel_icon`, supervisor-managed config.
- **Database** — SQLite (default) or PostgreSQL via Drizzle ORM, auto-migrated on boot.
- **Security** — Scrypt password hashing, rate limits on opens/links/password attempts, unguessable slugs + device keys (only hashes stored).
- **Docker** — Ready-to-deploy with Docker Compose.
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
  reads (30/min/IP), and guest passwords are throttled in memory. The client IP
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
- **No PIN on the guest phone.** If the bound phone is unlocked and unattended,
  its owner (or anyone holding it) can open the granted doors. There is no
  per-open authentication on the guest side by design.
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

Supported languages: `en` (English), `es` (Spanish).

The console language toggles in the header. Web dictionaries live in
`src/web/i18n/` (`es.json`/`en.json`, always in lockstep). Guest pages use
the same dictionaries.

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
bun run db:studio     # Browse database with Drizzle Studio
```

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
├── homeassistant.ts      # Home Assistant API client
├── env.ts                # Environment / add-on options resolution
├── shared/
│   ├── auth.ts           # Signed admin sessions (HA login)
│   ├── admin-auth.ts     # Ingress vs session admin check
│   ├── setup.ts          # Effective config + validation + HA probes
│   ├── giltza.ts         # Guest expiry, HA actions, rate limit
│   ├── geo.ts            # Geofencing helpers (geolib)
│   ├── guest-password.ts # Multi-device password rules
│   └── user-agent.ts     # Browser/OS parsing for linked devices
├── db/                   # Drizzle factory, guests, entities, access log, config
└── web/
    ├── components/       # AccessConsole, SetupWizard, guest views, GeoMapPicker, ui/map
    ├── pages/api/giltza/ # Admin + public guest APIs
    └── i18n/             # es.json / en.json
```

---

## 📄 License

Open source. Contributions welcome.
