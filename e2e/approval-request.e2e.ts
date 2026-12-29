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

async function mockSecurityConsole(page: Page, automationSync: Record<string, unknown>) {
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
      if (route.request().method() === "POST") {
        return json({ error: "The configured Home Assistant token is not allowed to create automations", code: "ha_token_cannot_create_automation" }, 403);
      }
      return json({
        automationId: "giltza_open_approvals",
        exists: false,
        managed: false,
        haReachable: true,
        callbackSecretSet: false,
        automationSync,
      });
    }
    return json({});
  });
}

test("console automation: failed save-sync shows warning + manual link + retry only inside it, and no create button", async ({ page }) => {
  await mockSecurityConsole(page, {
    status: "failed",
    automationId: "giltza_open_approvals",
    code: "ha_token_cannot_create_automation",
    warning: true,
  });

  await page.goto("/", { waitUntil: "networkidle" });
  // Navigate to the Security view (sidebar nav button).
  await page.getByRole("button", { name: "Security" }).first().click();

  await expect(page.getByText(/Home Assistant token must be allowed to create automations/)).toBeVisible();
  const manualLink = page.getByRole("link", { name: "Manual instructions" }).first();
  await expect(manualLink).toBeVisible();
  await expect(manualLink).toHaveAttribute("href", /DOCS\.md#approval-requests$/);
  await expect(manualLink).toHaveAttribute("target", "_blank");
  // No normal-path create button anywhere; retry lives only in the warning.
  await expect(page.getByRole("button", { name: /Create automation in Home Assistant/ })).toHaveCount(0);
  const retry = page.getByRole("button", { name: /Retry automation creation/ });
  await expect(retry).toBeVisible();
  await expect(page.getByRole("button", { name: /Copy automation/ })).toBeVisible();

  await retry.click();
  // The retry error renders its localized coded message inside the warning.
  await expect(page.getByText(/cannot create automations: use an administrator token/)).toBeVisible();
});

test("console automation: successful/unchanged sync shows no warning, no manual link, no create button", async ({ page }) => {
  await mockSecurityConsole(page, {
    status: "unchanged",
    automationId: "giltza_open_approvals",
    warning: false,
  });

  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Security" }).first().click();

  await expect(page.getByRole("button", { name: /Create automation in Home Assistant/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Retry automation creation/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Copy automation/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Manual instructions" })).toHaveCount(0);
  await expect(page.getByText(/Home Assistant token must be allowed to create automations/)).toHaveCount(0);
  await expect(page.getByText(/could not create the Home Assistant automation automatically/)).toHaveCount(0);
});

test("access modal: multiple notification devices selectable, saved, and still selected on reopen", async ({ page }) => {
  const door = { id: 1, name: "Front door", entity_id: "lock.front_door", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 0 };
  let storedGuest: Record<string, unknown> | null = null;
  const createBodies: Array<Record<string, unknown>> = [];

  await page.route("**/api/giltza/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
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
    if (p.endsWith("/approval/ha-automation")) {
      return json({
        automationId: "giltza_open_approvals",
        exists: true,
        managed: true,
        haReachable: true,
        callbackSecretSet: true,
        automationSync: { status: "unchanged", automationId: "giltza_open_approvals", warning: false },
      });
    }
    if (p.endsWith("/notify-services")) {
      return json({
        services: [
          { domain: "notify", service: "mobile_app_phone", mobileApp: true },
          { domain: "notify", service: "mobile_app_tablet", mobileApp: true },
          { domain: "notify", service: "persistent_notification", mobileApp: false },
        ],
        defaultService: "notify/persistent_notification",
        haReachable: true,
      });
    }
    if (p.includes("/guests/") && p.endsWith("/devices")) return json({ count: 0, firstBoundAt: null, devices: [], credentials: [] });
    if (method === "POST" && p.endsWith("/guests")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      createBodies.push(body);
      storedGuest = {
        slug: "multi-notify-guest",
        name: body.name,
        relation: body.relation ?? "Visita",
        expiresAt: null,
        expiresLabel: "",
        expiryPreset: body.expiryPreset ?? "permanent",
        schedule: null,
        active: 1,
        valid: true,
        accessStatus: "vigente",
        allowMultiDevice: 0,
        requirePasskey: false,
        requirePasskeyToOpen: false,
        requireApproval: body.requireApproval === true,
        approvalNotifyServices: body.approvalNotifyServices ?? [],
        approvalNotifyService: (body.approvalNotifyServices as string[] | undefined)?.[0] ?? null,
        hasPassword: false,
        geoLat: null,
        geoLng: null,
        geoRadiusM: null,
        hasGeo: false,
        deviceCount: 0,
        createdAt: "",
        entities: [{ id: 1, name: "Front door", entityId: "lock.front_door", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
      };
      return json({ ...storedGuest, approvalAutomation: { status: "unchanged", automationId: "giltza_open_approvals", warning: false } }, 201);
    }
    if (method === "PUT" && p.includes("/guests/")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      if (storedGuest) {
        storedGuest.approvalNotifyServices = body.approvalNotifyServices ?? [];
        storedGuest.approvalNotifyService = (body.approvalNotifyServices as string[] | undefined)?.[0] ?? null;
        storedGuest.requireApproval = body.requireApproval === true;
      }
      return json({ ...(storedGuest ?? {}), approvalAutomation: { status: "unchanged", automationId: "giltza_open_approvals", warning: false } });
    }
    if (p.endsWith("/devices")) return json([door]);
    if (p.endsWith("/guests")) return json(storedGuest ? [storedGuest] : []);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({
        haConnected: true, haVersion: "2026.1", appVersion: "2.38.0", externalUrl: "",
        counts: { guests: storedGuest ? 1 : 0, activeGuests: storedGuest ? 1 : 0, devices: 1, todayAccesses: 0 },
      });
    }
    if (p.endsWith("/security/rate-limits")) return json({ limiters: [] });
    if (p.endsWith("/open-requests")) return json({ requests: [] });
    return json({});
  });

  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.locator("#guest-name-input").fill("Multi Phone Guest");

  // Approval ON: checkbox list with the global default pre-checked.
  await page.getByRole("switch", { name: "Request opening from the administrator" }).click();
  const phone = page.getByLabel("notify/mobile_app_phone");
  const tablet = page.getByLabel("notify/mobile_app_tablet");
  const persistent = page.getByLabel("notify/persistent_notification");
  await expect(phone).toBeVisible();
  await expect(persistent).toBeChecked();
  await expect(page.locator(".approval-notify-count")).toContainText("1 selected (max 10)");
  // Automation is created automatically on save: no create button in the normal path.
  await expect(page.getByRole("button", { name: /Create automation in Home Assistant/ })).toHaveCount(0);

  // Select the two phones; drop the pre-checked default.
  await phone.check();
  await tablet.check();
  await persistent.uncheck();
  await expect(page.locator(".approval-notify-count")).toContainText("2 selected (max 10)");

  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect.poll(() => createBodies.length).toBe(1);
  expect([...(createBodies[0]!.approvalNotifyServices as string[])].sort()).toEqual([
    "notify/mobile_app_phone",
    "notify/mobile_app_tablet",
  ]);

  // The bind-wait overlay returns to the editor (edit mode) with the form intact.
  await expect(page.getByText("Waiting for the first device…")).toBeVisible();
  await page.locator(".qr-overlay").getByRole("button", { name: "Back" }).click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(phone).toBeChecked();
  await expect(tablet).toBeChecked();

  // Close (discard) and reopen the saved access in edit mode.
  await page.locator(".form-dialog .form-footer .form-cancel-button").click();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.locator(".form-dialog")).toHaveCount(0);
  await page.locator(".nav-item", { hasText: "Access" }).first().click();
  await page.getByRole("button", { name: /Edit access for Multi Phone Guest/ }).click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Request opening from the administrator" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("notify/mobile_app_phone")).toBeChecked();
  await expect(page.getByLabel("notify/mobile_app_tablet")).toBeChecked();
  await expect(page.getByLabel("notify/persistent_notification")).not.toBeChecked();
  await expect(page.locator(".approval-notify-count")).toContainText("2 selected (max 10)");
  await expect(page.getByRole("button", { name: /Create automation in Home Assistant/ })).toHaveCount(0);
});

// ── Save-time automation sync failure: modal stays open with copy ─────────

interface ModalSyncMock {
  setSyncOk: (ok: boolean) => void;
  createBodies: () => Array<Record<string, unknown>>;
  putBodies: () => Array<Record<string, unknown>>;
  stored: () => Record<string, unknown> | null;
}

async function mockModalSyncConsole(
  page: Page,
  opts: { preloadGuest?: Record<string, unknown> | null },
): Promise<ModalSyncMock> {
  const door = { id: 1, name: "Front door", entity_id: "lock.front_door", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 0 };
  let syncOk = false;
  let storedGuest: Record<string, unknown> | null = opts.preloadGuest ?? null;
  const creates: Array<Record<string, unknown>> = [];
  const puts: Array<Record<string, unknown>> = [];
  const failedSync = { status: "failed", automationId: "giltza_open_approvals", code: "ha_token_cannot_create_automation", warning: true };
  const okSync = { status: "unchanged", automationId: "giltza_open_approvals", warning: false };

  await page.route("**/api/giltza/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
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
    if (p.endsWith("/approval/ha-automation")) {
      if (method === "POST") {
        if (!syncOk) return json({ error: "The configured Home Assistant token is not allowed to create automations", code: "ha_token_cannot_create_automation" }, 403);
        return json({ automationId: "giltza_open_approvals", created: true, updated: false }, 201);
      }
      return json({
        automationId: "giltza_open_approvals",
        exists: syncOk,
        managed: syncOk,
        haReachable: true,
        callbackSecretSet: syncOk,
        automationSync: syncOk ? okSync : failedSync,
      });
    }
    if (p.endsWith("/notify-services")) {
      return json({
        services: [{ domain: "notify", service: "mobile_app_phone", mobileApp: true }],
        defaultService: "notify/mobile_app_phone",
        haReachable: true,
      });
    }
    if (p.includes("/guests/") && p.endsWith("/devices")) return json({ count: 0, firstBoundAt: null, devices: [], credentials: [] });
    if (method === "POST" && p.endsWith("/guests")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      creates.push(body);
      storedGuest = {
        slug: "modal-sync-guest",
        name: body.name,
        relation: body.relation ?? "Visita",
        expiresAt: null,
        expiresLabel: "",
        expiryPreset: body.expiryPreset ?? "permanent",
        schedule: null,
        active: 1,
        valid: true,
        accessStatus: "vigente",
        allowMultiDevice: 0,
        requirePasskey: false,
        requirePasskeyToOpen: false,
        requireApproval: body.requireApproval === true,
        approvalNotifyServices: body.approvalNotifyServices ?? [],
        approvalNotifyService: (body.approvalNotifyServices as string[] | undefined)?.[0] ?? null,
        hasPassword: false,
        geoLat: null,
        geoLng: null,
        geoRadiusM: null,
        hasGeo: false,
        deviceCount: 0,
        createdAt: "",
        entities: [{ id: 1, name: "Front door", entityId: "lock.front_door", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
      };
      return json({ ...storedGuest, approvalAutomation: syncOk ? okSync : failedSync }, 201);
    }
    if (method === "PUT" && p.includes("/guests/")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(body);
      if (storedGuest) {
        storedGuest.name = body.name ?? storedGuest.name;
        storedGuest.requireApproval = body.requireApproval === true;
        storedGuest.approvalNotifyServices = body.approvalNotifyServices ?? [];
        storedGuest.approvalNotifyService = (body.approvalNotifyServices as string[] | undefined)?.[0] ?? null;
      }
      return json({ ...(storedGuest ?? {}), approvalAutomation: syncOk ? okSync : failedSync });
    }
    if (p.endsWith("/devices")) return json([door]);
    if (p.endsWith("/guests")) return json(storedGuest ? [storedGuest] : []);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({
        haConnected: true, haVersion: "2026.1", appVersion: "2.38.0", externalUrl: "",
        counts: { guests: storedGuest ? 1 : 0, activeGuests: storedGuest ? 1 : 0, devices: 1, todayAccesses: 0 },
      });
    }
    if (p.endsWith("/security/rate-limits")) return json({ limiters: [] });
    if (p.endsWith("/open-requests")) return json({ requests: [] });
    return json({});
  });
  return {
    setSyncOk: (ok) => {
      syncOk = ok;
    },
    createBodies: () => creates,
    putBodies: () => puts,
    stored: () => storedGuest,
  };
}

async function stubClipboardCapture(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let copied = "";
    Object.defineProperty(window, "__copiedAutomationYaml", { get: () => copied, configurable: true });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (t: string) => {
          copied = t;
        },
      },
    });
  });
}

