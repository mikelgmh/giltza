import { test, expect, type Page } from "@playwright/test";

/**
 * Approval-mode flows (guest request -> approve/deny) and the public
 * approval page reached from a captured notification URI, with every
 * /api/giltza/** request mocked via page.route (no DB seeded, no real
 * HA touched, no HA automation involved).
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

test("guest approval: executing / approved-without-result polls keep waiting (no failed message, pending retained), then the stored result opens", async ({ page }) => {
  // Regression for the approval polling race: the server claims the
  // approval before the HA actuation finishes, so a guest poll in that
  // window sees `executing` (new wire status) or legacy
  // `approved`+result:null. Neither may end polling as failed; only the
  // stored result may.
  let polls = 0;
  let phase: "executing" | "approved-null" | "approved-result" = "executing";
  const future = () => new Date(Date.now() + 300_000).toISOString();
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await page.route("**/api/giltza/open-requests", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [] }) });
      return;
    }
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ id: 7, status: "pending", pollingToken: "e2e-polling-token", expiresAt: future() }),
    });
  });
  await page.route("**/api/giltza/open-requests/7", async (route) => {
    polls++;
    const body =
      phase === "executing"
        ? { id: 7, status: "executing", expiresAt: future(), decidedAt: null, result: null }
        : phase === "approved-null"
          ? { id: 7, status: "approved", expiresAt: future(), decidedAt: null, result: null }
          : { id: 7, status: "approved", expiresAt: future(), decidedAt: null, result: { success: true, verified: true, verification: "verified", code: "ok_verified" } };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.route("**/api/giltza/open", async (route) => {
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "no", code: "approval_required" }) });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await slideToRequest(page);
  await expect(page.getByText(/Waiting for the administrator to approve/)).toBeVisible();

  const pendingKey = `giltza.openRequest.${SLUG}.lock.front_door`;
  const assertStillWaiting = async () => {
    await expect(page.getByText("The request could not be completed.")).toHaveCount(0);
    await expect(page.getByText(/Waiting for the administrator to approve/)).toBeVisible();
    await expect(page.locator(".pending-hourglass")).toBeVisible();
    const stored = await page.evaluate((k) => localStorage.getItem(k), pendingKey);
    expect(stored).toBeTruthy();
    expect(stored).toContain("e2e-polling-token");
  };

  // Poll(s) observed `executing` with no result yet: still waiting.
  await expect.poll(() => polls).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(300);
  await assertStillWaiting();

  // Legacy server shape `approved`+null must behave exactly the same.
  const pollsBeforeLegacy = polls;
  phase = "approved-null";
  await expect.poll(() => polls).toBeGreaterThan(pollsBeforeLegacy);
  await page.waitForTimeout(300);
  await assertStillWaiting();

  // Only the stored result ends polling — as the opened success.
  phase = "approved-result";
  await expect(page.getByText("Front door is open.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("The request could not be completed.")).toHaveCount(0);
});

