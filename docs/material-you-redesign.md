# Giltza Material You redesign — delivery report

Branch: `giltza-material-redesign` (not merged, not pushed).
Source of truth: `/Users/mikel/Downloads/lovable-giltza/lovable_2d4e5217`
(React/TanStack demo). Design-system reference: the installed
`material-design-3` skill (`SKILL.md` + tokens/shape/component guidance),
applied as Material You roles, tonal surfaces and pill shapes.

## Screen inventory (Lovable route → Giltza implementation)

| Lovable | Giltza (Vue/Astro, preserved route/API) |
| --- | --- |
| `/` Dashboard (`Shell`, hero, stats, chart, devices, recent) | Console `inicio` view in `AccessConsole.vue` (hero + tone stats + real chart + devices + recent guests/activity) |
| `/invitaciones` | Console `accesos` (summary strip + people table) |
| `/dispositivos` | Console `dispositivos` (`DeviceRow` table — see deviations) |
| `/actividad` | Console `actividad` |
| `/solicitudes` + `/approval/$id` | Console `peticiones` + public `ApprovalView.vue` (slide decision, see exception) |
| `/datos` | Console `datos` |
| `/api` | Console `integracion` (tokens + curl/HA examples) |
| `/mcp` | Console `mcp` |
| `/seguridad` | Console `seguridad` (summary strip + limiter tables) |
| `/docs` | `/docs` (`ApiDocs.vue`, Scalar) + console `apidocs` iframe view |
| `/ajustes` | Console `ajustes` (connection / security / general tabs) |
| `/setup` | `SetupWizard.vue` (real 3-step: account → HA → web access) |
| `/login` | Console login + create-account states and standalone `/login` |
| `/guest/$slug` | `GuestView.vue` + guest-home landing (`/` signed-out, demo shell) |

Screens absent from Lovable but present in Giltza (guest blocked/link/passkey/
multi-password/geo states, create-account, legacy-HA login, setup steps,
security limiters, API tokens, resolved-request history, 404) were restyled
in the same token/component language; no old-style screens remain.

## What changed

- **Tokens** (`src/web/styles/giltza.css`): Lovable oklch sage palette stored
  as hex twins (identical rendering; computed colors serialize as `rgb()`),
  DM Sans body + Manrope headings (Google Fonts, as in Lovable), radii
  20/14/8, pill buttons, sage/lilac/peach/sand tonal ramps, dark palette for
  `.dark` and for the guest page under `prefers-color-scheme: dark`.
  Two deliberate AA tweaks vs Lovable: `--muted-foreground` `.54 → .50`
  (small muted text ≥4.5:1 on muted/sage) and `--input` stronger than
  `--border` for field boundaries.
- **shadcn-vue primitives** (kept, restyled — see decision below): Button
  (pill, 42px default, tonal secondary, outline/text variants), Card (21px,
  no shadow), Badge (pill), Input/Select/NativeSelect (44px, 12px radius),
  Switch (52px M3), Textarea, and CSS-level menu/popover/select surfaces
  (16px), dialogs (28px).
- **Console shell**: 244px sidebar (brand mark + wordmark, home selector,
  full-width create button, "Tu espacio"/"Gestionar" pill nav with badges,
  connection pill, pinned profile; nav scrolls at short heights), 78px
  topbar (breadcrumb "Mi casa / …", pill search with ⌘K hint), flat main
  column (max-width 1550px), page headings with eyebrow.
- **Dashboard**: hero welcome card with the CSS illustrated door scene,
  tonal stat cards, real 7-day chart from existing `weekBars` data, devices
  overview and recent-guests table fed by existing guards/devices/activity
  data. No fake metrics were copied.
- **Tables/lists/dialogs/toasts**: Lovable header fills, paddings, chips
  (permission tags), filter pills, summary strips, 28px dialogs, snackbar
  toast — applied via the shared CSS layer plus targeted template classes.
  Existing mobile stacked-table behaviour and e2e class contracts preserved.
- **Guest**: 88px topbar, kicker + 39px greeting, sage validity strip,
  24px door cards with sage/lilac icon tiles, M3 slide track, protected
  footer row; blocked states share the 75px sage icon tile language.
- **Auth/setup**: 30px auth cards with 83px sage symbol tile (login,
  create-account, setup wizard steps/success), full-width primary actions.
- **Demo**: banner recoloured to sand/primary (demo-only chrome, IDs and
  behaviours unchanged).

## Slide exception (kept, restyled)

`DecisionSlider.vue` (approve/reject) and the guest unlock slider keep their
existing interaction and accessibility contracts exactly: arm-then-drag,
90% threshold, keyboard (arrows 25%/End, Escape, 8s idle cancel in the
decision slider; `role="slider"` knob with keyboard support on the guest
slider), focus return, vibration and success/error states. Only colours and
surfaces changed: approve = `--primary`, deny = `--destructive` on peach
tonal, guest knob/track positive/destructive tokens. No Lovable
approve/deny buttons were copied. Evidence: guest + approval-request e2e
(drag thresholds, keyboard End, hourglass pending, focus rings) all pass.

## shadcn decision: keep (restyled), delete only dead folders

