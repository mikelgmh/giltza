# SECURITY NOTES — Giltza (verified findings only)

Audit date: 2026-12-05. Scope: guest-link access control for Home Assistant
(Astro SSR + Vue, Bun, Drizzle sqlite/pg, HA add-on with ingress + standalone
Docker). Method: source-code review + `bun test` (154 pass) + `bun run build:web` (ok).
No penetration test or dependency CVE scan was run (see “To verify”).

Remediation pass: 2026-12-05 — all H/M/L findings below were fixed in code
(`bun test`: 162 pass, `bun run build:web`: ok). Each item carries a
**Status** line describing what changed and any accepted residual risk.

> **Audit snapshot notice (added later):** this file is the dated
> 2026-12-05 audit snapshot and is superseded in part. The update below
> (fix batch 1, 2026-12-28) and the current code and README take
> precedence where they differ from the original findings. The findings
> are kept unchanged as the historical record — do not read them as a
> description of current behaviour without checking the later notes.

Severity scale: **High** = directly weakens the lock-opening authorization or the
admin gate under realistic conditions. **Medium** = weakens a defense layer or
enables an attack combined with another step. **Low** = hardening / minor impact.

No **Critical** findings were verified (no unauthenticated RCE, no SQL injection —
all DB access goes through Drizzle parameterized queries, no plaintext secrets
are sent to clients).

## Update — fix batch 1 (2026-12-28)

Batch 1 (branch `docs-batch1-sync`) supersedes these earlier statements;
the findings below are unchanged as the historical audit record:

- **First-account creation:** a virgin standalone install no longer accepts
  first-account creation from any reachable caller. Only a trusted local
  peer (loopback effective client or peer-verified HA ingress) or a valid
  `SETUP_TOKEN` (presented as the `X-Setup-Token` header or the
  `setupToken` body field) is accepted; other peers fail closed with
  HTTP 403 `setup_token_required`.
- **Session-secret acceptance:** rejection is no longer limited to the
  historic `change-me-in-production` placeholder. Values shorter than
  32 characters and known placeholder values (in the environment or the
  database) are treated as unset and fall back to the DB random secret;
  with no usable secret, session creation still refuses and verification
  still denies everything (fail closed, as before).
- **Custom-slug length policy:** newly set custom slugs now require
  16-50 characters mixing at least one letter and one digit, superseding
  the former 3-50 documentation. Already-issued custom and generated
  slugs keep working; H1 (128-bit generated slugs) is unchanged.

---

## HIGH

### H1 — Guest slug slug entropy is now 128 bits (CSPRNG)
- **Where:** `src/db/guests.ts:185-199` (`generateGuestSlug`: readable name
  prefix + 16 bytes from `crypto.randomBytes`, hex-encoded → 32 lowercase chars).
- **Status (2026-12-05): ✅ MITIGATED.** `Math.random` (4 chars, ~21 bits) was
  replaced with `randomBytes(16)` (128 bits) while keeping the legible
  name prefix and the collision-retry loop. Format stays URL-safe lowercase
  (`/^[a-z0-9-]+$/`); only newly created / regenerated slugs use it — existing
  links keep working.
- **Impact before:** Guest links (`/guest/<slug>`) are bearer credentials that open
  physical locks. ~21 bits of randomness was brute-forceable, especially combined
  with H2 (unlimited status oracle). `Math.random` was also not a CSPRNG.

### H2 — Public guest-status endpoint is rate-limited (slug-enumeration oracle closed)
- **Where:** `src/web/pages/api/giltza/guests/[slug]/access.ts`
  (`accessLimiter = createRateLimiter(30, 60_000)` per IP, same pattern as
  `open.ts`/`devices.ts`; 404 vs 200 distinction kept for the guest UX).
- **Status (2026-12-05): ✅ MITIGATED.** 30 req/min/IP; `Retry-After` honoured
  by the guest page. Residual: 404 vs 200 still distinguishes valid slugs at
  ≤30 probes/min/IP — accepted (the guest page needs “not found”, and 128-bit
  H1 slugs make even a slow oracle useless).
