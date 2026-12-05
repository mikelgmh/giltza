# SECURITY NOTES — Giltza (verified findings only)

Audit date: 2026-12-05. Scope: guest-link access control for Home Assistant
(Astro SSR + Vue, Bun, Drizzle sqlite/pg, HA add-on with ingress + standalone
Docker). Method: source-code review + `bun test` (154 pass) + `bun run build:web` (ok).
No penetration test or dependency CVE scan was run (see “To verify”).

Severity scale: **High** = directly weakens the lock-opening authorization or the
admin gate under realistic conditions. **Medium** = weakens a defense layer or
enables an attack combined with another step. **Low** = hardening / minor impact.

No **Critical** findings were verified (no unauthenticated RCE, no SQL injection —
all DB access goes through Drizzle parameterized queries, no plaintext secrets
are sent to clients).

---

## HIGH

### H1 — Guest slug entropy is only ~21 bits (`Math.random`, 4 chars)
- **Where:** `src/db/guests.ts:185-199` (suffix loop at line 196:
  `alphabet[Math.floor(Math.random() * alphabet.length)]`, 4 chars from 36 symbols
  → 36⁴ ≈ 1.68M combinations; prefix is the guessable guest name).
- **Impact:** Guest links (`/guest/<slug>`) are bearer credentials that open
  physical locks. ~21 bits of randomness is brute-forceable, especially combined
  with H2 (unlimited status oracle). `Math.random` is also not a CSPRNG.
- **Fix:** Generate slugs with `crypto.randomBytes` (e.g. 16 bytes, base64url,
  no name-derived prefix — or keep the name prefix for UX but add ≥128 bits of
  entropy: `slug = name + "-" + randomBytes(16).toString("base64url")`). Keep the
  existing collision-retry loop.

### H2 — Public guest-status endpoint has no rate limit (slug-enumeration oracle)
- **Where:** `src/web/pages/api/giltza/guests/[slug]/access.ts:20-30`
  (GET returns 404 `guest_not_found` vs 200 — no limiter; compare
  `src/web/pages/api/giltza/open.ts:28-34` and `devices.ts:94-100`, which do rate-limit).
- **Impact:** An attacker can probe slugs at full speed and distinguish
  valid/invalid links, making H1 practically exploitable and leaking which slugs exist.
- **Fix:** Apply the same `createRateLimiter` pattern per IP (e.g. 30 req/min) to
  this GET, and consider constant-time/generic responses. At minimum rate-limit;
  ideally also require the `deviceKey` for anything beyond “not found”.

### H3 — Ingress auth fails open when the Supervisor hostname does not resolve
- **Where:** `src/shared/admin-auth.ts:65-76` (fallback at lines 71-74:
  `if (trusted.size === 0) { console.warn(...); return true; }`).
- **Impact:** In add-on mode, if `supervisor`/`hassio` DNS resolution fails, ANY
  request carrying an `X-Ingress-Path` header is treated as admin — full admin
  API access (guests, devices, activity, config) to anyone who can reach the
  published port (which the project itself recommends exposing for guest links,
  see `config.yaml:15-19`).
- **Fix:** Fail closed: when `IS_ADDON` and the Supervisor IPs cannot be resolved,
  deny (`return false`) instead of trusting the header. Keep the trust-header
  fallback only for non-add-on/dev (`!IS_ADDON`).

---

## MEDIUM

### M1 — Admin session tokens use plain SHA-256 instead of HMAC
- **Where:** `src/shared/auth.ts:25-27`
  (`createHash("sha256").update(data + secret).digest("hex")`).
- **Impact:** Ad-hoc MAC construction instead of a standard HMAC. With
  `secret`-as-suffix there is no classic length-extension forgery, so this is
  defense-in-depth rather than an active break — but it is non-standard and has
  not had the analysis HMAC has.
- **Fix:** `createHmac("sha256", secret).update(data).digest("hex")`. Old sessions
  invalidate on upgrade (acceptable; TTL is 12h) — or accept both during rotation.

### M2 — Admin session cookie has no `Secure` flag
- **Where:** `src/web/pages/api/giltza/auth/login.ts:9-12`
  (`HttpOnly; SameSite=Lax` but no `Secure`; same in
  `src/web/pages/api/giltza/auth/logout.ts:11`).
- **Impact:** If the console is ever served over plain HTTP (LAN default,
  misconfigured reverse proxy), the admin session cookie travels in cleartext and
  can be stolen by network observers. Standalone admin = full HA control.
- **Fix:** Append `Secure` when the request arrived over HTTPS
  (`request.url` protocol or `X-Forwarded-Proto: https`). Document that the
  cookie is intentionally non-`Secure` only for `http://` LAN use. Consider the
  `__Host-` prefix (requires `Secure` + `Path=/` + no `Domain`).