Evidence: 17 of 20 primitive groups under `src/web/components/ui/` are
imported by the console/guest/setup/device/map code (`button`, `input`,
`select`, `native-select`, `textarea`, `switch`, `card`, `badge`,
`dropdown-menu`, `popover`, `command`, `breadcrumb`, `separator`, `table`,
`tooltip`, `toggle-group`, `map`). They sit on reka-ui primitives that the
console's focus traps, combobox search, menus and dialogs rely on; removing
them would be a rewrite with regression risk, not a cleanup. They do not
block Material You consistency once tokenised (above).
`ui/dialog`, `ui/label` and `ui/skeleton` had **zero imports anywhere in
`src/`** and were deleted. `components.json` is retained for the remaining
primitives.

## Verification (exact commands and results)

Environment note: a pre-existing dev server from the main checkout was
listening on the default e2e port 8099 and Playwright's
`reuseExistingServer` silently reused it on first runs. All reported e2e
results below were re-run against this worktree on an isolated port with a
temporary config (deleted after use; repo `playwright.config.ts` unchanged).

- `bun install` — ok (966 packages).
- `bun run build:demo` — ✓ 56 pages.
- `bun run build:web` — ✓ server build.
- `bun test` — **693 pass / 0 fail** (81 files). Note: the suite shares a
  scratch `bot.sqlite`; it must be deleted between runs (second run on a
  polluted DB fails 29 DB tests unrelated to this change — verified).
- Typecheck: repo has no typecheck script. `bunx tsc --noEmit` fails on
  pre-existing `tsconfig.json` options (`baseUrl` removed in current TS) —
  untouched by this change; Astro builds compile all Vue/TS.
- E2E (`bunx playwright test`, mocked API, no DB seeded): **112/112 pass**
  on the isolated-port config — animations 5, home-landing 6, layout 16,
  standalone-login 5, guest 23, approval-request 12, form-modal 26,
  mobile-inputs 4, activity-pagination 5, resolved-pagination 7,
  change-password 3.
  Intentional e2e pin updates in `e2e/form-modal.e2e.ts` (design-driven):
  field height 36→44px (name input, reset select), one-line label bound
  65→76px, bounded-panel bound 1500→1600px, disabled-select background =
  new `--muted` rgb(238,239,229), forced-light dialog background = new
  `--card` rgb(254,255,252). Assertion intent unchanged.
- Screenshots: demo build preview (`astro preview --config
  astro.config.demo.ts`, port 4174) vs Lovable `vite dev` (port 4175),
  es-ES, 1440×950 and 390×844, in `docs/redesign-screenshots/` (28 PNGs):
  dashboard, invitations/accesses, devices, activity, requests, data,
  settings, setup, guest (idle + armed slider), approval, login,
  invitation dialog — ours + Lovable pairs.

## Doubts, deviations and remaining risks (please review)

1. **Labels preserved, not Lovable wording.** Per the preserve-i18n rule,
   existing copy stays ("Accesos"/"Personas" vs Lovable "Invitaciones",
   "Solicitudes de apertura", real tab names). Only new strings were added,
   in all 9 locales: home selector, "Gestionar", welcome hero, guest kicker.
2. **Nav order preserved** (…, Solicitudes, Dispositivos, …; Lovable puts
   Solicitudes last in "Tu espacio"). Reordering is a product call.
3. **Dashboard stats are real, not Lovable's.** Ours: active access,
   expiring today, last access (existing metrics). Lovable's "openings
   today/devices/pending + 18% growth + two-series chart" are fake demo
   numbers, so the chart is single-series real `weekBars` with a total;
   no growth claim is shown.
4. **Devices/MCP/Activity stay tables/lists**, not Lovable cards/grids:
   real `DeviceRow` editing (rename + payload), scopes, pagination and
   mobile stacked-table e2e contracts depend on them.
5. **Login has no fake method toggle or "Demo" chips** (production):
   conditional real flows (password, legacy-HA token, passkey, Pocket ID)
   are restyled as-is. The setup wizard keeps its real steps/fields.
6. **Guest details**: the "Tus puertas" heading and door-info row are not
   duplicated (uses/status already render inside each door card); topbar
   keeps the login link and the footer keeps the language switcher. Minor
   visual diffs vs Lovable, functional parity kept.
7. **Border contrast**: Lovable `--border` is ~1.3:1 vs card (decorative
   boundaries; the pre-existing Giltza border was the same). Focus rings
   and `--input` are stronger. If strict WCAG 1.4.11 3:1 non-text contrast
   for every boundary is required, the palette must darken beyond Lovable —
   owner/product decision, flagged rather than guessed.
8. **Fonts load from Google Fonts** (same as Lovable). Offline/add-on
   installs fall back to system sans. Self-hosting DM Sans/Manrope is a
   possible follow-up if offline fidelity matters.
9. **Sidebar at short heights**: Lovable's fixed sidebar overflows a 720p
   viewport; ours pins the bottom block (sign-out always visible, an
   existing e2e contract) and scrolls only the nav. Sidebar collapse
   (68px) is retained from current Giltza.
10. **Unverified visually**: Scalar `/docs` theming via CSS variables
    (iframe app, network-dependent map tiles likewise); the armed
    DecisionSlider in `peticiones` with live pending data (covered by e2e
    drag/keyboard flows, screenshot shows the empty state); dark-mode
    admin (`.dark` tokens updated; admin is forced light by design except
    guest pages, as before).
11. Dev-server logs during e2e show hydration-mismatch warnings (SSR lang
    cookie vs client locale pattern); tests pass, but it was not fully
    root-caused in this change.