- **Impact before:** An attacker could probe slugs at full speed and distinguish
  valid/invalid links, making H1 practically exploitable and leaking which slugs exist.

### H3 — Ingress auth fails closed when the Supervisor hostname does not resolve
- **Where:** `src/shared/admin-auth.ts` (`isFromHa`: `trusted.size === 0` now
  logs a warning and returns `false`; an absent `clientAddress` also denies).
- **Status (2026-12-05): ✅ MITIGATED.** Fail-closed in add-on mode: when the
  Supervisor IPs cannot be resolved (and the peer is not loopback), the ingress
  header is NOT trusted. The header-trust fallback only ever applies to
  non-add-on/dev, which returns earlier. Happy-path peer-IP check unchanged.
- **Impact before:** In add-on mode, if `supervisor`/`hassio` DNS resolution failed, ANY
  request carrying an `X-Ingress-Path` header was treated as admin — full admin
  API access (guests, devices, activity, config) to anyone who could reach the
  published port.

---

## MEDIUM

### M1 — Admin session tokens use HMAC-SHA-256
- **Where:** `src/shared/auth.ts` (`sign`: `createHmac("sha256", secret)`).
- **Status (2026-12-05): ✅ MITIGATED.** Ad-hoc `SHA-256(data + secret)` replaced
  with standard HMAC. Sessions issued before the upgrade invalidate (TTL is 12h).
- **Impact before:** Ad-hoc MAC construction instead of a standard HMAC. With
  `secret`-as-suffix there was no classic length-extension forgery, so this was
  defense-in-depth rather than an active break — but non-standard and unanalysed.

### M2 — Admin session cookie gets `Secure` over HTTPS
- **Where:** `src/web/pages/api/giltza/auth/login.ts` + `logout.ts` (`Secure`
  appended when the request URL is `https:` or `X-Forwarded-Proto: https`).
- **Status (2026-12-05): ✅ MITIGATED.** `HttpOnly; SameSite=Lax; Secure`
  (conditional). Plain-`http://` LAN logins keep working (no `Secure`);
  logout mirrors the flag so `Secure` cookies can actually be cleared.
  No `__Host-` prefix (would break plain-http LAN use).
- **Impact before:** If the console was ever served over plain HTTP (LAN default,
  misconfigured reverse proxy), the admin session cookie travelled in cleartext
  and could be stolen by network observers.

### M3 — Guest `deviceKey` travels in a header, not the URL
- **Where:** `src/web/components/GuestView.vue` (sends `X-Device-Key`);
  `access.ts` reads the header first, `?deviceKey=` kept as a backwards-
  compatible fallback for older cached clients.
- **Status (2026-12-05): ✅ MITIGATED (client-side).** The shipped client no
  longer puts the device secret in the query string (server access logs,
  reverse-proxy logs, browser history). The query fallback remains accepted —
  residual exposure only for stale cached clients; remove it in a later
  release once caches have turned over.
- **Impact before:** The device secret landed in server access logs, reverse-proxy logs,
  and browser history. Anyone holding slug + deviceKey passes the device check
  in `open.ts:82-84`.

### M4 — Same-origin check on session-authed state changes (Astro `checkOrigin` stays off)
- **Where:** `astro.config.ts` (`security.checkOrigin: false` — required: the
  ingress proxy rewrites `Host` while the browser sends the public HA `Origin`);
  enforcement moved to `src/web/middleware.ts` + `isSameOriginRequest`
  (`src/shared/admin-auth.ts`).