test("access modal: failed automation sync on create keeps modal open with warning, saved notice, copy and retry; retry success clears it", async ({ page }) => {
  const mock = await mockModalSyncConsole(page, {});
  await stubClipboardCapture(page);

  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.locator("#guest-name-input").fill("Modal Sync Guest");
  await page.getByRole("switch", { name: "Request opening from the administrator" }).click();
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect.poll(() => mock.createBodies().length).toBe(1);

  // The guest IS persisted, but the modal stays open (no bind-wait sweep).
  expect(mock.stored()).toMatchObject({ name: "Modal Sync Guest", requireApproval: true });
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.getByText("Waiting for the first device…")).toHaveCount(0);
  const dialog = page.locator(".form-dialog");
  const alert = dialog.locator("[role='alert']", { hasText: "already saved in Giltza" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/Home Assistant token must be allowed to create automations/);
  await expect(alert.getByRole("link", { name: "Manual instructions" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry automation creation/ })).toBeVisible();
  const copyButton = page.getByRole("button", { name: /Copy automation/ });
  await expect(copyButton).toBeVisible();

  // Copy yields the manual bundle: a configuration.yaml rest_command block
  // (with the !secret header) plus an automations.yaml block that calls the
  // rest_command actions and carries NO !secret / http_request / credential.
  await copyButton.click();
  await expect.poll(async () => page.evaluate(() => (window as unknown as { __copiedAutomationYaml: string }).__copiedAutomationYaml)).toContain("giltza_open_approvals");
  const copied = await page.evaluate(() => (window as unknown as { __copiedAutomationYaml: string }).__copiedAutomationYaml);
  expect(copied).toContain("!secret giltza_approval_auth");
  expect(copied).toContain("{{ trigger.event.data.tag }}");
  expect(copied).toContain("/api/giltza/open-requests/");
  expect(copied).toContain("giltza_approve_open");
  expect(copied).toContain("giltza_deny_open");
  expect(copied).toContain("rest_command.giltza_approve_open");
  expect(copied).toContain("rest_command.giltza_deny_open");
  expect(copied).not.toContain("http_request");
  expect(copied).not.toContain("Bearer gz_");
  const automationBlock = copied.slice(copied.indexOf('- id: "giltza_open_approvals"'));
  expect(automationBlock).not.toContain("!secret");
  expect(automationBlock).not.toContain("http_request");
  await expect(page.getByText(/Automation YAML copied/)).toBeVisible();

  // Retry with HA "fixed": warning clears inline, success notice shows,
  // and the modal stays open for the user to close (chosen behaviour).
  mock.setSyncOk(true);
  await page.getByRole("button", { name: /Retry automation creation/ }).click();
  await expect(dialog.locator("[role='alert']", { hasText: "already saved in Giltza" })).toHaveCount(0);
  await expect(page.getByText(/Automation created in Home Assistant/)).toBeVisible();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: /Copy automation/ })).toHaveCount(0);

  // Closing manually afterwards works without a discard prompt (saved).
  await dialog.locator(".form-footer .form-cancel-button").click();
  await expect(page.locator(".form-dialog")).toHaveCount(0);
});

