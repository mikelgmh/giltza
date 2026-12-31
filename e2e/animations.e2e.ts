import { test, expect, type Page } from "@playwright/test";

/**
 * Skill-animate motion (Emil Kowalski): entrances are occasional-tier…
 * Every /api/giltza/** request is mocked via page.route — no DB seeded,
 * Home Assistant never touched, open POSTs are counted mocks only.
 * With prefers-reduced-motion emulated, every entrance must compute to
 * animation:none (same pattern as the approved slider glare) and the
 * slide gesture must still POST exactly once.
 */

const SLUG = "e2e-animate-guest";

const DEVICES = [
  { id: 1, name: "Puerta principal", entity_id: "lock.puerta_principal", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 2 },
  { id: 2, name: "Persiana garaje", entity_id: "cover.persiana_garaje", domain: "cover", service: "open_cover", payload: null, state: "closed", guestCount: 1 },
];

const GUESTS = [
  {
    slug: "ana-vigente", name: "Ana Vigente", relation: "family",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 1, name: "Puerta principal", entityId: "lock.puerta_principal", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  },
  {
    slug: "beto-vigente", name: "Beto Vigente", relation: "friend",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 1, name: "Puerta principal", entityId: "lock.puerta_principal", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  },
  {
    slug: "carla-caducada", name: "Carla Caducada", relation: "technician",
    expiresAt: "2026-11-30T18:00:00.000Z", expiresLabel: "", expiryPreset: "7d", schedule: null,
    active: true, valid: false, accessStatus: "caducado",
    entities: [{ id: 2, name: "Persiana garaje", entityId: "cover.persiana_garaje", domain: "cover", service: "open_cover", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  },
];

const ACTIVITY = [
  {
    id: 1, entityId: "lock.puerta_principal", doorName: "Puerta principal", success: true,
    guestSlug: "ana-vigente", guestName: "Ana Vigente", errorCode: null,
    deviceLabel: "iPhone de Ana", label: "Ana Vigente abrió la puerta principal", createdAt: "2026-12-25T10:24:31.000Z",
  },
];

async function mockAdminApi(page: Page): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "" } });
    }
    if (p.endsWith("/devices")) return json(DEVICES);
    if (p.endsWith("/guests")) return json(GUESTS);
    if (p.endsWith("/activity")) {
      if (url.searchParams.get("format") === "csv") {
        return route.fulfill({ status: 200, contentType: "text/csv", body: "id,label\r\n1,x\r\n" });
      }
      return json(ACTIVITY);
    }
    if (p.endsWith("/status")) {
      return json({ haConnected: false, haVersion: null, appVersion: "2.20.4", externalUrl: null, counts: { guests: GUESTS.length, activeGuests: 2, devices: DEVICES.length, todayAccesses: 1 } });
    }
    return json({});
  });
}

function guestPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    guestName: "Animate Guest",
    entities: [
      {
        name: "Front door", entity_id: "lock.front_door", domain: "lock", service: "unlock",
        state: "locked", maxUses: null, uses: 0, remaining: null, resetPolicy: null,
      },
    ],
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    valid: true, active: true, linkable: true, deviceRegistered: true, hasGeo: false, geoRadiusM: null,
    ...overrides,
  };
}

async function mockGuestAccess(page: Page): Promise<void> {
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(guestPayload()) });
  });
}

async function animOf(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      animationName: cs.animationName,
      animationDuration: cs.animationDuration,
      transitionProperty: cs.transitionProperty,
      transitionDuration: cs.transitionDuration,
      transform: cs.transform,
    };
  });
}