- **Status (2026-12-05): ✅ MITIGATED (defense-in-depth).** State-changing
  `/api/giltza/*` requests carrying a `session` cookie (and not
  ingress-authenticated) must present a matching `Origin`/`Referer` host
  (`Host` / request URL / `EXTERNAL_URL`); header-less non-browser clients
  (curl) still work. `X-Forwarded-Host` is deliberately untrusted (settable by
  browser `fetch`). Ingress-authed (peer-verified) and public guest endpoints
  (no session cookie) are unaffected. README documents that proxies must
  preserve `Host` and that admins should not browse untrusted pages while
  logged in. Residual: legacy browsers without `SameSite=Lax` enforcement —
  accepted, documented.
- **Impact before:** Cross-site request forgery against a logged-in standalone admin was
  only mitigated by `SameSite=Lax` (blocks cross-site POST cookies in modern
  browsers, but top-level-GET CSRF and legacy browsers remain a residual risk).

### M5 — Rate-limit keys no longer trust spoofable headers by default
- **Where:** `src/shared/giltza.ts` (`getClientIp(request, clientAddress)`):
  the socket peer (Astro `clientAddress`) wins; `X-Forwarded-For` is honoured
  only from loopback peers (same-host proxy, the documented setup) or IPs
  listed in `TRUSTED_PROXIES`. Callers (`open.ts`, `devices.ts`, `access.ts`)
  pass `clientAddress` through.
- **Status (2026-12-05): ⚠️ PARTIALLY MITIGATED → residual Low.** Header
  spoofing is fixed (direct attackers can no longer rotate buckets). What
  remains: limiters are still in-process `Map`s (cleared on restart, not shared
  across instances) — accepted for a single-instance home appliance and now
  documented (README + `.env.example`); use a DB-backed counter if multi-
  instance ever lands. Operators with an off-host proxy MUST set
  `TRUSTED_PROXIES` and sanitize `X-Forwarded-For` at the proxy.
- **Impact before:** (a) Attackers behind the same reverse proxy could rotate the
  `X-Forwarded-For` header to get a fresh rate-limit bucket (brute-force on
  `open` / device-bind / guest password). (b) Limits reset on every restart and
  are not shared across instances, so a restart wiped brute-force protection.

### M6 — `ALLOW_DEV_ADMIN=1` is now hard-disabled in production
- **Where:** `src/shared/admin-auth.ts` (`devBypass()` returns `false` + logs
  FATAL once when `NODE_ENV=production`); `src/cron.ts` and `run.sh` refuse to
  boot in that combination; `.env.example` + README document dev-only use.
- **Status (2026-12-05): ✅ MITIGATED.** The one-variable footgun is gone: with
  `NODE_ENV=production` the bypass cannot arm, and starting with it armed is a
  loud fatal instead of a silent open door. (`NODE_ENV` is `test` under
  `bun test`, so the suite is unaffected.)
- **Impact before:** With this env var set (and no `SUPERVISOR_TOKEN`), every request was
  admin — full console access with no login. Dev-only by design, but a
  one-variable footgun in production.

### M7 — Geofencing spoof-hardening (still not a boundary)
- **Where:** `GuestView.vue` (fresh fix at open time + sends `accuracy`),
  `open.ts` + `isAccuracySufficient` (`src/shared/geo.ts`).
- **Status (2026-12-05): ⚠️ HARDENED, residual accepted (Medium → Low).**
  The server now rejects absurdly imprecise fixes (`accuracy > max(1000m,
  5×radius)` → `outside_area`) instead of actuating on garbage, and the client
  requests a fresh fix at open time rather than reusing page-load coordinates.
  Deliberately lenient (ordinary indoor GPS still opens). What remains: a
  rooted/emulator phone can still report any coordinates — by design the server
  verifies what it is told. Impossible-travel detection was NOT added (would
  need stored last-open locations; false-positive risk for a home lock).
  Documented as non-boundary in the README.
- **Impact before/after:** By design the server correctly verifies what it is told — but a
  rooted/emulator/mock-location phone can report any coordinates, so geofencing
  does NOT stop a remote attacker holding slug + deviceKey. Residual risk, not a bug.

