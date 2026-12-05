# 🏠 Giltza

**A web console to manage home access via Home Assistant, with guest links, multilingual support, and Docker deployment.**

---

## ✨ Features

- **Guest links** — Each person gets a unique link (`/guest/<slug>`) with an expiry date/schedule and access to specific entities (locks, buttons, etc.).
- **Device binding** — A link binds to the first browser that opens it; the admin can unlink it to allow a fresh bind.
- **Dynamic entity management** — Entities are stored in the database, discovered from Home Assistant or added manually. No hardcoded doors.
- **Admin console** — Web panel to manage guest links, devices, recent activity, and settings.
- **Standalone admin login** — Outside the Home Assistant add-on, the admin signs in with a HA URL + long-lived token (validated live).
- **Multilingual** — English and Spanish (toggle in the console header).
- **Database** — SQLite (default) or PostgreSQL via Drizzle ORM.
- **Docker** — Ready-to-deploy with Docker Compose.

---

## 📋 Prerequisites

- A **Home Assistant** instance (Supervisor add-on, or standalone with a Long-Lived Access Token)
- [Bun](https://bun.sh) (for development) or [Docker](https://docker.com) (for deployment)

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

Open http://localhost:8099, complete the first-run wizard (HA URL + token),
then sign in with the same HA credential.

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

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `HA_URL` | ✅ | — | Home Assistant URL (e.g. `https://home.example.com`) |
| `HA_TOKEN` | ✅* | — | Home Assistant Long-Lived Access Token (*not needed in the add-on: Supervisor-managed) |
| `SESSION_SECRET` | ❌ | (generated + stored in DB) | Static secret to sign standalone admin sessions |
| `DATABASE_PROVIDER` | ❌ | `sqlite` | `sqlite` or `postgres` |
| `DATABASE_URL` | ❌ | `bot.sqlite` | Connection string |
| `DB_PASSWORD` | ❌* | — | PostgreSQL password |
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
own certs) and `proxy_pass http://192.168.1.10:8099;`.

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
│   └── giltza.ts         # Guest expiry, HA actions, rate limit
├── db/                   # Drizzle factory, guests, entities, access log, config
└── web/
    ├── components/       # AccessConsole, SetupWizard, guest views
    ├── pages/api/giltza/ # Admin + public guest APIs
    └── i18n/             # es.json / en.json
```

---

## 📄 License

Open source. Contributions welcome.
