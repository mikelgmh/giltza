import { defineConfig } from "@playwright/test";

/**
 * E2E harness (D02): Playwright/Chromium against the Astro dev server.
 * All `/api/giltza/**` traffic is mocked with page.route in the specs —
 * no real DB is seeded and Home Assistant is never touched. Kept out of
 * `bun test` (separate CI job): run with `bun run test:e2e`.
 * Dev server port: astro.config.ts uses PORT env or 8099.
 */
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
    baseURL: "http://127.0.0.1:8099",
    locale: "en",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: "bun run dev:web",
    // Astro 7 auto-backgrounds `astro dev` when it detects an AI-agent
    // environment (am-i-vibing): the launcher exits, Playwright aborts
    // with "Process from config.webServer exited early", and the
    // detached daemon is orphaned on the port. ASTRO_DEV_BACKGROUND=0
    // is Astro's documented foreground opt-out: the dev server stays
    // the tracked child process and dies with the Playwright run.
    env: { ASTRO_DEV_BACKGROUND: "0" },
    url: "http://127.0.0.1:8099/",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
