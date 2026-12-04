# Giltza

Telegram bot + web UI for controlled home access through Home Assistant.

## How it works

1. You create a Telegram bot via [@BotFather](https://t.me/botfather) and paste
   the token in the add-on **Configuration** tab, together with your Telegram
   numeric user ID (`admin_id` — ask [@userinfobot](https://t.me/userinfobot)).
   Alternatively, open the web UI on a fresh install and complete the
   first-run wizard (see below) — no Configuration tab needed. The bot itself
   is optional: you can run web-only and skip Telegram entirely.
2. The add-on talks to Home Assistant through the internal Supervisor API —
   no Long-Lived Access Token needed when running as an add-on.
3. As admin you manage **users** (Telegram), **entities** (locks, buttons,
   switches, covers…) and **PINs** from the Telegram `/menu` or from the
   built-in web panel (open the add-on and click **Open Web UI**, served via
   Ingress — no extra port or password required).
4. Guests open doors with the Telegram bot or with their PIN on the web page.
   Every access is written to the **access log**.

## Configuration

| Option    | Description                                              |
|-----------|----------------------------------------------------------|
| `admin_id`  | Your Telegram numeric user ID (admin)                  |
| `bot_token` | Telegram bot token from @BotFather                     |
| `port`      | Internal web server port (default `8099`, rarely changed) |
| `external_url` | Public base URL for guest links, e.g. `https://puertas.example.com`. Empty = links use the current page URL (only works inside HA) |

The SQLite database lives in `/data` and survives add-on updates and backups.

## First-run setup wizard (no Configuration tab needed)

On a fresh install, opening the web UI shows a blocking setup wizard when
the configuration is incomplete. It guides you through:

1. **Telegram (optional)** — paste the bot token, test it (shows `@username`),
   or press **Web only** to skip. Skipping stores `telegram_enabled=0`;
   without a bot there are no Telegram notifications or commands, but the web
   console works exactly the same. You can add a token later.
2. **Administrator** — your numeric Telegram user ID (`@userinfobot`).
3. **Home Assistant** (standalone only; the add-on is Supervisor-managed) —
   URL plus token, tested live against `<haUrl>/api/config`.
4. **Public URL (optional)** — base URL for shareable guest links.

Setup is complete once a valid admin ID exists (plus HA URL/token outside
the add-on). The bot token never blocks completion.

Precedence: an explicit value in the environment or in the add-on
**Configuration** tab always wins; the SQLite `config` table (`bot_token`,
`telegram_enabled`, `admin_id`, `ha_url`, `ha_token`, `external_url`) only
fills in the gaps. If the Configuration tab has values, those override what
the wizard saved.

Every field is validated before anything is stored (all-or-nothing), and
saving reports `restartNeeded: true`: restart the add-on (the wizard offers
a restart button) or your server so the bot picks the new token/admin up.
Outside the add-on the restart endpoint answers `manual_restart` — restart
by hand. Tokens are never returned by the API (`botTokenSet`/`haTokenSet`
booleans only) and never logged.

## Public guest links (optional)

Guest links (`/guest/<slug>`) work anywhere the web UI is reachable. Inside
Home Assistant they use the ingress URL, which guests cannot open. To share
links publicly:

1. Make the add-on port reachable: **Configuration → Network** shows
   `8099/tcp`; keep it mapped (or set your own host port).
2. Point a reverse proxy or Cloudflare Tunnel at `http://<ha-host>:8099`
   (e.g. `https://puertas.example.com` → `http://192.168.1.10:8099`).
3. Set `external_url` in the add-on Configuration to that public URL
   (no trailing slash). The console will then copy absolute public links.

Security notes:

- Guest endpoints are public by design: opening a door needs the
  unguessable link `slug` **plus** the device key bound on first visit.
  Only the first browser to open a link can bind it; the admin sees the
  binding status when editing the guest and can unlink it to allow a
  fresh first bind. Failed attempts are rate-limited and logged.
- The admin console (`/`) is only served through Home Assistant Ingress.
  Direct hits get a neutral public landing instead: with exactly one
  stored guest key the browser jumps straight to that guest page, with
  several it lists them to choose from.
- Admin endpoints additionally require the request to arrive from the
  Supervisor ingress proxy (header alone is not enough), so exposing the
  port does not grant admin access.
- Prefer HTTPS (Cloudflare Tunnel gives it to you for free).

## Notes

- The bot works in polling mode; nothing needs to be exposed to the internet
  for Telegram to work.
- The web panel is only reachable through Home Assistant Ingress
  (authenticated with your HA login).
- To run outside Home Assistant, use the Docker Compose setup described in
  the README with the documented environment variables.
