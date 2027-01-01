import { defineConfig } from "@playwright/test";

/**
 * E2E harness (D02): Playwright against the Astro dev server.
 * All `/api/giltza/**` traffic is mocked with page.route in the specs —
 * no real DB is seeded and Home Assistant is never touched. Kept out of
 * `bun test` (separate CI job): run with `bun run test:e2e`.
 * Dev server port: E2E_PORT (or PORT) env or 8099 (astro.config.ts uses
 * PORT). Set E2E_PORT to run beside another checkout's server on 8099:
 * a custom port always starts a fresh server (never reuses 8099's).
 * Projects: chromium runs every spec; webkit-mobile (iPhone-like:
 * 390x844, is_mobile/has_touch) runs only the responsive modal spec,
 * which guards the Safari iOS horizontal-scroll report.
 */
const port = process.env.E2E_PORT || process.env.PORT || "8099";
export default defineConfig({
  testDir: "./e2e",
  // .e2e.ts (not .spec.ts) so `bun test` never tries to run these.
  testMatch: /\.e2e\.ts$/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: "en",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    {
      name: "webkit-mobile",
      testMatch: /modal-responsive\.e2e\.ts$/,
      use: {
        browserName: "webkit",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "es-ES",
      },
    },
  ],
  webServer: {
    command: "bun run dev:web",
    // Astro 7 auto-backgrounds `astro dev` when it detects an AI-agent
    // environment (am-i-vibing): the launcher exits, Playwright aborts
    // with "Process from config.webServer exited early", and the
    // detached daemon is orphaned on the port. ASTRO_DEV_BACKGROUND=0
    // is Astro's documented foreground opt-out: the dev server stays
    // the tracked child process and dies with the Playwright run.
    env: { ASTRO_DEV_BACKGROUND: "0", PORT: port },
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: !process.env.CI && !process.env.E2E_PORT,
    timeout: 180_000,
  },
});
