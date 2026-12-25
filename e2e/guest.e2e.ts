import { test, expect, type Page, type Route } from "@playwright/test";

/**
 * Critical guest-flow cases (D03) with every /api/giltza/** request mocked
 * via page.route: no DB is seeded and Home Assistant is never touched.
 * The last two cases (network-vs-404, focus refetch) are the G01/G02
 * regressions: they failed before those fixes and pass after them.
 */

const SLUG = "e2e-guest";

function accessPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    guestName: "Test Guest",
    entities: [
      {
        name: "Front door",
        entity_id: "lock.front_door",
        // G07 contract: domain/service per entity (never derived client-side).
        domain: "lock",
        service: "unlock",
        state: "locked",
        maxUses: null,
        uses: 0,
        remaining: null,
        resetPolicy: null,
      },
    ],
    expiresAt: null,
    expiresLabel: "",
    expiryPreset: "permanent",
    schedule: null,
    valid: true,
    active: true,
    linkable: true,
    deviceRegistered: true,
    hasGeo: false,
    geoRadiusM: null,
    ...overrides,
  };
}

async function mockAccess(page: Page, respond: (route: Route) => Promise<void> | void): Promise<void> {
  await page.route("**/api/giltza/guests/*/access", respond);
}

async function mockOpen(page: Page, onOpen: () => void): Promise<void> {
  await page.route("**/api/giltza/open", async (route) => {
    onOpen();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, verified: true, verification: "verified" }),
    });
  });
}

async function armSlider(page: Page): Promise<void> {
  // G08: arm-button verb comes from the domain mapper (lock -> Unlock).
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("slider")).toBeVisible();
}

async function dragKnob(page: Page, fractionOfTrack: number): Promise<void> {
  const knob = page.getByRole("slider");
  const knobBox = await knob.boundingBox();
  const trackBox = await page.locator(".slide-track").boundingBox();
  if (!knobBox || !trackBox) throw new Error("slider geometry unavailable");
  const midY = knobBox.y + knobBox.height / 2;
  await page.mouse.move(knobBox.x + knobBox.width / 2, midY);
  await page.mouse.down();
  await page.mouse.move(trackBox.x + trackBox.width * fractionOfTrack, midY, { steps: 12 });
  await page.mouse.up();
}

test("happy slider: drag past 90% posts /open once, confirms, then returns to idle", async ({ page }) => {
  let attempts = 0;
  let opened = false;
  await mockAccess(page, async (route) => {
    const payload = accessPayload({ entities: [{ ...(accessPayload().entities as object[])[0], state: opened ? "unlocked" : "locked" }] });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
  });
  await mockOpen(page, () => {
    attempts++;
    opened = true;
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await armSlider(page);
  await dragKnob(page, 0.97);

  await expect.poll(() => attempts).toBe(1);
  await expect(page.getByText("Front door is open.")).toBeVisible();
  // Opened pause (3 s) ends back at the arm button.
  await expect(page.getByRole("button", { name: "Unlock" })).toBeVisible({ timeout: 10_000 });
});

test("partial drag below the threshold does not POST /open", async ({ page }) => {
  let attempts = 0;
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await mockOpen(page, () => {
    attempts++;
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await armSlider(page);
  await dragKnob(page, 0.4);

  // Released under 90%: knob resets but the slider stays armed, no POST.
  await expect(page.getByRole("slider")).toBeVisible();
  expect(attempts).toBe(0);
});

test("taken guest shows no link button", async ({ page }) => {
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(accessPayload({ linkable: false, deviceRegistered: false })),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Access already linked")).toBeVisible();
  await expect(page.getByRole("button", { name: /link this device/i })).toHaveCount(0);
});

test("geo denied banner disables opening", async ({ page }) => {
  await page.addInitScript(() => {
    // Deterministic permission denial (code 1), no real geolocation.
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (_ok: unknown, err: (e: { code: number }) => void) => err({ code: 1 }),
      },
    });
  });
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(accessPayload({ hasGeo: true, geoRadiusM: 100 })),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText(/could not get your location/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Unlock" })).toBeDisabled();
});

test("network failure offers Retry and is not shown as invalid link; 404 stays invalid link", async ({ page }) => {
  // Network failure first (aborted request)...
  let fail = true;
  await mockAccess(page, async (route) => {
    if (fail) {
      await route.abort("failed");
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Could not load this access")).toBeVisible();
  await expect(page.getByText("Invalid link")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

  // ...then the connection comes back and Retry loads without a page reload.
  fail = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Hi, Test Guest.")).toBeVisible();

  // A real 404 keeps the not-found card (fresh page, no cached state).
  await page.unroute("**/api/giltza/guests/*/access");
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: "Guest not found", code: "guest_not_found" }),
    });
  });
  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Invalid link")).toBeVisible();
});

test("refetch on focus shows the revocation without reloading", async ({ page }) => {
  let revoked = false;
  await mockAccess(page, async (route) => {
    const payload = revoked ? accessPayload({ active: false, valid: false, accessStatus: "revocado" }) : accessPayload();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();

  revoked = true;
  // Auto-refetch is throttled to >=10 s since the initial load (G02).
  await page.waitForTimeout(10_500);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  await expect(page.getByText("This access is no longer available")).toBeVisible();
});
