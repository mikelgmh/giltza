import { test, expect, type Page } from "@playwright/test";

/**
 * Standalone login redesign (owner bug: HA credentials were asked twice):
 * with every /api/giltza/** request mocked via page.route.
 *
 * 1) Fresh install: the wizard is the ONLY screen asking HA URL+token
 *    (plus the new local administrator account) — no login gate before it.
 * 2) After setup, a reload shows the LOCAL username/password login with
 *    no HA fields; a wrong password gets the generic error, the right
 *    one opens the console.
 * 3) Legacy install (HA stored, no local account): one-time HA-token
 *    login (URL only shown, never asked), then create the local account.
 * Home Assistant is never touched.
 */

const STRONG = "ClaveSegura1!";

interface MockState {
  mode: "fresh" | "installed" | "legacy";
  session: boolean;
  setupPutBodies: any[];
  loginBodies: any[];
  createBodies: any[];
}

function valuesFor(mode: MockState["mode"]) {
  if (mode === "fresh") {
    return { haUrl: "", haTokenSet: false, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: false };
  }
  if (mode === "legacy") {
    return { haUrl: "https://ha.test", haTokenSet: true, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: false };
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
      return json({ admin: state.session, needsLocalAccount: state.mode !== "installed" });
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
      state.mode = "installed";
      return json({ ok: true, username: b.username });
    }
    if (p.endsWith("/setup") && method === "PUT") {
      const b = bodyJson();
      state.setupPutBodies.push(b);
      state.mode = "installed";
      state.session = true;
      return json(
        { complete: true, missing: [], values: valuesFor("installed"), haVersion: "2026.1.0", localAccountCreated: true },
        200,
        { "Set-Cookie": "session=wizard-ok; Path=/; HttpOnly" },
      );
    }
    if (p.endsWith("/setup")) {
      if (state.mode === "fresh") return json({ complete: false, missing: ["haUrl", "haToken", "localAccount"], values: valuesFor("fresh") });
      if (state.mode === "legacy") return json({ complete: false, missing: ["localAccount"], values: valuesFor("legacy") });
      return json({ complete: true, missing: [], values: valuesFor("installed") });
    }
    if (p.endsWith("/devices")) return json([]);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({ haConnected: true, haVersion: "2026.1.0", appVersion: "2.21.0", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 } });
    }
    return json({});
  });
}

test("fresh standalone: wizard asks HA once plus local account, then straight into the console", async ({ page }) => {
  const state: MockState = { mode: "fresh", session: false, setupPutBodies: [], loginBodies: [], createBodies: [] };
  await mockApi(page, state);

  await page.goto("/");
  // Wizard first — no login gate in front of it.
  await expect(page.getByText("Welcome to Giltza")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in" })).toHaveCount(0);
  await expect(page.getByLabel("Home Assistant URL")).toBeVisible();
  await expect(page.getByLabel("Access token")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();

  await page.getByLabel("Home Assistant URL").fill("https://ha.test");
  await page.getByLabel("Access token").fill("tok-once");
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByLabel("Confirm password").fill(STRONG);
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.locator(".setup-pane-head strong", { hasText: "Web access" })).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText("All set")).toBeVisible();
  await expect(page.getByText("Administrator account created.")).toBeVisible();

  // Exactly one HA ask, carrying the local account in the same save.
  expect(state.setupPutBodies).toHaveLength(1);
  const sent = state.setupPutBodies[0];
  expect(sent.haUrl).toBe("https://ha.test");
  expect(sent.haToken).toBe("tok-once");
  expect(sent.localUsername).toBe("owner");
  expect(sent.localPassword).toBe(STRONG);
  expect(sent.localPasswordConfirm).toBeUndefined();
  expect(state.loginBodies).toHaveLength(0);

  await page.getByRole("button", { name: "Open the console" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
});

test("installed standalone: reload shows local login without HA fields; generic error on wrong password", async ({ page }) => {
  const state: MockState = { mode: "installed", session: false, setupPutBodies: [], loginBodies: [], createBodies: [] };
  await mockApi(page, state);

  await page.goto("/");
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
  await expect(page.locator(".sidebar")).toBeVisible();
  const sent = state.loginBodies[state.loginBodies.length - 1];
  expect(sent).toEqual({ username: "owner", password: STRONG });
  expect(sent.haToken).toBeUndefined();
  expect(sent.haUrl).toBeUndefined();
});

test("legacy standalone: one-time HA token login, then create the local account", async ({ page }) => {
  const state: MockState = { mode: "legacy", session: false, setupPutBodies: [], loginBodies: [], createBodies: [] };
  await mockApi(page, state);

  await page.goto("/");
  // Legacy gate: stored HA URL is shown (not asked), only the token field.
  await expect(page.getByText(/created with the old sign-in/)).toBeVisible();
  await expect(page.getByText("https://ha.test")).toBeVisible();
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

  await expect(page.locator(".sidebar")).toBeVisible();
  expect(state.createBodies).toEqual([{ username: "owner", password: STRONG }]);
});