### M8 — Stored HA credential: file permissions tightened, minimization documented
- **Where:** `src/db/connection.ts` (sqlite file `chmod 0600` on open,
  best-effort); README Security (dedicated user/token, rotation, encrypted
  backups — already documented, extended with the `0600` note).
- **Status (2026-12-05): ⚠️ HARDENED, residual accepted.** The token itself is
  still a plaintext, all-powerful, long-lived credential by necessity (HA REST
  has no scoped app-tokens) — that is an operator-hygiene item, not a code bug.
  What changed: the DB file is now owner-only by default and the docs are
  explicit. Not done: OS-level backup encryption, token rotation automation.
- **Impact:** The token can do everything the HA user can (not just open the
  granted entities). Anyone reading the DB file, a backup, or `/data/options`
  material gets full Home Assistant control. Server-side use is correctly scoped
  per granted entity — the risk is token storage/breadth, not call scope.

### M9 — HTTPS enforced by headers + boot warning (operator still owns TLS)
- **Where:** `src/web/middleware.ts` (emits `Strict-Transport-Security` when
  `EXTERNAL_URL` starts with `https://`); `run.sh` warns loudly at boot when it
  does not; README documents HTTPS as mandatory + proxy `Host`/`X-Forwarded-Proto`.
- **Status (2026-12-05): ⚠️ HARDENED, residual accepted.** The app still serves
  plain HTTP itself (TLS terminates at the operator's proxy — unchanged
  architecture); what changed is that misconfiguration is now loud (boot
  warning) and compliant browsers are pinned to https (HSTS). No redirect
  (the server cannot know which host to redirect to when reached directly).
- **Impact before:** Slugs, deviceKeys, guest passwords, the admin session cookie, and
  precise guest GPS coordinates all travel in cleartext if the operator exposes
  plain HTTP.

### M10 — Per-entity usage counters are now conditionally atomic
- **Where:** `src/db/guests.ts` (`consumeGuestEntityUse`: single-statement
  `UPDATE guest_entities SET uses = uses+1 WHERE ... AND (max_uses IS NULL OR uses < max_uses)`
  with `.returning()`; “0 rows” → `exhausted`); `open.ts` consumes after a
  successful HA call and warns server-side on a lost race. `incrementGuestEntityUses`
  is kept as a thin wrapper (tests/back-compat).
- **Status (2026-12-05): ✅ MITIGATED.** Overshoot is bounded to at most one
  extra actuation in the exact race window (both pass the pre-check, both
  actuate, one wins the increment) instead of unbounded `uses` drift.
  Correction (later than the 2026-12-05 audit): the per-window (daily/weekly)
  use resets anticipated here shipped in 2.15.0 (see CHANGELOG.md,
  “per-entity usage windows with daily and weekly reset”), implemented at
  the same `consumeGuestEntityUse` choke point. The original statement
  that they were deliberately not implemented yet described the audit
  moment only and no longer applies.
- **Impact before:** Two concurrent opens could both pass the `isGrantExhausted` check and
  both actuate, exceeding `maxUses` by N-1. Impact was limited to extra physical
  actuations (no privilege escalation).

---

## LOW

### L1 — Container runs as non-root, base image is pinned
- **Where:** `Dockerfile` (`FROM oven/bun:1.4`, `useradd -m -u 10001 app`,
  `gosu`-based drop after the entrypoint fixes volume ownership); `.dockerignore`
  already excludes `.env`/`*.sqlite`.