test("guest approval: executing without result at expiresAt ends expired and clears the pending request", async ({ page }) => {
  // Boundary of the in-progress wait: executing+null polls keep waiting
  // only until expiresAt; the first poll at/after it with still no stored
  // result is terminal (expired) instead of polling forever.
  const past = () => new Date(Date.now() - 1_000).toISOString();
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await page.route("**/api/giltza/open-requests", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [] }) });
      return;
    }
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ id: 7, status: "pending", pollingToken: "e2e-polling-token", expiresAt: past() }),
    });
  });
  await page.route("**/api/giltza/open-requests/7", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: 7, status: "executing", expiresAt: past(), decidedAt: null, result: null }),
    });
  });
  await page.route("**/api/giltza/open", async (route) => {
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "no", code: "approval_required" }) });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await slideToRequest(page);

  await expect(page.getByText(/This request expired without an answer/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("The request could not be completed.")).toHaveCount(0);
  const stored = await page.evaluate(
    (k) => localStorage.getItem(k),
    `giltza.openRequest.${SLUG}.lock.front_door`,
  );
  expect(stored).toBeNull();
  // Slider back to idle (arm button offered again).
  await expect(page.getByRole("button", { name: /Request access/ })).toBeVisible();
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
      return json({ ...storedGuest }, 201);
    }
    if (method === "PUT" && p.includes("/guests/")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      if (storedGuest) {
        storedGuest.approvalNotifyServices = body.approvalNotifyServices ?? [];
        storedGuest.approvalNotifyService = (body.approvalNotifyServices as string[] | undefined)?.[0] ?? null;
        storedGuest.requireApproval = body.requireApproval === true;
      }
      return json({ ...(storedGuest ?? {}) });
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
  await page.locator("#guest-email-input").fill("multi.phone@example.com");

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
  entityName?: string;
  deviceLabel: string;
  ip?: string;
  browser?: string;
  os?: string;
  hasGeo?: boolean;
  geoLat?: number | null;
  geoLng?: number | null;
  geoAccuracy?: number | null;
  distanceM?: number | null;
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
    id: 7, guestSlug: "guest-uno", guestName: "Guest One", entityId: "lock.front_door", entityName: "Front door",
    deviceLabel: "Móvil Uno", ip: "203.0.113.24", browser: "Safari", os: "iOS",
    hasGeo: true, geoLat: 40.4169, geoLng: -3.7035, geoAccuracy: 12, distanceM: 20,
    createdAt: "2026-12-29 10:00:00",
    expiresAt: new Date(Date.now() + 240_000).toISOString().replace("T", " ").slice(0, 19),
  },
  {
    id: 8, guestSlug: "guest-dos", guestName: "Guest Two", entityId: "lock.front_door", entityName: "Front door",
    deviceLabel: "Móvil Dos", ip: "198.51.100.7", browser: "Chrome", os: "Android",
    // Geofencing off on this access: coords in the payload must NOT render
    // a location row or a map (the server also nulls them; belt and braces).
    hasGeo: false, geoLat: 40.42, geoLng: -3.69, geoAccuracy: 30, distanceM: 500,
    createdAt: "2026-12-29 10:01:00",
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
  await expect(page.getByText(/^\d+:\d{2}$/).first()).toBeVisible();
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

  // Request context (prototype "Detalles"): IP + browser always; location
  // only when geofencing is enabled on that access.
  await page.getByRole("button", { name: /Details/ }).first().click();
  await expect(page.getByText("203.0.113.24")).toBeVisible();
  await expect(page.getByText("Safari · iOS")).toBeVisible();
  await expect(page.getByText(/About 20 m from the door/).first()).toBeVisible();
  await page.getByRole("button", { name: /Details/ }).first().click();
  await page.getByRole("button", { name: /Details/ }).nth(1).click();
  await expect(page.getByText("198.51.100.7")).toBeVisible();
  await expect(page.getByText(/About 500 m from the door/)).toHaveCount(0);
  await page.getByRole("button", { name: /Details/ }).nth(1).click();

  // The requests list no longer lives in Security.
  await page.getByRole("button", { name: "Security" }).first().click();
  await expect(page.getByText("Pending opening requests")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // Back on the dedicated screen: deny the first, approve the second.
  // Decisions go through the slider now: tap a half to arm it, then End
  // completes the slide (the prototype keyboard path).
  await navItem.click();
  await expect(page.getByText(/Guest One/)).toBeVisible();
  await page.getByRole("button", { name: "Deny" }).first().click();
  await page.keyboard.press("End");
  await expect.poll(() => decisions).toEqual([{ id: 7, verb: "deny" }]);
  await expect(page.getByText(/Guest One/)).toHaveCount(0);
  await expect(navItem).toContainText("1");

  await page.getByRole("button", { name: "Approve" }).first().click();
  await page.keyboard.press("End");
  await expect.poll(() => decisions).toEqual([
    { id: 7, verb: "deny" },
    { id: 8, verb: "approve" },
  ]);
  await expect(page.getByText("No pending requests.")).toBeVisible();
  await expect(navItem.locator(".nav-count")).toHaveCount(0);
});

