# Contributing to Giltza

Thanks for stopping by. Giltza is a web console to manage home access via
Home Assistant, with guest links, multilingual support, and Docker
deployment (Astro + Vue panel, Bun runtime, Drizzle ORM).

## Quick start (from source)

```bash
git clone https://github.com/mikelgmh/giltza.git
cd giltza
cp .env.example .env
# Edit .env with your HA_URL and HA_TOKEN
bun install
bun run build:web
bun run start        # web console (http://localhost:8099) + expiry cron
```

Or run each part separately:

```bash
bun run dev:web      # web console with hot reload
bun run dev:cron     # expiry cron with watch mode
```

## Tests and build

```bash
bun test             # unit tests (bun:test) — what CI runs
bun run build:web    # Astro production build — must stay green for a release
```

## Branches

- `main` is the release branch. Every push to `main` runs the tests and,
  if they pass, `semantic-release` (see below).
- Do your work on short-lived feature/fix branches and open a PR against
  `main`. Keep PRs small and in English.

## Commits and releases

- **Language: English only** for commits, issues, PRs, and docs.
- **Conventional Commits** (`feat:`, `fix:`, `docs:`, `test:`, `chore:`,
  `refactor:`, `ci:`, `perf:` …) with an optional scope
  (`web`, `api`, `db`, `i18n`, `cron`, `docker`, `deps`, `ci`).
- `semantic-release` on push to `main` derives the version bump from these
  types: `feat` → minor, `fix`/`perf` → patch, `BREAKING CHANGE` in the
  body → major. `docs`, `test`, `chore`, `refactor`, `ci` do not trigger a
  release by themselves.
- Good: `feat(web): add device unbind button to access console`
- Good: `fix(api): reject forged ingress headers from outside the supervisor`
- Bad: anything not in English, or without a type prefix.
- Optional local template: `git config commit.template .gitmessage`
- **Never bump the version by hand** (`package.json`, `src/env.ts`
  `APP_VERSION`, `config.yaml`) and never commit with a `release:` prefix —
  the release bot owns those commits (`chore(release): X.Y.Z [skip ci]`,
  plus tag `vX.Y.Z`, `CHANGELOG.md` entry, and GitHub release).

### How the automated versioning works

1. You push `feat:`/`fix:` commits to `main` (directly or via PR merge).
2. CI runs `bun test` + `bun run build:web`.
3. If green, `bunx semantic-release` computes the next version, then:
   - `@semantic-release/npm` (with `npmPublish: false`) bumps
     `package.json`,
   - `@semantic-release/exec` runs `bun scripts/set-version.mjs <version>`,
     which bumps `APP_VERSION` in `src/env.ts` and `version:` in
     `config.yaml` (the Home Assistant add-on manifest),
   - `@semantic-release/changelog` updates `CHANGELOG.md`,
   - `@semantic-release/git` commits those four files back, and
     `@semantic-release/github` creates the tag + GitHub release.

## What to configure on GitHub (one-time, repository owner)

Automatic releases need nothing beyond the defaults **as long as** these
hold (Settings → Actions → General):

1. **Workflow permissions:** "Read and write permissions" for `GITHUB_TOKEN`
   (the release job also declares `permissions: contents: write` in
   `.github/workflows/release.yml`, but the repository setting must allow
   it). No extra secrets are needed — the workflow uses the built-in
   `secrets.GITHUB_TOKEN`.
2. **"Allow GitHub Actions to create and approve pull requests"** is NOT
   required (semantic-release pushes a commit + tag directly, it does not
   open PRs).
3. If the repo enforces **branch protection on `main`**, add an exception
   for the release push: semantic-release pushes its `chore(release)` commit
   back to `main` with the same `GITHUB_TOKEN`. Either allow Actions to
   bypass protection, or use a dedicated PAT stored as a secret and wired as
   `GITHUB_TOKEN` in the release job.

To dry-run locally without publishing:

```bash
bunx semantic-release --dry-run
```

## Repo rules

- **Env:** canonical config lives in `src/env.ts` (+ `/data/options.json`
  in add-on mode). Never use a relative SQLite path inside the container —
  persistent storage is `/data`.
- **Admin APIs** must go through the Supervisor/Ingress check
  (`src/shared/admin-auth.ts`).
- **i18n:** web dictionaries live in `src/web/i18n/` (nine languages:
  `es` source + `en`/`pt`/`it`/`fr`/`de`/`eu`/`zh`/`ja`, key parity
  enforced by tests). API changes also update `src/shared/openapi.ts`
  (served at `/api/v1/openapi.json`, rendered at `/docs`).
- Don't commit `.env`, `*.sqlite*`, `dist/`, or `coverage/` (see
  `.gitignore`). Local SQLite journals (`bot.sqlite-shm/-wal`) and
  `.vscode/` are safe to delete before committing.