test("access modal: reopening an approval access with failed sync shows warning + copy; failed edit save keeps modal open", async ({ page }) => {
  const preload: Record<string, unknown> = {
    slug: "modal-sync-guest",
    name: "Stored Guest",
    relation: "Visita",
    expiresAt: null,
    expiresLabel: "",
    expiryPreset: "permanent",
    schedule: null,
    active: 1,
    valid: true,
    accessStatus: "vigente",
    allowMultiDevice: 0,
    requirePasskey: false,
    requirePasskeyToOpen: false,
    requireApproval: true,
    approvalNotifyServices: ["notify/mobile_app_phone"],
    approvalNotifyService: "notify/mobile_app_phone",
    hasPassword: false,
    geoLat: null,
    geoLng: null,
    geoRadiusM: null,
    hasGeo: false,
    deviceCount: 0,
    createdAt: "",
    entities: [{ id: 1, name: "Front door", entityId: "lock.front_door", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  };
  const mock = await mockModalSyncConsole(page, { preloadGuest: preload });
  await stubClipboardCapture(page);

  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".nav-item", { hasText: "Access" }).first().click();
  await page.getByRole("button", { name: /Edit access for Stored Guest/ }).click();
  await expect(page.locator(".form-dialog")).toBeVisible();

  // Reopen (persisted failed sync): same warning + retry + copy, pre-save.
  const dialog = page.locator(".form-dialog");
  await expect(dialog.locator("[role='alert']", { hasText: "already saved in Giltza" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Copy automation/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry automation creation/ })).toBeVisible();

  // Edit save with the sync still failing: modal stays open on the warning.
  await page.locator("#guest-name-input").fill("Stored Guest Edited");
  await dialog.locator(".form-footer .primary-button").click();
  await expect.poll(() => mock.putBodies().length).toBe(1);
  expect(mock.stored()).toMatchObject({ name: "Stored Guest Edited" });
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(dialog.locator("[role='alert']", { hasText: "already saved in Giltza" })).toBeVisible();

  // Retry after the mock flips to success clears the warning inline.
  mock.setSyncOk(true);
  await page.getByRole("button", { name: /Retry automation creation/ }).click();
  await expect(dialog.locator("[role='alert']", { hasText: "already saved in Giltza" })).toHaveCount(0);
  await expect(page.locator(".form-dialog")).toBeVisible();
});

test("console automation: clipboard denial in the Security warning shows the YAML in a readonly fallback textarea", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
  });
  await mockSecurityConsole(page, {
    status: "failed",
    automationId: "giltza_open_approvals",
    code: "ha_token_cannot_create_automation",
    warning: true,
  });

  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Security" }).first().click();
  await page.getByRole("button", { name: /Copy automation/ }).click();

  await expect(page.getByText(/Clipboard access was denied/)).toBeVisible();
  const fallback = page.locator("textarea[data-automation-yaml-fallback]");
  await expect(fallback).toBeVisible();
  const value = await fallback.inputValue();
  expect(value).toContain("giltza_open_approvals");
  expect(value).toContain("!secret giltza_approval_auth");
  expect(value).not.toContain("Bearer gz_");
  expect(value).toContain("configuration.yaml");
  expect(value).toContain("rest_command.giltza_approve_open");
  expect(value).toContain("rest_command.giltza_deny_open");
  expect(value).not.toContain("http_request");
});