test("approval page from captured notification URI: details shown, nothing executes on load, Approve confirm opens once", async ({ page }) => {
  const decisions: Array<{ verb: string; auth: string; service: string }> = [];
  await page.route("**/api/giltza/open-requests/7/approval-info", async (route) => {
    const auth = route.request().headers()["authorization"] ?? "";
    const service = route.request().headers()["x-approval-service"] ?? "";
    if (auth !== "Bearer e2e-device-token" || service !== "notify/mobile_app_phone") {
      await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "Invalid or expired approval link", code: "approval_link_invalid" }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: 7,
        status: "pending",
        guestName: "Page Guest",
        entityId: "lock.front_door",
        entityName: "Front door",
        deviceLabel: "Page Phone",
        requestedAt: "2026-12-29 10:00:00",
        expiresAt: new Date(Date.now() + 240_000).toISOString(),
        expiresAtMs: Date.now() + 240_000,
        approvalService: "notify/mobile_app_phone",
      }),
    });
  });
  await page.route("**/api/giltza/open-requests/7/approve", async (route) => {
    decisions.push({
      verb: "approve",
      auth: route.request().headers()["authorization"] ?? "",
      service: route.request().headers()["x-approval-service"] ?? "",
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id: 7, status: "approved", decidedBy: "approval_link", decidedVia: "notify/mobile_app_phone", result: { success: true, verified: true, verification: "verified", code: "ok_verified" } }),
    });
  });
  await page.route("**/api/giltza/open-requests/7/deny", async (route) => {
    decisions.push({ verb: "deny", auth: route.request().headers()["authorization"] ?? "", service: route.request().headers()["x-approval-service"] ?? "" });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: 7, status: "denied", decidedBy: "approval_link", decidedVia: "notify/mobile_app_phone" }) });
  });

  // The exact URI shape captured from a mobile_app notification.
  await page.goto("/approval/7#token=e2e-device-token&intent=approve&device=notify%2Fmobile_app_phone");
  await expect(page.getByText("Page Guest")).toBeVisible();
  await expect(page.getByText("Front door")).toBeVisible();
  await expect(page.getByText("Page Phone")).toBeVisible();
  await expect(page.getByText(/^\d+:\d{2}$/)).toBeVisible();
  await expect(page.locator("meta[name='robots']")).toHaveAttribute("content", "noindex,nofollow");
  // Merely opening the page (or the notification tap) executed nothing.
  expect(decisions).toHaveLength(0);

  // Arm the approve half, then complete the slide with End.
  await page.getByRole("button", { name: "Approve" }).click();
  await page.keyboard.press("End");
  await expect(page.getByText(/Request approved: the door has been opened/)).toBeVisible();
  expect(decisions).toEqual([{ verb: "approve", auth: "Bearer e2e-device-token", service: "notify/mobile_app_phone" }]);
  // Token stripped from the address bar after reading.
  expect(page.url()).not.toContain("#token=");
});

test("approval page from captured URI: Deny intent highlights and Deny confirm denies without approving", async ({ page }) => {
  const decisions: string[] = [];
  await page.route("**/api/giltza/open-requests/8/approval-info", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: 8, status: "pending", guestName: "Deny Guest", entityId: "lock.front_door", entityName: "Front door",
        deviceLabel: null, requestedAt: "2026-12-29 10:00:00",
        expiresAt: new Date(Date.now() + 240_000).toISOString(), expiresAtMs: Date.now() + 240_000,
        approvalService: "notify/mobile_app_tablet",
      }),
    });
  });
  await page.route("**/api/giltza/open-requests/8/approve", async (route) => {
    decisions.push("approve");
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.route("**/api/giltza/open-requests/8/deny", async (route) => {
    decisions.push("deny");
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: 8, status: "denied", decidedBy: "approval_link", decidedVia: "notify/mobile_app_tablet" }) });
  });

  await page.goto("/approval/8#token=e2e-tablet-token&intent=deny&device=notify%2Fmobile_app_tablet");
  await expect(page.getByText("Deny Guest")).toBeVisible();
  expect(decisions).toHaveLength(0);
  await page.getByRole("button", { name: "Deny" }).click();
  await page.keyboard.press("End");
  await expect(page.getByText(/Request denied/)).toBeVisible();
  expect(decisions).toEqual(["deny"]);
});

test("approval page with a wrong token shows only the generic invalid message (no guest/door details)", async ({ page }) => {
  await page.route("**/api/giltza/open-requests/9/approval-info", async (route) => {
    await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "Invalid or expired approval link", code: "approval_link_invalid" }) });
  });
  await page.goto("/approval/9#token=wrong-token-0123456789&intent=approve&device=notify%2Fmobile_app_phone");
  await expect(page.getByText(/approval link is not valid/)).toBeVisible();
  await expect(page.getByText("Front door")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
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
