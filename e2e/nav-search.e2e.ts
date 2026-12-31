import { test, expect, type Page } from "@playwright/test";

/**
 * Nav search bar (mobile expanded state): in-flow full-width layout from
 * the logo slot to the nav edge with the hamburger never overlapped,
 * exactly-56px bar, smooth transform open AND close (mid-close samples
 * must show intermediate widths), close on focus loss / Escape, and a
 * result click that still fires. API mocked like layout.e2e.ts.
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
  await expect(page.locator(".topbar")).toBeVisible();
}

const MOBILE_BAR = ".mobile-search-bar";
const TOGGLE = '.topbar button[aria-controls="mobile-search-input"]';

test("mobile 390: expanded bar is full-width from the logo slot, 56px tall, hamburger never overlapped", async ({ page }) => {
  await openMobile(page);
  const toggle = page.locator(TOGGLE);
  await expect(page.getByTestId("mobile-drawer-toggle")).toBeVisible();
  await toggle.click();

  const bar = page.locator(MOBILE_BAR);
  await expect(bar).toBeVisible();
  await expect(page.locator("#mobile-search-input")).toBeFocused();

  const burger = await page.getByTestId("mobile-drawer-toggle").boundingBox();
  const barBox = await bar.boundingBox();
  const headerBox = await page.locator(".topbar").boundingBox();
  expect(burger).not.toBeNull();
  expect(barBox).not.toBeNull();
  expect(headerBox).not.toBeNull();
  // Bar itself is exactly the 56px Material height.
  expect(Math.abs(barBox!.height - 56)).toBeLessThanOrEqual(1);
  // Left edge at/after the hamburger (+ gap), i.e. where the logo sat.
  expect(barBox!.x).toBeGreaterThanOrEqual(burger!.x + burger!.width + 4);
  // Right edge at the nav content edge (right padding 23px).
  expect(Math.abs(barBox!.x + barBox!.width - (headerBox!.x + headerBox!.width - 23))).toBeLessThanOrEqual(2);
  // Hamburger stays visible and the logo is replaced while open.
  await expect(page.getByTestId("mobile-drawer-toggle")).toBeVisible();
});

test("mobile 390: Escape closes smoothly (intermediate widths), then logo/toggle return and focus returns to the toggle", async ({ page }) => {
  await openMobile(page);
  await page.locator(TOGGLE).click();
  const bar = page.locator(MOBILE_BAR);
  await expect(bar).toBeVisible();
  await page.waitForTimeout(400); // let the enter transition settle
  const fullWidth = (await bar.boundingBox())!.width;
  expect(fullWidth).toBeGreaterThan(250);

  // First Escape closes only the results panel (desktop parity).
  await page.locator("#mobile-search-input").press("Escape");
  await expect(bar).toBeVisible();
  await page.waitForTimeout(350);

  // Second Escape starts the leave: sample widths in-page until unmount
  // (round-trips from the test runner would miss the 180ms window); at
  // least one sample must be strictly between collapsed and full width.
  await page.locator("#mobile-search-input").press("Escape");
  const widths: number[] = await page.evaluate(async () => {
    const out: number[] = [];
    for (let i = 0; i < 60; i++) {
      const el = document.querySelector(".mobile-search-bar");
      if (!el) break;
      out.push(el.getBoundingClientRect().width);
      await new Promise((r) => setTimeout(r, 10));
    }
    return out;
  });
  expect(widths.length).toBeGreaterThan(0);
  expect(widths.some((w) => w < fullWidth - 10 && w > 10)).toBe(true);

  await expect(bar).toBeHidden();
  await expect(page.locator(TOGGLE)).toBeFocused();
});

test("mobile 390: moving focus outside the search closes it; reopening keeps the query", async ({ page }) => {
  await openMobile(page);
  await page.locator(TOGGLE).click();
  const input = page.locator("#mobile-search-input");
  await expect(input).toBeFocused();
  await expect(page.locator(".search-view")).toBeVisible();
  await input.fill("Ana");
  await page.waitForTimeout(300);

  // Focus a page control outside the bar (focus loss, as with Tab away).
  await page.locator(".heading-actions button").first().focus();
  await expect(page.locator(MOBILE_BAR)).toBeHidden();

  // The query is kept on close (desktop parity): reopening shows it back.
  await page.locator(TOGGLE).click();
  await expect(page.locator(MOBILE_BAR)).toBeVisible();
  await expect(input).toHaveValue("Ana");
});

test("mobile 390: clicking a result still fires its action", async ({ page }) => {
  await openMobile(page);
  await page.locator(TOGGLE).click();
  const input = page.locator("#mobile-search-input");
  await expect(page.locator(".search-view")).toBeVisible();
  await input.fill("Ana Ejemplo");
  const item = page.locator(".search-view [data-slot='command-item']", { hasText: "Ana Ejemplo" }).first();
  await expect(item).toBeVisible();
  await item.click();
  // goToGuest opens the edit dialog for the guest — the blur/focus logic
  // must not cancel the select.
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.locator(MOBILE_BAR)).toBeHidden();
});

test("desktop 1280: bar is 56px tall and Escape closes only the results panel", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  const bar = page.locator("#global-search-input").locator("xpath=ancestor::*[contains(@class,'search-bar')][1]");
  const box = await bar.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.abs(box!.height - 56)).toBeLessThanOrEqual(1);

  await page.locator("#global-search-input").click();
  await expect(page.locator(".search-view")).toBeVisible();
  await page.locator("#global-search-input").press("Escape");
  await expect(bar).toBeVisible();
  expect(Math.abs((await bar.boundingBox())!.height - 56)).toBeLessThanOrEqual(1);
});