// ── Guest sending/pending clarity + dedicated Opening requests screen ──────

async function setupGatedGuestApproval(
  page: Page,
  gate: Promise<void>,
  outcome: () => string,
): Promise<void> {
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await page.route("**/api/giltza/open-requests", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [] }) });
      return;
    }
    await gate;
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
        : { id: 7, status, expiresAt: new Date(Date.now() + 300_000).toISOString(), decidedAt: null, result: null };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.route("**/api/giltza/open", async (route) => {
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "no", code: "approval_required" }) });
  });
}

async function slideGuestToRequest(page: Page): Promise<void> {
  await page.getByRole("button", { name: /Request access/ }).click();
  await expect(page.getByRole("slider")).toBeVisible();
  await page.keyboard.press("End");
}

test("guest approval: sending phase (spinner + sending label), then pending knob pinned at far end with flipping hourglass, reload resumes, approve completes", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let outcome = "pending";
  await setupGatedGuestApproval(page, gate, () => outcome);

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await slideGuestToRequest(page);

  // Phase 1 — sending: spinner on the knob, sending track label (never the
  // direct-open wording), knob announces sending, still aria-busy.
  const knob = page.getByRole("slider");
  await expect(page.getByText("Sending request…")).toBeVisible();
  await expect(page.getByText("Opening…")).toHaveCount(0);
  await expect(page.locator(".slide-spinner")).toBeVisible();
  await expect(knob).toHaveAttribute("aria-busy", "true");
  await expect(knob).toHaveAttribute("aria-valuetext", /Sending request/);

  // Phase 2 — waiting for approval: knob pinned at the far end, hourglass
  // flipping, disabled + not busy, waiting announced, no idle arm button.
  release();
  await expect(page.getByText("Request sent. Waiting for the administrator to approve.")).toBeVisible();
  await expect(page.locator(".pending-hourglass")).toBeVisible();
  await expect(page.locator(".slide-spinner")).toHaveCount(0);
  await expect(knob).toHaveAttribute("aria-busy", "false");
  await expect(knob).toHaveAttribute("aria-disabled", "true");
  await expect(knob).toHaveAttribute("tabindex", "-1");
  await expect(knob).toHaveAttribute("aria-valuetext", "Waiting for approval…");
  await expect(page.getByRole("button", { name: /Request access/ })).toHaveCount(0);
  // The knob settles at the far end once its slide transition finishes.
  await expect.poll(async () => {
    const knobBox = await knob.boundingBox();
    const trackBox = await page.locator(".slide-track").first().boundingBox();
    if (!knobBox || !trackBox) return 9999;
    return Math.abs((knobBox.x + knobBox.width) - (trackBox.x + trackBox.width));
  }, { timeout: 5_000 }).toBeLessThanOrEqual(8);
  // The hourglass actually flips (transform changes across the 3s cycle).
  const transforms = new Set<string>();
  await expect.poll(async () => {
    const transform = await page.locator(".pending-hourglass").evaluate((el) => getComputedStyle(el).transform);
    transforms.add(transform);
    return transforms.size;
  }, { timeout: 7_000 }).toBeGreaterThan(1);
  const animName = await page.locator(".pending-hourglass").evaluate((el) => getComputedStyle(el).animationName);
  expect(animName).toBe("giltza-hourglass-flip");

  // Reload: the same pending end-state resumes from localStorage.
  await page.reload();
  await expect(page.getByText("Request sent. Waiting for the administrator to approve.")).toBeVisible();
  await expect(page.locator(".pending-hourglass")).toBeVisible();
  await expect(page.getByRole("slider")).toHaveAttribute("aria-valuetext", "Waiting for approval…");

  // Approval completes into the usual success mode.
  outcome = "approved";
  await expect(page.getByText("Front door is open.")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".pending-hourglass")).toHaveCount(0);
});

