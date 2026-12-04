# Home Unlock

Telegram bot + web UI for controlled home access through Home Assistant.

## How it works

1. You create a Telegram bot via [@BotFather](https://t.me/botfather) and paste
   the token in the add-on **Configuration** tab, together with your Telegram
   numeric user ID (`admin_id` — ask [@userinfobot](https://t.me/userinfobot)).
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

The SQLite database lives in `/data` and survives add-on updates and backups.

## Notes

- The bot works in polling mode; nothing needs to be exposed to the internet
  for Telegram to work.
- The web panel is only reachable through Home Assistant Ingress
  (authenticated with your HA login).
- To run outside Home Assistant, use the Docker Compose setup described in
  the README with the documented environment variables.
