import { test, expect, type Page } from "@playwright/test";

/**
 * Admin password change (Ajustes) + sign-out (sidebar/topbar), standalone
 * only. Every /api/giltza/** request is mocked via page.route with a
 * small state machine: the mock "server" password starts as STRONG, a
 * successful change-password rotates it, logout drops the session, and
 * protected reads answer 403 without one. Home Assistant is never
 * touched and no real credentials are used.
 */

const STRONG = "ClaveSegura1!";
const NEW_STRONG = "NuevaClave2@";

interface MockState {
  addon: boolean;
  session: boolean;
  password: string;
  logoutCalls: number;
  changeBodies: any[];
}

function valuesFor(addon: boolean) {
  return {
    haUrl: "https://ha.test",
    haTokenSet: true,
    externalUrl: "",
    trustedProxies: "",
    suggestedProxy: null,
    managedByAddon: addon,
    localAccountSet: !addon,
  };
}

function isStrong(pw: unknown): boolean {
  return (
    typeof pw === "string" &&
    pw.length >= 8 &&
    pw.length <= 128 &&
    /[a-z]/.test(pw) &&
    /[A-Z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    /[^A-Za-z0-9]/.test(pw)
  );
}

async function mockApi(page: Page, state: MockState): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: "application/json", headers: extraHeaders, body: JSON.stringify(body) });
    const bodyJson = () => {
      try {
        return route.request().postDataJSON() as any;
      } catch {
        return {};
      }
    };
    const forbidden = () => json({ error: "Forbidden" }, 403);

    if (p.endsWith("/auth/status")) {
      return json({ admin: state.session, needsLocalAccount: false, migrationSession: false });
    }
    if (p.endsWith("/auth/login") && method === "POST") {
      const b = bodyJson();
      if (b.username === "owner" && b.password === state.password) {
        state.session = true;
        return json({ ok: true }, 200, { "Set-Cookie": "session=local-ok; Path=/; HttpOnly" });
      }
      return json({ error: "Invalid username or password", code: "invalid_credentials" }, 401);
    }
    if (p.endsWith("/auth/logout") && method === "POST") {
      state.logoutCalls++;
      state.session = false;
      return json({ ok: true }, 200, { "Set-Cookie": "session=; Path=/; HttpOnly; Max-Age=0" });
    }
    if (p.endsWith("/auth/change-password") && method === "POST") {
      const b = bodyJson();
      state.changeBodies.push(b);
      if (!state.session) return json({ error: "Your session has expired. Sign in again.", code: "unauthorized" }, 401);
      if (b.currentPassword !== state.password) {
        return json({ error: "Current password is incorrect", code: "invalid_current_password", field: "currentPassword" }, 401);
      }
      if (!isStrong(b.newPassword)) {
        return json({ error: "password must be 8+ characters with upper, lower, number and symbol", code: "weak_password", field: "newPassword" }, 400);
      }
      if (b.confirmPassword !== b.newPassword) {
        return json({ error: "Passwords do not match", code: "password_mismatch", field: "confirmPassword" }, 400);
      }
      state.password = b.newPassword;
      return json({ ok: true }, 200, { "Set-Cookie": "session=rotated; Path=/; HttpOnly" });
    }
    if (p.endsWith("/setup")) {
      return json({ complete: true, missing: [], values: valuesFor(state.addon) });
    }
    if (p.endsWith("/devices")) return state.session ? json([]) : forbidden();
    if (p.endsWith("/guests")) return state.session ? json([]) : forbidden();
    if (p.endsWith("/activity")) return state.session ? json([]) : forbidden();
    if (p.endsWith("/status")) {
      if (!state.session) return forbidden();
      return json({
        haConnected: true,
        haVersion: "2026.1.0",
        appVersion: "2.24.1",
        externalUrl: null,
        counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 },
      });
    }
    return json({});
  });
}