test("guest approval pending hourglass: reduced motion disables the flip animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await setupGatedGuestApproval(page, gate, () => "pending");

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await slideGuestToRequest(page);
  release();
  await expect(page.locator(".pending-hourglass")).toBeVisible();
  const animName = await page.locator(".pending-hourglass").evaluate((el) => getComputedStyle(el).animationName);
  expect(animName).toBe("none");
});

interface MockRequestRow {
  id: number;
  guestSlug: string;
  guestName: string;
  entityId: string;
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
}

async function mockConsoleWithRequests(page: Page, rows: MockRequestRow[]) {
  const decisions: Array<{ id: number; verb: string }> = [];
  await page.route("**/api/giltza/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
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
    if (p.endsWith("/approval/ha-automation")) {
      return json({
        automationId: "giltza_open_approvals",
        exists: true,
        managed: true,
        haReachable: true,
        callbackSecretSet: true,
        automationSync: { status: "unchanged", automationId: "giltza_open_approvals", warning: false },
      });
    }
    if (p.endsWith("/open-requests")) return json({ requests: rows });
    const decide = /\/open-requests\/(\d+)\/(approve|deny)$/.exec(p);
    if (decide && method === "POST") {
      decisions.push({ id: Number(decide[1]), verb: decide[2]! });
      const idx = rows.findIndex((r) => r.id === Number(decide[1]));
      if (idx >= 0) rows.splice(idx, 1);
      return json({ id: Number(decide[1]), status: decide[2] === "approve" ? "approved" : "denied" });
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
    if (p.endsWith("/notify-services")) {
      return json({ services: [{ domain: "notify", service: "mobile_app_phone", mobileApp: true }], defaultService: "notify/mobile_app_phone", haReachable: true });
    }
    return json({});
  });
  return { decisions, rows };
}

