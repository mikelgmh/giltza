import { test, expect, type Page } from "@playwright/test";

/**
 * Mobile drawer animation: the aside slides via the CSS `translate`
 * property (280ms emphasized-decelerate in, 180ms emphasized-accelerate
 * out) with the scrim fading in sync, body scroll locked while open, and
 * focus returning to the hamburger only after the exit finishes. Desktop
 * keeps the sticky persistent sidebar untouched. API mocked like
 * layout.e2e.ts.
 */

test.use({ locale: "es-ES" });

const DEVICES = [
  { id: 1, name: "Puerta principal", entity_id: "lock.puerta_principal", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 1 },
];

const GUESTS = [
  {
    slug: "ana-ejemplo", name: "Ana Ejemplo", relation: "family", expiresAt: "2026-12-31T18:00:00.000Z", expiresLabel: "", expiryPreset: "custom",
    schedule: { mode: "once", startDate: "2026-12-20", startTime: "09:00", endDate: "2026-12-31", endTime: "18:00", days: [0, 1, 2, 3, 4] },
    active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 11, name: "Puerta principal", entityId: "lock.puerta_principal", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  },
];

async function mockApi(page: Page): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "" } });
    if (p.endsWith("/devices")) return json(DEVICES);
    if (p.endsWith("/guests")) return json(GUESTS);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) return json({ haConnected: false, haVersion: null, appVersion: "2.44.0", externalUrl: null, counts: { guests: 1, activeGuests: 1, devices: 1, todayAccesses: 0 } });
    return json({});
  });
}

async function openMobile(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.getByTestId("mobile-drawer-toggle")).toBeVisible();
}

test("mobile 390: drawer slides in with scrim fade and scroll lock, focus lands in the drawer", async ({ page }) => {
  await openMobile(page);
  const drawer = page.locator("#mobile-drawer");
  const closedBox = await drawer.boundingBox();
  expect(closedBox).not.toBeNull();
  expect(closedBox!.x).toBeLessThan(0);

  await page.getByTestId("mobile-drawer-toggle").click();
  // Sampled in-page: at least one intermediate x and scrim opacity.
  const samples: Array<{ x: number; scrim: number | null }> = await page.evaluate(async () => {
    const out: Array<{ x: number; scrim: number | null }> = [];
    for (let i = 0; i < 40; i++) {
      const el = document.querySelector("#mobile-drawer");
      const sc = document.querySelector(".drawer-scrim");
      out.push({
        x: el ? el.getBoundingClientRect().x : 0,
        scrim: sc ? parseFloat(getComputedStyle(sc).opacity) : null,
      });
      await new Promise((r) => setTimeout(r, 15));
    }
    return out;
  });
  expect(samples.some((s) => s.x > closedBox!.x + 10 && s.x < -5)).toBe(true);
  expect(samples.some((s) => s.scrim !== null && s.scrim > 0 && s.scrim < 1)).toBe(true);

  await expect(drawer).toBeVisible();
  expect(Math.abs((await drawer.boundingBox())!.x)).toBeLessThanOrEqual(1);
  await expect(page.locator(".drawer-scrim")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  // First drawer element receives focus once the enter settles.
  await expect(drawer.locator(".brand")).toBeFocused();
});

test("mobile 390: Escape slides out, focus returns to the hamburger only after the animation", async ({ page }) => {
  await openMobile(page);
  const toggle = page.getByTestId("mobile-drawer-toggle");
  await toggle.click();
  await expect(page.locator("#mobile-drawer .brand")).toBeFocused();

  await page.keyboard.press("Escape");
  // Mid-close: still mounted at an intermediate position, focus inside.
  await page.waitForTimeout(80);
  const midX = (await page.locator("#mobile-drawer").boundingBox())?.x ?? 0;
  expect(midX).toBeLessThan(0);
  expect(midX).toBeGreaterThan(-300);
  await expect(page.locator("#mobile-drawer .brand")).toBeFocused();

  await expect(page.locator(".drawer-scrim")).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("");
});

test("mobile 390: scrim click closes with fade and restores scroll", async ({ page }) => {
  await openMobile(page);
  await page.getByTestId("mobile-drawer-toggle").click();
  await expect(page.locator(".drawer-scrim")).toBeVisible();
  await page.mouse.click(355, 420);
  await expect(page.locator(".drawer-scrim")).toBeHidden();
  await expect(page.getByTestId("mobile-drawer-toggle")).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("");
});

test("desktop 1280: persistent sidebar unchanged (sticky, no scrim, no scroll lock)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  const drawer = page.locator("#mobile-drawer");
  await expect(drawer).toBeVisible();
  const box = await drawer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.width).toBeGreaterThan(150);
  await expect(page.locator(".drawer-scrim")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
});