async function hOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("admin (no-preference): view/dialog/toast entrances animate, button press scales, focus-trap intact", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 950 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await mockAdminApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".nav-item", { hasText: "Access" }).first().click();
  await expect(page.locator(".person-row").first()).toBeVisible();

  // View entrance (accesos mounts metrics/people-section) + press recipe present.
  const metrics = await animOf(page, ".metrics");
  expect(metrics.animationName).toBe("giltza-enter");
  expect(metrics.animationDuration).toBe("0.2s");
  const primary = await animOf(page, ".page-heading .primary-button");
  expect(primary.transitionProperty).toContain("transform");

  // Real press: holding the primary button scales it (0.97) — feedback, no JS delay.
  const newBtn = page.locator(".page-heading .primary-button");
  const box = await newBtn.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move((box as { x: number; y: number; width: number; height: number }).x + 10, (box as { x: number; y: number; width: number; height: number }).y + 10);
  await page.mouse.down();
  await page.waitForTimeout(250);
  const pressedTransform = await newBtn.evaluate((el) => getComputedStyle(el).transform);
  expect(pressedTransform).toContain("0.97");
  await page.mouse.up(); // release clicks -> form dialog opens

  // Dialog entrance + focus-trap initial focus intact.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator("#guest-name-input")).toBeFocused();
  const dlgAnim = await animOf(page, ".qr-dialog.form-dialog");
  expect(dlgAnim.animationName).toBe("giltza-dialog-enter");
  expect(dlgAnim.animationDuration).toBe("0.24s");
  const overlayAnim = await animOf(page, ".qr-overlay.form-overlay");
  expect(overlayAnim.animationName).toBe("giltza-overlay-enter");

  // Escape closes the clean form and focus returns to the invoking button.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(newBtn).toBeFocused();

  // Toast entrance.
  await page.locator(".person-row .more-action").nth(1).click();
  await expect(page.locator(".toast")).toBeVisible();
  const toastAnim = await animOf(page, ".toast");
  expect(toastAnim.animationName).toBe("giltza-toast-enter");

  // View switch still works and animates; filter still filters.
  // Select nav items by label (locale "en" in playwright config), not by
  // index: the "Opening requests" entry inserted between Access and
  // Devices shifted every later index and broke the nth() clicks.
  await page.locator(".nav-item", { hasText: "Devices" }).first().click();
  await expect(page.locator(".view-panel").first()).toBeVisible();
  const panelAnim = await animOf(page, ".devices-view .view-panel");
  expect(panelAnim.animationName).toBe("giltza-enter");
  await page.locator(".nav-item", { hasText: "Access" }).first().click();
  await expect(page.locator(".person-row").first()).toBeVisible();
  await expect(page.locator(".person-row")).toHaveCount(3);
  await page.locator(".filter-tab").nth(1).click();
  await expect(page.locator(".person-row")).toHaveCount(2);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});

test("admin 390: view entrance present, no new horizontal overflow after switching views", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 950 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await mockAdminApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Access" }).first().click();
  await expect(page.locator(".person-row").first()).toBeVisible();
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Activity" }).first().click();
  await expect(page.locator(".activity-panel .act-filters")).toBeVisible();
  const panelAnim = await animOf(page, ".activity-panel");
  expect(panelAnim.animationName).toBe("giltza-enter");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});

test("admin reduced-motion: entrances compute to none and press transform stays none", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 950 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await mockAdminApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Access" }).first().click();
  await expect(page.locator(".person-row").first()).toBeVisible();
  // The drawer exit keeps the scrim mounted until its fade finishes;
  // wait for it to leave before the manual mouse press below.
  await expect(page.locator(".drawer-scrim")).toBeHidden();
  expect((await animOf(page, ".metrics")).animationName).toBe("none");
  expect((await animOf(page, ".people-section")).animationName).toBe("none");

  const newBtn = page.locator(".page-heading .primary-button");
  const box = await newBtn.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move((box as { x: number; y: number; width: number; height: number }).x + 10, (box as { x: number; y: number; width: number; height: number }).y + 10);
  await page.mouse.down();
  await page.waitForTimeout(120);
  expect(await newBtn.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect((await animOf(page, ".qr-dialog.form-dialog")).animationName).toBe("none");
  expect((await animOf(page, ".qr-overlay.form-overlay")).animationName).toBe("none");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("guest light+dark: card entrance animates and partial drag still does not POST", async ({ page }) => {
  let attempts = 0;
  for (const scheme of ["light", "dark"] as const) {
    attempts = 0;
    await page.setViewportSize({ width: 390, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
    await mockGuestAccess(page);
    await page.route("**/api/giltza/open", async (route) => {
      attempts++;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, verified: true, verification: "verified" }) });
    });
    await page.goto(`/guest/${SLUG}`);
    await expect(page.getByText("Front door")).toBeVisible();
    const card = await animOf(page, ".guest-card");
    expect(card.animationName, `${scheme} guest-card animation`).toBe("rise");
    expect(card.animationDuration).toBe("0.5s");

    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("slider")).toBeVisible();
    const knob = page.getByRole("slider");
    const knobBox = await knob.boundingBox();
    const trackBox = await page.locator(".slide-track").boundingBox();
    if (!knobBox || !trackBox) throw new Error("slider geometry unavailable");
    const midY = knobBox.y + knobBox.height / 2;
    await page.mouse.move(knobBox.x + knobBox.width / 2, midY);
    await page.mouse.down();
    await page.mouse.move(trackBox.x + trackBox.width * 0.4, midY, { steps: 12 });
    await page.mouse.up();
    await expect(page.getByRole("slider")).toBeVisible();
    expect(attempts).toBe(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("guest reduced-motion: card entrance is none yet keyboard End still posts once", async ({ page }) => {
  let attempts = 0;
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await mockGuestAccess(page);
  await page.route("**/api/giltza/open", async (route) => {
    attempts++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, verified: true, verification: "verified" }) });
  });
  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  expect((await animOf(page, ".guest-card")).animationName).toBe("none");

  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("slider")).toBeVisible();
  await page.keyboard.press("End");
  await expect.poll(() => attempts).toBe(1);
  await expect(page.getByText("Front door is open.")).toBeVisible();
});
