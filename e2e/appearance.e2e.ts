import { test, expect, type Page } from "@playwright/test";

/**
 * Apariencia (admin colour themes): every /api/giltza/** request is mocked
 * via page.route and the setup PUT persists `adminTheme` to the mock state,
 * so reload persistence is exercised end to end without touching a real DB.
 * Asserts: visual radio selector (no generic select), live CSS-variable
 * change on click, persistence across reload, and fallback to the default
 * sage theme when the stored id is unknown.
 */

interface MockState {
  theme: string;
  puts: Array<Record<string, unknown>>;
}

function setupPayload(state: MockState) {
  return {
    complete: true,
    missing: [] as string[],
    values: {
      haUrl: "https://ha.test",
      haTokenSet: true,
      externalUrl: "",
      trustedProxies: "",
      suggestedProxy: null,
      managedByAddon: false,
      localAccountSet: true,
      oidcEnabled: false,
      oidcIssuerUrl: "",
      oidcClientId: "",
      oidcClientSecretSet: false,
      oidcLinked: false,
      oidcLinkedEmail: "",
      adminTheme: state.theme,
    },
  };
}

async function mockApi(page: Page, state: MockState): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      if (route.request().method() === "PUT") {
        const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
        state.puts.push(body);
        if (typeof body.adminTheme === "string") state.theme = body.adminTheme;
      }
      return json(setupPayload(state));
    }
    if (p.endsWith("/devices")) return json([]);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/open-requests")) return json({ requests: [], history: [], historyTotal: 0 });
    if (p.endsWith("/status")) {
      return json({ haConnected: false, haVersion: null, appVersion: "test", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 } });
    }
    return json({});
  });
}

async function primaryVar(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary").trim());
}

async function openAppearance(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator(".sidebar .nav-item", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Appearance" }).click();
  await expect(page.getByRole("radiogroup", { name: "Appearance" })).toBeVisible();
}

test("appearance: visual selector applies live, persists across reload, sage clears the attribute", async ({ page }) => {
  const state: MockState = { theme: "sage", puts: [] };
  await mockApi(page, state);
  await openAppearance(page);

  const radios = page.getByRole("radio");
  await expect(radios).toHaveCount(5);
  await expect(page.getByRole("radio", { name: /Sage/ })).toHaveAttribute("aria-checked", "true");

  const before = await primaryVar(page);
  await page.getByRole("radio", { name: /Ocean/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("ocean");
  const after = await primaryVar(page);
  expect(after).not.toBe(before);
  expect(after).not.toBe("");
  expect(state.puts.some((b) => b.adminTheme === "ocean")).toBe(true);

  // Reload: the mock now returns the persisted theme; it must be restored.
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".sidebar .nav-item", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Appearance" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("ocean");
  expect(await primaryVar(page)).toBe(after);
  await expect(page.getByRole("radio", { name: /Ocean/ })).toHaveAttribute("aria-checked", "true");

  // Back to the default: attribute removed, palette restored.
  await page.getByRole("radio", { name: /Sage/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBeNull();
  expect(await primaryVar(page)).toBe(before);
});

test("appearance: unknown stored theme id falls back to sage without breaking the console", async ({ page }) => {
  const state: MockState = { theme: "bogus-xyz", puts: [] };
  await mockApi(page, state);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBeNull();
  await page.locator(".sidebar .nav-item", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Appearance" }).click();
  await expect(page.getByRole("radio", { name: /Sage/ })).toHaveAttribute("aria-checked", "true");
});
