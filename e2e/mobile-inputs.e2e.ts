import { test, expect, type Page } from "@playwright/test";

/**
 * iOS Safari focus-zoom regression (owner report 2026-12-25): Safari zooms
 * automatically when a text field with computed font-size < 16px receives
 * focus. Every visible focusable field (input/select/textarea/search) must
 * compute >= 16px at mobile widths (<=700px), with no horizontal overflow;
 * desktop sizes stay on the approved A02 scale. All /api/giltza/** traffic
 * is mocked via page.route — no DB seeded, Home Assistant never touched,
 * and map tiles / geo search are aborted so the geo section opens offline.
 * Pre-fix these assertions fail everywhere: fields computed 11-13px.
 */

const DEVICES = [
  { id: 1, name: "Front door", entity_id: "lock.front_door", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 1 },
];

const GUESTS = [
  {
    slug: "maria", name: "Maria Test", relation: "family", expiresAt: null, expiresLabel: "", expiryPreset: "permanent",
    schedule: null, active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 1, name: "Front door", entityId: "lock.front_door", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  },
];

const ACTIVITY = [
  {
    id: 1, entityId: "lock.front_door", doorName: "Front door", success: true, guestSlug: "maria", guestName: "Maria Test",
    errorCode: null, deviceLabel: "iPhone", label: "Maria opened the door", createdAt: "2026-12-25T10:00:00.000Z",
  },
];

async function mockAdmin(page: Page): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "" } });
    }
    if (p.endsWith("/devices/discover")) return json({ candidates: [], total: 0, domainCounts: {} });
    if (p.endsWith("/devices")) return json(DEVICES);
    if (p.endsWith("/guests")) return json(GUESTS);
    if (p.endsWith("/activity")) {
      if (url.searchParams.get("format") === "csv") {
        return route.fulfill({ status: 200, contentType: "text/csv", body: "id,label\r\n1,x\r\n" });
      }
      return json(ACTIVITY);
    }
    if (p.endsWith("/status")) {
      return json({ haConnected: false, haVersion: null, appVersion: "2.21.0", externalUrl: null, counts: { guests: 1, activeGuests: 1, devices: 1, todayAccesses: 1 } });
    }
    return json({});
  });
}

interface FieldFont {
  desc: string;
  fontSize: number;
}

/** Computed font-size of every visible input/select/textarea matching the
 *  scope selector (default: whole document). Hidden template branches
 *  (display:none / zero box) are excluded, as real users never see them. */
async function visibleFieldFonts(page: Page, scope = "input, select, textarea"): Promise<FieldFont[]> {
  return page.evaluate((sel) => {
    const out: { desc: string; fontSize: number }[] = [];
    for (const el of document.querySelectorAll(sel)) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === "none" || cs.visibility === "hidden" || r.width === 0 || r.height === 0) continue;
      const type = el.getAttribute("type") ?? "";
      out.push({
        desc: `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${type ? `[type=${type}]` : ""}`,
        fontSize: parseFloat(cs.fontSize),
      });
    }
    return out;
  }, scope);
}

async function expectAllFieldsAtLeast16(page: Page, scope: string, where: string): Promise<FieldFont[]> {
  const fields = await visibleFieldFonts(page, scope);
  expect(fields.length, `${where}: fields found`).toBeGreaterThan(0);
  for (const f of fields) {
    expect(f.fontSize, `${where}: ${f.desc} computed font-size`).toBeGreaterThanOrEqual(16);
  }
  return fields;
}

async function hOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("Invitado 390: la contraseña multi computa 16px (sin zoom de iOS al enfocar) y escritorio conserva 13px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        guestName: "Test Guest",
        entities: [
          { name: "Front door", entity_id: "lock.front_door", domain: "lock", service: "unlock", state: "locked", maxUses: null, uses: 0, remaining: null, resetPolicy: null },
        ],
        expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
        valid: true, active: true, linkable: true, deviceRegistered: false, needsPassword: true, hasGeo: false, geoRadiusM: null,
      }),
    });
  });
  await page.goto("/guest/e2e-guest", { waitUntil: "networkidle" });
  const pw = page.locator(".guest-pw-field input");
  await expect(pw).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".guest-pw-field input", "guest-multi 390");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  // The fix is scoped to <=700px: desktop keeps the approved 13px.
  await page.setViewportSize({ width: 1280, height: 950 });
  const desktopFont = await pw.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(desktopFont).toBe(13);
});