const sampleRequests = (): MockRequestRow[] => [
  {
    id: 7, guestSlug: "guest-uno", guestName: "Guest One", entityId: "lock.front_door",
    deviceLabel: "Móvil Uno", createdAt: "2026-12-29 10:00:00",
    expiresAt: new Date(Date.now() + 240_000).toISOString().replace("T", " ").slice(0, 19),
  },
  {
    id: 8, guestSlug: "guest-dos", guestName: "Guest Two", entityId: "lock.front_door",
    deviceLabel: "Móvil Dos", createdAt: "2026-12-29 10:01:00",
    expiresAt: new Date(Date.now() + 180_000).toISOString().replace("T", " ").slice(0, 19),
  },
];

test("Opening requests screen: badge count, focus/tab into actions, deny + approve, empty state; Security no longer lists requests", async ({ page }) => {
  const { decisions } = await mockConsoleWithRequests(page, sampleRequests());

  await page.goto("/", { waitUntil: "networkidle" });
  // Badge loads with the console (pending count on the nav item).
  const navItem = page.getByRole("button", { name: /Opening requests/ });
  await expect(navItem).toContainText("2");

  await navItem.click();
  await expect(page.getByRole("heading", { name: "Opening requests", exact: true })).toBeVisible();
  await expect(page.getByText(/Guest One/)).toBeVisible();
  await expect(page.getByText(/Guest Two/)).toBeVisible();
  await expect(page.getByText(/Expires in \d+:\d{2}/).first()).toBeVisible();
  // Focus stays on the nav button after activating it (consistent with
  // every other view); tabbing from there walks sidebar -> header ->
  // Refresh -> first Approve, which is the first decision action.
  await expect(navItem).toBeFocused();
  let reachedApprove = false;
  for (let i = 0; i < 40 && !reachedApprove; i++) {
    await page.keyboard.press("Tab");
    const activeText = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
    if (activeText === "Approve") reachedApprove = true;
  }
  expect(reachedApprove).toBe(true);

  // The requests list no longer lives in Security.
  await page.getByRole("button", { name: "Security" }).first().click();
  await expect(page.getByText("Pending opening requests")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // Back on the dedicated screen: deny the first, approve the second.
  await navItem.click();
  await expect(page.getByText(/Guest One/)).toBeVisible();
  await page.getByRole("button", { name: "Deny" }).first().click();
  await expect.poll(() => decisions).toEqual([{ id: 7, verb: "deny" }]);
  await expect(page.getByText(/Guest One/)).toHaveCount(0);
  await expect(navItem).toContainText("1");

  await page.getByRole("button", { name: "Approve" }).first().click();
  await expect.poll(() => decisions).toEqual([
    { id: 7, verb: "deny" },
    { id: 8, verb: "approve" },
  ]);
  await expect(page.getByText("No pending requests.")).toBeVisible();
  await expect(navItem.locator(".nav-count")).toHaveCount(0);
});

test("Opening requests screen on mobile 390px: drawer item navigates and closes the drawer", async ({ page }) => {
  await mockConsoleWithRequests(page, sampleRequests());
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("mobile-drawer-toggle").click();
  const drawerItem = page.locator("#mobile-drawer").getByRole("button", { name: /Opening requests/ });
  await expect(drawerItem).toBeVisible();
  await drawerItem.click();

  await expect(page.locator("#mobile-drawer")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Opening requests", exact: true })).toBeVisible();
  await expect(page.getByText(/Guest One/)).toBeVisible();
});