- **Status (2026-12-05): ✅ MITIGATED.** Reproducible base + least privilege at
  runtime. `COPY . .` kept minimal-risk via `.dockerignore`. Residual/ops note:
  pre-existing root-owned named volumes need a one-time `chown 10001` (fresh
  volumes inherit the image's app-owned `/app/data` automatically).
- **Impact before:** A container-escape or file-write bug had maximum effect; `latest`
  made builds non-reproducible and could pull unexpected toolchains.

### L2 — Compose PostgreSQL default password `changeme`
- **Where:** `docker-compose.yml` (`${DB_PASSWORD:-}` in both pg-profile
  services), `.env.example` (generation instructions, no live default),
  `src/db/connection.ts` (`assertPgPassword`: empty or `changeme` throws at boot).
- **Status (2026-12-05): ✅ MITIGATED.** The `changeme` default is gone from the
  repo. Empty fails closed on three layers: the postgres image refuses to init
  without a superuser password, and the app throws a clear error. Deliberately
  NOT `${DB_PASSWORD:?...}`: compose interpolates the whole file eagerly
  (verified with Compose v5.0.1), so `:?` would break even the default sqlite
  profile for users without the var set.
- **Impact before:** Low in practice (the `db` service published no ports, so the password
  was only reachable from the compose network) — but any port-forward turned it
  into a trivial credential. (Generation instructions now live in `.env.example`.)

### L3 — Public guest endpoint: live states masked for unbound browsers
- **Where:** `src/web/pages/api/giltza/guests/[slug]/access.ts`
  (`stateMap` only populated when `deviceRegistered`, else `unknown`).
- **Status (2026-12-05): ✅ TIGHTENED (as-designed residual).** The guest page
  only renders entity states after linking, so unbound callers now get
  `unknown` instead of live lock state. Names, counters, expiry, schedule and
  radius are still returned (the guest page needs them pre-link); exact geo
  coordinates are still never disclosed. Slug validity is still confirmable
  (404 vs 200) at H2-limited rates — accepted.
- **Impact before:** By design (the guest page needs it), but it aided reconnaissance
  (which doors exist, when access expires) and confirmed slug validity (see H2).

### L4 — `GET /api/giltza/activity?limit=` clamps non-numeric input
- **Where:** `src/web/pages/api/giltza/activity.ts`
  (`Number.isFinite` check → clamp to 1–100, default 100).
- **Status (2026-12-05): ✅ MITIGATED.** `NaN`/garbage can no longer reach
  `getRecentLogs`. Sweep for the same pattern elsewhere: `activity.ts` was the
  only place a query param flowed into a DB limit (`discover.ts` takes none).
- **Impact before:** Admin-only, so impact was negligible (possible 500 or
  driver-dependent behavior).

---

## TO VERIFY (not confirmed — needs a runtime/dependency check)

1. **Dependency CVEs:** no audit was run. Run `bun audit` (or `npm audit`) and
   review pinned versions (`astro 7.4.14`, `vue 3.5.47`, `pg 8.23.1`,
   `maplibre-gl 6.21.0`, `lucide-*`, `geolib 4.0.2`). `esbuild` is overridden to
   `0.28.2` in `package.json:51-53` — confirm it stays above the fixed range for
   the esbuild dev-server CORS advisory family.
2. **Supervisor IP check in production:** confirm on a real HassOS install that
   `lookup("supervisor")` resolves to the actual ingress peer IP (H3 assumes the
   happy path works; the fail-closed branch only triggers on DNS failure).
   After the H3 fix, a DNS failure there now DENIES admin instead of granting —
   verify the happy path so legit add-on use is unaffected.
3. **Reverse-proxy header handling:** the README now documents `Host` preservation,
   `X-Forwarded-Proto`, and `X-Forwarded-For` sanitizing with an Nginx example
   (Caddy does it by default). Still confirm on a real deployment that the proxy
   strips client-supplied `X-Forwarded-For` (relevant to residual M5) and that the
   admin console works through it (CSRF check needs the real `Host`).
4. **Backup/file permissions of `/data/bot.sqlite`** (M8): verify host-side
   permissions on a real add-on install (in-container file is now `0600`;
   host-side mapping is Supervisor-managed).
5. **Docker image:** `docker build` the updated `Dockerfile` (pinned
   `oven/bun:1.4`, `gosu` drop to uid 10001) and verify the web + cron processes
   run as `app` with a writable `/app/data` (fresh and pre-existing volumes),
   and that `/data` ownership fixing works on an add-on-like bind mount.
