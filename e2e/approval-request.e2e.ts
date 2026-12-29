import { test, expect, type Page } from "@playwright/test";

/**
 * Approval-mode flows (guest request -> approve/deny) and the console
 * HA-automation creation warning, with every /api/giltza/** request
 * mocked via page.route (no DB seeded, no real HA touched).
 */

const SLUG = "e2e-approval-guest";

function accessPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    guestName: "Test Guest",
    entities: [
      {
        name: "Front door",
        entity_id: "lock.front_door",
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
    requireApproval: true,
    hasGeo: false,
    geoRadiusM: null,
    ...overrides,
  };
}

async function setupGuestApproval(page: Page, outcome: () => string): Promise<{ creates: () => number }> {
  let creates = 0;
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await page.route("**/api/giltza/open-requests", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [] }) });
      return;
    }
    creates++;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        id: 7,
        status: "pending",
        pollingToken: "e2e-polling-token",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }),
    });
  });
  await page.route("**/api/giltza/open-requests/7", async (route) => {
    const status = outcome();
    const body =
      status === "approved"
        ? { id: 7, status, expiresAt: new Date(Date.now() + 300_000).toISOString(), decidedAt: null, result: { success: true, verified: true, verification: "verified", code: "ok_verified" } }
        : status === "denied"
          ? { id: 7, status, expiresAt: new Date(Date.now() + 300_000).toISOString(), decidedAt: null, result: null }
          : { id: 7, status: "pending", expiresAt: new Date(Date.now() + 300_000).toISOString(), decidedAt: null, result: null };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  // A direct /open must never be called in approval mode.
  await page.route("**/api/giltza/open", async (route) => {
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "no", code: "approval_required" }) });
  });
  return { creates: () => creates };
}

async function slideToRequest(page: Page): Promise<void> {
  await page.getByRole("button", { name: /Request access/ }).click();
  await expect(page.getByRole("slider")).toBeVisible();
  await expect(page.getByText("Slide to request")).toBeVisible();
  await page.keyboard.press("End");
}

test("request -> waiting -> approved shows the opened result without calling /open", async ({ page }) => {
  let outcome = "pending";
  const counters = await setupGuestApproval(page, () => outcome);

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await slideToRequest(page);

  await expect.poll(() => counters.creates()).toBe(1);
  await expect(page.getByText(/Waiting for the administrator to approve/)).toBeVisible();

  outcome = "approved";
  await expect(page.getByText("Front door is open.")).toBeVisible({ timeout: 15_000 });
});

test("request -> denied shows the denial message", async ({ page }) => {
  let outcome = "pending";
  await setupGuestApproval(page, () => outcome);

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await slideToRequest(page);
  await expect(page.getByText(/Waiting for the administrator to approve/)).toBeVisible();

  outcome = "denied";
  await expect(page.getByText(/administrator denied this request/)).toBeVisible({ timeout: 15_000 });
});

test("console automation button: 403 from HA shows localized warning and manual link", async ({ page }) => {
  await page.route("**/api/giltza/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      return json({
        complete: true,
        missing: [],
        values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true },
      });
    }
    if (p.endsWith("/devices")) return json([]);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({
        haConnected: true, haVersion: "2026.1", appVersion: "2.38.0", externalUrl: "",
        counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 },
      });
    }
    if (p.endsWith("/security/rate-limits")) return json({ limiters: [] });
    if (p.endsWith("/open-requests")) return json({ requests: [] });
    if (p.endsWith("/notify-services")) {
      return json({ services: [{ domain: "notify", service: "mobile_app_phone", mobileApp: true }], defaultService: "notify/mobile_app_phone", haReachable: true });
    }
    if (p.endsWith("/approval/ha-automation")) {
      return json({ error: "The configured Home Assistant token is not allowed to create automations", code: "ha_token_cannot_create_automation" }, 403);
    }
    return json({});
  });

  await page.goto("/", { waitUntil: "networkidle" });
  // Navigate to the Security view (sidebar nav button).
  await page.getByRole("button", { name: "Security" }).first().click();

  const createButton = page.getByRole("button", { name: /Create automation in Home Assistant/ }).first();
  await expect(createButton).toBeVisible();
  await expect(page.getByText(/Home Assistant token must be allowed to create automations/)).toBeVisible();
  const manualLink = page.getByRole("link", { name: "Manual instructions" }).first();
  await expect(manualLink).toBeVisible();
  await expect(manualLink).toHaveAttribute("href", /DOCS\.md#approval-requests$/);
  await expect(manualLink).toHaveAttribute("target", "_blank");

  await createButton.click();
  await expect(page.getByRole("alert").filter({ hasText: /cannot create automations/ }).first()).toBeVisible();
});
