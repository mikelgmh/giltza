# ADR 0001: Single-instance deployment

Status: Accepted (Giltza batch 3, T26)

This repository had no `docs/` tree before this ADR: the root Markdown files
(`DOCS.md`, `SECURITY_NOTES.md`, `CONTRIBUTING.md`) are user-facing manuals.
`docs/adr/` is the conventional location for architecture decision records, so
this decision lives there instead of adding another root-level document.

## Context

Giltza's product model is one Home Assistant add-on container (started and
supervised by the Supervisor) or one standalone Docker instance, both backed
by a local SQLite database by default. Several security-relevant mechanisms
are, by design, kept in the memory of a single process:

- **Rate limiters** (`src/shared/rate-limit.ts`): fixed-window counters in a
  `Map` — login (per IP + identity and a global per-identity cap), guest
  access, device bind, guest password, door open, and API-token auth/request
  limits. The module documents that counters reset on restart and are not
  shared across instances; they are a brute-force brake, not a distributed
  quota.
- **Open and first-bind mutexes**: the per guest+entity open lock in
  `src/web/pages/api/giltza/open.ts` (check → actuate → verify → consume) and
  the per-slug first-bind lock in `src/shared/guest-bind-lock.ts` serialize
  within one process only. Their comments already record the cross-process
  caveat.
- **WebAuthn / OIDC challenge stores** (`src/shared/webauthn.ts`,
  `src/shared/oidc.ts`): single-use, short-lived challenges (including OIDC
  state/nonce/PKCE material) live in process memory; a restart only
  invalidates ceremonies already in progress.
- **Trusted-proxy and Supervisor caches** (`src/shared/giltza.ts`,
  `src/shared/admin-auth.ts`): the DB-backed trusted-proxy set and observed
  proxy candidates are cached per process, and the resolved Supervisor IP
  set is resolved once and cached for the life of the process.

Running two replicas behind a load balancer would silently change all of the
above (see Consequences) while looking, from the outside, like a healthy
high-availability setup. That silent degradation is worse than an explicit
"unsupported" statement.

## Decision

1. **Exactly one web process instance may serve a Giltza installation.**
   Replicas, load balancing across Giltza processes, and active-active
   deployment are unsupported. Horizontal scale-out must not be configured
   in Docker Compose, Kubernetes, or any orchestrator for this app.
2. **The cron is embedded in the same container.** `run.sh` (PID 1) starts
   the web server and the guest-link expiry cron side by side in one
   container and supervises both. The supported topologies are therefore:
   the Home Assistant add-on (one container supervised by the Supervisor) or
   a single standalone Docker container.
3. **SQLite remains the default database**, held by that single instance.
   Pointing two processes at one SQLite file is not a supported way to
   share state either.

## Consequences

### If an operator replicates anyway (unsupported)

- **Rate limits multiply.** With N replicas, every brute-force budget is
  effectively multiplied by N (e.g. the 10-attempts/10-min login cap becomes
  10×N guesses), because each process counts only its own attempts. Nothing
  warns about this; the security panel in each replica also shows only its
  own counters.
- **Open mutex and usage limits break.** Two replicas can actuate the same
  guest+entity door concurrently, so a use limit of 1 can produce more than
  one Home Assistant service call before either side consumes the use. The
  atomic conditional consume in the database still caps the *counted* uses,
  but the overlapping actuations themselves are not prevented. The same
  applies to first-bind: a cross-process twin presenting a different
  device key/credential can also win the initial bind inside the window
  (same-key twins remain protected by database uniqueness).
- **Auth challenges fail across replicas.** A WebAuthn or OIDC ceremony
  started on replica A cannot be completed on replica B (challenge unknown),
  so load balancing breaks passkey sign-in/open and OIDC login
  non-deterministically.
- **Proxy/Supervisor trust caches diverge.** A trusted-proxy save refreshes
  only the process that served the save; other replicas keep their cached
  set. Supervisor IPs are likewise resolved and cached per process.
  Replicas can therefore reach different trust verdicts for the same
  request depending on which one the balancer picks.
- **Cron duplicates.** Each replica runs its own expiry cron and its own
  ticks, competing on the same data instead of providing redundancy.

### Positive consequences of the decision

- The existing in-memory mechanisms keep their documented semantics; no
  distributed-state machinery is needed for the add-on/single-Docker model.
- Operators get a clear support boundary (this ADR, `DOCS.md`, and the
  first-run wizard warning) instead of a silent footgun.
- Restart remains cheap: losing in-memory state only resets rate-limit
  windows and in-flight ceremonies, never a permanent lockout.

### Performance follow-ups (noted, not solved here)

These are recorded as follow-ups only; this ADR changes no performance code:

- N+1-style guest listing work in console/API list paths
  (`listGuestsWithMeta` and companions in `src/shared/guest-api.ts`).
- Full Home Assistant state fetches (`fetchHaStates` in
  `src/shared/ha-client.ts`) where a targeted state read would do.
- Broad access-log scans behind activity/status views.

## Alternatives considered

### Externalise state (Postgres + Redis) and support replicas

Move rate-limit counters, both mutexes, challenge stores, and trust caches
into shared stores (e.g. Redis for ephemeral state, Postgres for durable
data) so replicas share one view. Rejected for now because:

- The supported product is a single-home add-on / single Docker instance
  with SQLite by default; multi-replica operation has no identified user
  need, and two processes against one SQLite file would be unsafe anyway,
  so this alternative really means redesigning the default deployment.
- It adds mandatory infrastructure (Redis/Postgres ops, failure modes,
  latency in the door-open path) disproportionate to a home access tool.
- Each in-memory mechanism is currently simple and well documented;
  externalising four distinct mechanisms is a larger change that should be
  driven by a real deployment requirement, not speculation (see triggers).

### Sticky sessions / load-balancer affinity only

Rejected: affinity does not fix multiplied rate-limit budgets, the
cross-process open/bind races, or divergent trust caches — it only hides the
challenge-routing symptom while leaving the silent security degradation.

## Revisit triggers

Reopen this decision if any of these become true:

- A supported deployment target requires more than one serving process
  (hosted/managed Giltza, enterprise HA, or an orchestrator mandate).
- Postgres becomes the default database with versioned migrations (the
  T20 schema-drift work), removing the single-writer SQLite constraint.
- Field reports show the single instance is a real availability bottleneck
  for operators (not merely a theoretical scaling desire).
- A shared ephemeral store (e.g. Redis) is adopted for another feature, so
  externalising limiters/challenges/mutexes becomes incremental rather
  than a new subsystem.

Any revisit must replace *all* in-memory mechanisms above together —
externalising only some of them would leave the remaining ones silently
multiplied, which is the failure mode this ADR exists to prevent.