test("Formulario admin 390/320: todos los campos visibles computan >=16px, sin overflow, campo enfocado visible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  // Offline geo: abort map tiles/styles and the Photon search endpoint.
  await page.route("**tiles.basemaps.cartocdn.com/**", (route) => route.abort());
  await page.route("**demotiles.maplibre.org/**", (route) => route.abort());
  await page.route("**photon.komoot.io/**", (route) => route.abort());
  await mockAdmin(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Access" }).click();
  await expect(page.locator(".person-row").first()).toBeVisible();

  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator("#guest-name-input")).toBeVisible();
  // Expiry "custom" reveals the schedule section; then expand every
  // advanced section (schedule, limits, multi-password, geo).
  await page.locator(".form-dialog [data-slot='toggle-group']").nth(1).locator("button").last().click();
  // Device, multi-device and geo checkboxes reveal their dependent fields
  // (limit + reset, both passwords, geo search + lat/lng/radius).
  const frontDoorSwitch = page.getByRole("switch", { name: "Front door" });
  if ((await frontDoorSwitch.getAttribute("aria-checked")) !== "true") await frontDoorSwitch.click();
  await page.getByRole("switch", { name: "Allow other devices with a password" }).click();
  await page.getByRole("switch", { name: "Restrict by location" }).click();
  await page.waitForTimeout(600);
  await expect(page.locator("#guest-geo-radius")).toBeVisible();

  const scope = ".form-dialog input, .form-dialog select, .form-dialog textarea, .table-toolbar .search-box input";
  const fields = await expectAllFieldsAtLeast16(page, scope, "admin-form 390");
  // Sanity: the walk really opened every section (name, relation, expiry,
  // schedule mode + dates/times, device, limit, reset, multi passwords,
  // geo search + lat/lng/radius, toolbar search).
  expect(fields.length).toBeGreaterThanOrEqual(17);
  const descs = fields.map((f) => f.desc).join(" ");
  for (const id of ["guest-name-input", "guest-sch-start-date", "guest-limit-1", "guest-multi-password", "guest-multi-password-confirm", "guest-geo-lat", "guest-geo-lng", "guest-geo-radius"]) {
    expect(descs, `admin-form 390: #${id} present`).toContain(`#${id}`);
  }
  expect(descs, "admin-form 390: selects present").toContain("select");
  expect(descs, "admin-form 390: geo search present").toContain("input[type=search]");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  // With the on-screen keyboard up, the focused field must stay inside the
  // viewport (the dialog scrolls; no zoom pushes it off-screen).
  await page.locator("#guest-geo-radius").focus();
  await page.waitForTimeout(300);
  const box = await page.locator("#guest-geo-radius").boundingBox();
  expect(box).not.toBeNull();
  expect((box as { y: number }).y).toBeGreaterThanOrEqual(0);
  expect((box as { y: number; height: number }).y + (box as { height: number }).height).toBeLessThanOrEqual(900);

  // Same assertions at 320px: fonts hold and nothing overflows sideways.
  await page.setViewportSize({ width: 320, height: 900 });
  await page.waitForTimeout(300);
  await expectAllFieldsAtLeast16(page, scope, "admin-form 320");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});

test("Admin 390: buscadores de Personas/Actividad/Descubrimiento, fechas, ajustes y edición de dispositivo computan >=16px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await mockAdmin(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Access" }).click();
  await expect(page.locator(".person-row").first()).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".table-toolbar .search-box input", "personas-search 390");

  // Activity: search + Desde/Hasta date inputs.
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Activity" }).click();
  await expect(page.locator(".act-filters .act-date input").first()).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".act-filters input", "activity 390");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  // Devices: discovery search, then rename input + payload textarea on edit.
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Devices" }).click();
  await page.locator(".discover-button").click();
  await expect(page.locator(".device-search input")).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".device-search input", "discovery-search 390");
  await page.getByRole("button", { name: "Close search" }).click();
  await expect(page.locator(".discovery-panel")).toBeHidden();
  await page.locator(".device-row .more-action").first().click();
  await expect(page.locator(".device-payload-input")).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".device-name-input, .device-payload-input", "device-edit 390");

  // Settings: public URL + trusted proxies (.login-field inputs).
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Settings" }).click();
  await expect(page.locator("#settings-ext-url")).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".login-field input", "settings 390");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});

test("Login y asistente de setup 390: sus campos computan >=16px en móvil", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const mockAuth = async (setupComplete: boolean, admin: boolean) => {
    await page.route("**/api/giltza/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      const json = (body: unknown, status = 200) =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (p.endsWith("/auth/status")) return json({ admin });
      if (p.endsWith("/setup")) {
        return json(
          setupComplete
            ? { complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "" } }
            : { complete: false, missing: ["haUrl", "haToken"], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "" } },
        );
      }
      if (p.endsWith("/status")) {
        return json({ haConnected: false, haVersion: null, appVersion: "2.21.0", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 } });
      }
      return json({});
    });
  };

  // Setup wizard (.setup-field inputs, scoped component styles): it only
  // shows for a logged-in admin while setup is incomplete.
  await mockAuth(false, true);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".setup-field input").first()).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".setup-field input", "setup-wizard 390");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
  await page.unrouteAll({ behavior: "wait" });

  // Login (.login-field inputs) — the sign-in form lives at `/login`
  // now; unauthenticated `/` is the guest home.
  await mockAuth(true, false);
  await page.goto("/login", { waitUntil: "networkidle" });
  await expect(page.locator(".login-field input").first()).toBeVisible();
  await expectAllFieldsAtLeast16(page, ".login-field input", "login 390");
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});
