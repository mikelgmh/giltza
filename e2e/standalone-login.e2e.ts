import { test, expect, type Page } from "@playwright/test";

/**
 * Standalone login redesign (owner bug: HA credentials were asked twice):
 * with every /api/giltza/** request mocked via page.route.
 *
 * Routes: `/` is the public guest home for an unauthenticated visitor
 * (landing, no login form, no dashboard data); the administrator login
 * lives at `/login`, and a successful sign-in hands over to the console
 * at its existing route (`/`). A virgin install is the one exception:
 * `/` itself opens the wizard.
 *
 * 1) Fresh install: wizard step 1 creates+persist the local account,
 *    step 2 asks HA URL+token once under that session — no login gate
 *    before it. Abandoning after step 1 and signing in locally (via the
 *    home header link to `/login`) reopens the wizard at HA without ever
 *    loading the dashboard.
 * 2) After setup, `/` shows the guest home; `/login` shows the LOCAL
 *    username/password login with no HA fields; a wrong password gets
 *    the generic error, the right one opens the console at `/`.
 * 3) Legacy install (HA stored, no local account): one-time HA-token
 *    login at `/login` (URL only shown, never asked), then create the
 *    local account.
 * Home Assistant is never touched.
 */

const STRONG = "ClaveSegura1!";

interface MockState {
  // fresh: nothing yet · noha: local account exists, HA not saved yet
  // (the abandonment state) · legacy: HA stored, no local account ·
  // installed: everything complete.
  mode: "fresh" | "noha" | "installed" | "legacy";
  session: boolean;
  setupPutBodies: any[];
  loginBodies: any[];
  createBodies: any[];
  devicesCalls: number;
  putHadSession: boolean | null;
}

function valuesFor(mode: MockState["mode"]) {
  if (mode === "fresh") {
    return { haUrl: "", haTokenSet: false, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: false };
  }
  if (mode === "noha") {
    return { haUrl: "", haTokenSet: false, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: true };
  }
  if (mode === "legacy") {
    // Anonymous GET /setup is redacted since M4: the stored HA URL is
    // never exposed without a session (the gate only asks for the token).
    return { haUrl: "", haTokenSet: true, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: false };
  }
  return { haUrl: "https://ha.test", haTokenSet: true, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: true };
}

async function mockApi(page: Page, state: MockState): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: "application/json", headers: extraHeaders, body: JSON.stringify(body) });
    const bodyJson = () => {
      try { return route.request().postDataJSON() as any; } catch { return {}; }
    };

    if (p.endsWith("/auth/status")) {
      return json({ admin: state.session, needsLocalAccount: state.mode === "fresh" || state.mode === "legacy" });
    }
    if (p.endsWith("/auth/login") && method === "POST") {
      const b = bodyJson();
      state.loginBodies.push(b);
      if (b.username !== undefined || b.password !== undefined) {
        if (b.username === "owner" && b.password === STRONG) {
          state.session = true;
          return json({ ok: true }, 200, { "Set-Cookie": "session=local-ok; Path=/; HttpOnly" });
        }
        return json({ error: "Invalid username or password", code: "invalid_credentials" }, 401);
      }
      if (b.haToken === "tok-legacy") {
        state.session = true;
        return json({ ok: true, needsLocalAccount: true }, 200, { "Set-Cookie": "session=legacy-ok; Path=/; HttpOnly" });
      }
      return json({ error: "Invalid username or password", code: "invalid_credentials" }, 401);
    }
    if (p.endsWith("/auth/create-local-account") && method === "POST") {
      const b = bodyJson();
      state.createBodies.push(b);
      state.session = true;
      if (state.mode === "legacy") state.mode = "installed";
      // Fresh step 1: account now exists but HA is still missing — the
      // access gate (create-account) and the wizard both rely on the
      // session this response issues.
      return json({ ok: true, username: b.username }, 200, { "Set-Cookie": "session=step1-ok; Path=/; HttpOnly" });
    }
    if (p.endsWith("/setup") && method === "PUT") {
      const b = bodyJson();
      state.setupPutBodies.push(b);
      state.putHadSession = state.session;
      state.mode = "installed";
      state.session = true;
      return json(
        { complete: true, missing: [], values: valuesFor("installed"), haVersion: "2026.1.0" },
        200,
        { "Set-Cookie": "session=wizard-ok; Path=/; HttpOnly" },
      );
    }
    if (p.endsWith("/setup")) {
      if (state.mode === "fresh") return json({ complete: false, missing: ["haUrl", "haToken", "localAccount"], values: valuesFor("fresh") });
      if (state.mode === "noha") return json({ complete: false, missing: ["haUrl", "haToken"], values: valuesFor("noha") });
      if (state.mode === "legacy") return json({ complete: false, missing: ["localAccount"], values: valuesFor("legacy") });
      return json({ complete: true, missing: [], values: valuesFor("installed") });
    }
    if (p.endsWith("/devices")) { state.devicesCalls++; return json([]); }
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({ haConnected: true, haVersion: "2026.1.0", appVersion: "2.21.0", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 } });
    }
    return json({});
  });
}