test("standalone: Ajustes account section, wrong current errors in its field, correct change succeeds and the new password signs in after sign-out", async ({ page }) => {
  const state: MockState = { addon: false, session: true, password: STRONG, logoutCalls: 0, changeBodies: [] };
  await mockApi(page, state);

  await page.goto("/");
  await expect(page.locator(".sidebar")).toBeVisible();

  // Desktop sign-out: in the sidebar session block, visible without scroll.
  const sidebarLogout = page.locator(".sidebar .profile-button");
  await expect(sidebarLogout).toBeVisible();
  await expect(sidebarLogout).toHaveText(/Administrator/);
  const box = await sidebarLogout.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(720);

  await page.locator(".sidebar .nav-item", { hasText: "Settings" }).click();
  // Ajustes is tabbed (b292691): the password card lives under
  // "Access and security", collapsed until "Change" expands it.
  await page.getByRole("tab", { name: "Access and security" }).click();
  await expect(page.getByText("Password", { exact: true })).toBeVisible();
  // Collapsed until expanded. Scoped by id: the passkey enrolment
  // input below shares the exact "Current password" aria-label.
  await expect(page.locator("#settings-current-password")).toHaveCount(0);
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await expect(page.locator("#settings-current-password")).toBeVisible();
  await expect(page.locator("#settings-new-password")).toBeVisible();
  await expect(page.locator("#settings-confirm-password")).toBeVisible();
  const changeButton = page.getByRole("button", { name: "Change password" });
  await expect(changeButton).toBeDisabled();

  // Wrong current password: error lands on its own field, console stays open.
  await page.locator("#settings-current-password").fill("WrongPass1!");
  await page.locator("#settings-new-password").fill(NEW_STRONG);
  await page.locator("#settings-confirm-password").fill(NEW_STRONG);
  await expect(changeButton).toBeEnabled();
  await changeButton.click();
  await expect(page.locator("#settings-current-password-error")).toBeVisible();
  await expect(page.locator("#settings-current-password-error")).toHaveText(/current password is incorrect/i);
  await expect(page.locator("#settings-current-password")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#settings-current-password")).toHaveAttribute(
    "aria-describedby",
    "settings-current-password-error",
  );
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(state.password).toBe(STRONG);

  // Correct current password: success toast, form clears, session keeps working.
  await page.locator("#settings-current-password").fill(STRONG);
  await changeButton.click();
  await expect(page.getByText("Password updated.")).toBeVisible();
  // Success clears and collapses the form (cpOpen=false in the handler).
  await expect(page.locator("#settings-current-password")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change", exact: true })).toBeVisible();
  expect(state.password).toBe(NEW_STRONG);
  await expect(page.locator(".sidebar")).toBeVisible();

  // Sign out from the sidebar block: lands on /login, no dashboard data.
  await sidebarLogout.click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(state.logoutCalls).toBe(1);
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);

  // The revoked/old access no longer serves protected reads.
  const statusAfterLogout = await page.evaluate(async () => {
    const r = await fetch("/api/giltza/status");
    return r.status;
  });
  expect(statusAfterLogout).toBe(403);

  // Old password: the same generic login error. New password: in.
  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Incorrect username or password.")).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);

  await page.getByLabel("Password", { exact: true }).fill(NEW_STRONG);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".sidebar")).toBeVisible();
});

test("add-on: no account section in Ajustes and no sign-out button anywhere", async ({ page }) => {
  const state: MockState = { addon: true, session: true, password: STRONG, logoutCalls: 0, changeBodies: [] };
  await mockApi(page, state);

  await page.goto("/");
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".logout-button")).toHaveCount(0);

  await page.locator(".sidebar .nav-item", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Access and security" }).click();
  // The tab renders its add-on fallback card instead of the local controls.
  await expect(page.getByText("Administrator sign-in")).toBeVisible();
  await expect(page.getByText("Password", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Current password", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change password" })).toHaveCount(0);
  expect(state.changeBodies).toHaveLength(0);
  expect(state.logoutCalls).toBe(0);
});

test("mobile 390px: sign-out lives in the drawer profile menu (not the topbar), fits the viewport, and lands on /login", async ({ page }) => {
  const state: MockState = { addon: false, session: true, password: STRONG, logoutCalls: 0, changeBodies: [] };
  await mockApi(page, state);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto("/");
  // Mobile topbar is just logo + search; there is no topbar sign-out any more.
  await expect(page.getByTestId("mobile-drawer-toggle")).toBeVisible();
  await expect(page.locator(".topbar .logout-button")).toHaveCount(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(overflow).toBeLessThanOrEqual(390);

  // Sign-out is reached through the drawer, like on desktop.
  await page.getByTestId("mobile-drawer-toggle").click();
  const profile = page.locator(".sidebar .profile-button");
  await expect(profile).toBeVisible();
  await profile.click();
  const signOut = page.getByRole("menuitem", { name: /Sign out/ });
  await expect(signOut).toBeVisible();
  const box = await signOut.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);

  await signOut.click();
  await expect(page).toHaveURL(/\/login$/);
  expect(state.logoutCalls).toBe(1);
  await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);
});