### M3 — Guest `deviceKey` is sent as a URL query parameter
- **Where:** `src/web/components/GuestView.vue:79-81`
  (`GET .../access?deviceKey=...`); consumed in `access.ts:32-33`.
- **Impact:** The device secret lands in server access logs, reverse-proxy logs,
  and browser history. Anyone holding slug + deviceKey passes the device check
  in `open.ts:82-84`.
- **Fix:** Send `deviceKey` in the POST body (or an `Authorization` header) instead
  of the query string. Server access logging should also avoid logging query strings.

### M4 — Astro origin check disabled, no CSRF token on cookie-authed admin routes
- **Where:** `astro.config.ts:18-20` (`security: { checkOrigin: false }`);
  admin state-changing routes (`POST/PUT/PATCH/DELETE` under
  `src/web/pages/api/giltza/`) rely on the `session` cookie.
- **Impact:** Cross-site request forgery against a logged-in standalone admin is
  only mitigated by `SameSite=Lax` (blocks cross-site POST cookies in modern
  browsers, but top-level-GET CSRF and legacy browsers remain a residual risk).
- **Fix:** Re-enable `checkOrigin` with an allowlist for the ingress prefix, or
  add per-session CSRF tokens (double-submit cookie) on state-changing admin
  endpoints. At minimum document that admin browsers must not visit untrusted
  pages while logged in.

### M5 — Rate-limit keys trust spoofable `X-Forwarded-For`; limiters are in-memory only
- **Where:** `src/shared/giltza.ts:244-253`
  (`openRateLimiter = createRateLimiter(5, 60_000)` keyed by `getClientIp`, which
  trusts `x-forwarded-for`/`x-real-ip`); `src/shared/rate-limit.ts:10-36`
  (plain in-process `Map` cleared on restart, per instance).
- **Impact:** (a) Attackers behind the same reverse proxy can rotate the
  `X-Forwarded-For` header to get a fresh rate-limit bucket (brute-force on
  `open` / device-bind / guest password). (b) Limits reset on every restart and
  are not shared across instances, so a restart wipes brute-force protection.
- **Fix:** Only trust forwarding headers from configured trusted proxies
  (prefer the socket `clientAddress` otherwise); use a persistent/shared store
  (DB-backed counters) for the password/open limiters, or at minimum document
  that a trusted reverse proxy must sanitize `X-Forwarded-For`.

### M6 — `ALLOW_DEV_ADMIN=1` is a total admin bypass if left enabled
- **Where:** `src/shared/admin-auth.ts:12-14` (`devBypass()`), referenced in
  `.env.example:28-32`.
- **Impact:** With this env var set (and no `SUPERVISOR_TOKEN`), every request is
  admin — full console access with no login. It is dev-only by design, but it is
  a one-variable footgun in production.
- **Fix:** Refuse to start (or log a loud fatal warning) when
  `ALLOW_DEV_ADMIN=1` and `NODE_ENV=production`; document it as dev-only in the
  README Security section (done). Consider requiring a second confirmation var.

### M7 — Geofencing relies on self-reported GPS coordinates (spoofable)
- **Where:** `src/web/pages/api/giltza/open.ts:87-102` (server-side haversine via
  `@/shared/geo.ts`, but `lat`/`lng` come from the guest’s browser);
  `src/web/components/GuestView.vue:307-326` (browser geolocation).
- **Impact:** By design the server correctly verifies what it is told — but a
  rooted/emulator/mock-location phone can report any coordinates, so geofencing
  does NOT stop a remote attacker holding slug + deviceKey. Residual risk, not a bug.
- **Fix (hardening):** Document as non-boundary (done in README); optionally add
  anomaly detection (impossible-travel between opens, low-accuracy rejection via
  `coords.accuracy`, re-request fresh fix at open time instead of reusing
  page-load coordinates).

### M8 — The stored HA credential is a plaintext, all-powerful long-lived token
- **Where:** Stored via `PUT /api/giltza/setup.ts:98-100` and `config.ts:49-51`
  (DB `ha_token`, env `HA_TOKEN`); used in `src/shared/giltza.ts:204-231`
  (`callHaAction`) and `src/homeassistant.ts`.
- **Impact:** The token can do everything the HA user can (not just open the
  granted entities). Anyone reading the DB file, a backup, or `/data/options`
  material gets full Home Assistant control. Server-side use is correctly scoped
  per granted entity — the risk is token storage/breadth, not call scope.
- **Fix:** Use a dedicated HA user + token only for Giltza; rotate periodically;
  restrict DB-file permissions (`chmod 600`, owned by the app user); never include
  DB dumps in backups without encryption; document token-minimization (done in README).