test("fresh standalone: step 1 creates local account, step 2 asks HA once, then straight into the console", async ({ page }) => {
  const state: MockState = { mode: "fresh", session: false, setupPutBodies: [], loginBodies: [], createBodies: [], devicesCalls: 0, putHadSession: null };
  await mockApi(page, state);

  await page.goto("/");
  // Wizard first — no login gate in front of it — and step 1 is the local
  // account: HA fields do not exist yet.
  await expect(page.getByText("Welcome to Giltza")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in" })).toHaveCount(0);
  await expect(page.getByLabel("Home Assistant URL")).toHaveCount(0);
  await expect(page.getByLabel("Access token")).toHaveCount(0);
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();

  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByLabel("Confirm password").fill(STRONG);
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 1 persisted the account on the server BEFORE any HA field exists.
  await expect.poll(() => state.createBodies.length).toBe(1);
  expect(state.createBodies[0]).toEqual({ username: "owner", password: STRONG });
  expect(state.createBodies[0].haToken).toBeUndefined();
  expect(state.setupPutBodies).toHaveLength(0);

  // Step 2: HA URL+token, exactly once, under the step-1 session.
  await expect(page.getByLabel("Home Assistant URL")).toBeVisible();
  await expect(page.getByLabel("Access token")).toBeVisible();
  await page.getByLabel("Home Assistant URL").fill("https://ha.test");
  await page.getByLabel("Access token").fill("tok-once");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.locator(".setup-pane-head strong", { hasText: "Web access" })).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText("All set")).toBeVisible();
  await expect(page.getByText("Administrator account created.")).toBeVisible();

  expect(state.setupPutBodies).toHaveLength(1);
  const sent = state.setupPutBodies[0];
  expect(sent.haUrl).toBe("https://ha.test");
  expect(sent.haToken).toBe("tok-once");
  expect(sent.localUsername).toBeUndefined();
  expect(sent.localPassword).toBeUndefined();
  expect(state.putHadSession).toBe(true);
  expect(state.loginBodies).toHaveLength(0);

  await page.getByRole("button", { name: "Open the console" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
});

test("abandoned after step 1: local login reopens the wizard at HA, never the dashboard", async ({ page }) => {
  const state: MockState = { mode: "noha", session: false, setupPutBodies: [], loginBodies: [], createBodies: [], devicesCalls: 0, putHadSession: null };
  await mockApi(page, state);

  await page.goto("/");
  // Unauthenticated home is the guest landing now — no login form and
  // no dashboard data; signing in is the header link to `/login`.
  await expect(page.getByRole("heading", { name: "Guest access" })).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Home Assistant URL")).toHaveCount(0);
  expect(state.devicesCalls).toBe(0);

  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByRole("button", { name: "Sign in" }).click();

  // Straight back to the wizard HA step — account fields are gone, the
  // dashboard behind it has not loaded a single device. The session from
  // `/login` landed on the console route (`/`), where the wizard owns
  // the screen until setup completes.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Welcome to Giltza")).toBeVisible();
  await expect(page.getByLabel("Home Assistant URL")).toBeVisible();
  await expect(page.getByLabel("Access token")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveCount(0);
  expect(state.devicesCalls).toBe(0);

  await page.getByLabel("Home Assistant URL").fill("https://ha.test");
  await page.getByLabel("Access token").fill("tok-once");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("All set")).toBeVisible();
  expect(state.createBodies).toHaveLength(0);
  expect(state.putHadSession).toBe(true);

  await page.getByRole("button", { name: "Open the console" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect.poll(() => state.devicesCalls).toBeGreaterThan(0);
});

test("installed standalone: home shows the guest landing; /login shows local login without HA fields; generic error on wrong password", async ({ page }) => {
  const state: MockState = { mode: "installed", session: false, setupPutBodies: [], loginBodies: [], createBodies: [], devicesCalls: 0, putHadSession: null };
  await mockApi(page, state);

  // Unauthenticated `/` is the public guest home: no login fields, no
  // dashboard data, and no derivation to login beyond the header link.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Guest access" })).toBeVisible();
  await expect(page.getByText("No saved access in this browser. Ask the administrator for your personal link.")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveCount(0);
  await expect(page.locator(".sidebar")).toHaveCount(0);
  expect(state.devicesCalls).toBe(0);

  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  // The HA token/URL are never asked again.
  await expect(page.getByLabel("Home Assistant URL")).toHaveCount(0);
  await expect(page.getByLabel("Access token")).toHaveCount(0);

  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill("WrongPass1!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Incorrect username or password.")).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);

  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByRole("button", { name: "Sign in" }).click();
  // The session from `/login` lands on the console route (`/`).
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".sidebar")).toBeVisible();
  const sent = state.loginBodies[state.loginBodies.length - 1];
  expect(sent).toEqual({ username: "owner", password: STRONG });
  expect(sent.haToken).toBeUndefined();
  expect(sent.haUrl).toBeUndefined();
});

test("legacy standalone: one-time HA token login, then create the local account", async ({ page }) => {
  const state: MockState = { mode: "legacy", session: false, setupPutBodies: [], loginBodies: [], createBodies: [], devicesCalls: 0, putHadSession: null };
  await mockApi(page, state);

  // Unauthenticated `/` is the guest home; the legacy gate lives at
  // `/login` behind its header link.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Guest access" })).toBeVisible();
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Legacy gate: only the token field (the stored URL stays server-side
  // and is not exposed to anonymous callers — M4 redaction).
  await expect(page.getByText(/created with the old sign-in/)).toBeVisible();
  await expect(page.getByLabel("Home Assistant URL")).toHaveCount(0);
  await expect(page.getByLabel("Access token")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveCount(0);

  await page.getByLabel("Access token").fill("wrong-token");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Incorrect username or password.")).toBeVisible();
  await expect(page.getByText("Create your administrator account")).toHaveCount(0);

  await page.getByLabel("Access token").fill("tok-legacy");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Create your administrator account")).toBeVisible();

  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByLabel("Confirm password").fill(STRONG);
  await page.getByRole("button", { name: "Create account and sign in" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(state.createBodies).toEqual([{ username: "owner", password: STRONG }]);
});

test("virgin standalone: a direct hit on /login lands on the wizard at /, no loop", async ({ page }) => {
  const state: MockState = { mode: "fresh", session: false, setupPutBodies: [], loginBodies: [], createBodies: [], devicesCalls: 0, putHadSession: null };
  await mockApi(page, state);

  await page.goto("/login");
  // The wizard's only home is the console route: /login hands over to /
  // (which does not bounce back), and step 1 is the local account with
  // no HA fields and no dashboard data loaded behind it.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Welcome to Giltza")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Home Assistant URL")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  expect(state.devicesCalls).toBe(0);
});