### M9 — HTTP is served as-is; TLS/HSTS depend entirely on the operator
- **Where:** `astro.config.ts:21-24`, `run.sh:15` (plain HTTP on `PORT`);
  no `Strict-Transport-Security` or redirect anywhere (verified: no HSTS/CSP
  headers in `src/`).
- **Impact:** Slugs, deviceKeys, guest passwords, the admin session cookie, and
  precise guest GPS coordinates all travel in cleartext if the operator exposes
  plain HTTP. The README already warns, but nothing enforces or nudges it.
- **Fix:** When `EXTERNAL_URL` starts with `https://`, emit
  `Strict-Transport-Security` and warn loudly at boot when served without TLS;
  document HTTPS as mandatory for any public exposure (done in README).

### M10 — Per-entity usage counters are not atomic (race allows over-use)
- **Where:** `src/web/pages/api/giltza/open.ts:117-134` (re-check then
  `callHaAction`, then `incrementGuestEntityUses` in
  `src/db/guests.ts:530-547` — read-then-write, no transaction/condition).
- **Impact:** Two concurrent opens can both pass the `isGrantExhausted` check and
  both actuate, exceeding `maxUses` by N-1. Impact is limited to extra physical
  actuations (no privilege escalation).
- **Fix:** Make the increment conditional and atomic
  (`UPDATE guest_entities SET uses = uses+1 WHERE ... AND (max_uses IS NULL OR uses < max_uses)`)
  and treat “0 rows updated” as exhausted; or serialize opens per (slug, entity).

---

## LOW

### L1 — Container runs as root, base image tag is floating
- **Where:** `Dockerfile:1` (`FROM oven/bun:latest`), no `USER` directive;
  `COPY . .` at line 17 (`.dockerignore` correctly excludes `.env`/`*.sqlite`).
- **Impact:** A container-escape or file-write bug has maximum effect; `latest`
  makes builds non-reproducible and can pull unexpected toolchains.
- **Fix:** Pin `oven/bun:<major>.<minor>` (or digest) and add
  `RUN adduser ... && USER <app>` with `/app/data` ownership; keep `COPY . .`
  minimal or switch to explicit `COPY` of `src dist package.json`.

### L2 — Compose PostgreSQL default password `changeme`
- **Where:** `docker-compose.yml:16,29` (`DB_PASSWORD:-changeme`).
- **Impact:** Low in practice (the `db` service publishes no ports, so the password
  is only reachable from the compose network) — but any port-forward turns it
  into a trivial credential.
- **Fix:** Remove the default: fail fast when `DB_PASSWORD` is unset
  (`${DB_PASSWORD:?set a password}`), and generate a strong one in setup docs.

### L3 — Public guest endpoint discloses live HA state + access metadata
- **Where:** `src/web/pages/api/giltza/guests/[slug]/access.ts:49-79`
  (returns live lock states, entity names, `maxUses`/`uses`, expiry, schedule,
  `geoRadiusM` to anyone holding the slug).
- **Impact:** By design (the guest page needs it), but it aids reconnaissance
  (which doors exist, when access expires) and confirms slug validity (see H2).
  Exact geo coordinates are correctly NOT disclosed — only the radius.
- **Fix:** Accepted as designed; if tightening later, return states only after
  device registration and minimize metadata for unbound browsers.

### L4 — `GET /api/giltza/activity?limit=` accepts `NaN`
- **Where:** `src/web/pages/api/giltza/activity.ts:12`
  (`Math.min(Number(...), 100)` → `NaN` for non-numeric input, passed to
  `getRecentLogs(NaN)`); admin-only, so impact is negligible (possible 500 or
  driver-dependent behavior).
- **Fix:** `const limit = Number.isFinite(n) ? Math.min(Math.max(1, n), 100) : 100;`
  Same pattern check wherever query params become DB limits.

---

## TO VERIFY (not confirmed — needs a runtime/dependency check)

1. **Dependency CVEs:** no audit was run. Run `bun audit` (or `npm audit`) and
   review pinned versions (`astro 7.4.14`, `vue 3.5.47`, `pg 8.23.1`,
   `maplibre-gl 6.21.0`, `lucide-*`, `geolib 4.0.2`). `esbuild` is overridden to
   `0.28.2` in `package.json:51-53` — confirm it stays above the fixed range for
   the esbuild dev-server CORS advisory family.
2. **Supervisor IP check in production:** confirm on a real HassOS install that
   `lookup("supervisor")` resolves to the actual ingress peer IP (H3 assumes the
   happy path works; the fail-open branch only triggers on DNS failure).
3. **Reverse-proxy header handling:** confirm the recommended Caddy/Nginx examples
   strip/overwrite `X-Forwarded-For` (relevant to M5) and forward proto for
   future `Secure`-cookie logic (M2).
4. **Backup/file permissions of `/data/bot.sqlite`** (M8): verify host-side
   permissions on a real add-on install.
