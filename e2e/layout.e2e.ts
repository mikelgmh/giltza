import { test, expect, type Page } from "@playwright/test";

/**
 * Responsive layout regressions (fix-giltza-responsive-personas) with every
 * /api/giltza/** request mocked via page.route — no DB seeded, Home Assistant
 * never touched. Fixtures deliberately use long guest/device names and a long
 * error code: those are what blew out the fixed table columns, the activity
 * header and the mobile toolbar before the fix. All assertions would FAIL on
 * the pre-fix CSS (cells stacked instead of table-cell, chips overflowing
 * their column by 47-313px, activity filters glued to the divider with a 0px
 * gap, title squeezed to a 56px column at 320px, search pushed off-screen).
 */

test.use({ locale: "es-ES" });

const LONG_DOOR = "Puerta principal de la vivienda (entrada peatonal delantera)";

const DEVICES = [
  { id: 1, name: LONG_DOOR, entity_id: "lock.puerta_principal_vivienda", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 2 },
  { id: 2, name: "Persiana garaje trasero — acceso vehículos", entity_id: "cover.persiana_garaje_trasero", domain: "cover", service: "open_cover", payload: null, state: "closed", guestCount: 1 },
];

const GUESTS = [
  {
    slug: "maria-jose-fernandez", name: "María José Fernández de la Torre y García-López de los Santos",
    relation: "family", expiresAt: "2026-12-31T18:00:00.000Z", expiresLabel: "", expiryPreset: "custom",
    schedule: { mode: "once", startDate: "2026-12-20", startTime: "09:00", endDate: "2026-12-31", endTime: "18:00", days: [0, 1, 2, 3, 4] },
    active: true, valid: true, accessStatus: "vigente",
    entities: DEVICES.map((d, i) => ({ id: i + 1, name: d.name, entityId: d.entity_id, domain: d.domain, service: d.service, maxUses: 10, uses: 3, remaining: 7, resetPolicy: null })),
  },
  {
    slug: "juan-pedro-alvarez", name: "Juan Pedro Álvarez del Castillo", relation: "friend",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 11, name: LONG_DOOR, entityId: "lock.puerta_principal_vivienda", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  },
  {
    slug: "carlos-ruben-vidal", name: "Carlos Rubén Vidal Prieto", relation: "technician",
    expiresAt: "2026-11-30T18:00:00.000Z", expiresLabel: "", expiryPreset: "7d", schedule: null,
    active: true, valid: false, accessStatus: "caducado",
    entities: [{ id: 21, name: "Persiana garaje trasero — acceso vehículos", entityId: "cover.persiana_garaje_trasero", domain: "cover", service: "open_cover", maxUses: null, uses: 12, remaining: null, resetPolicy: null }],
  },
  {
    slug: "lucia-del-carmen-revocada", name: "Lucía del Carmen Ruiz Santamaría de los Reyes", relation: "family",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: false, valid: false, accessStatus: "revocado",
    entities: [{ id: 31, name: LONG_DOOR, entityId: "lock.puerta_principal_vivienda", domain: "lock", service: "unlock", maxUses: null, uses: 4, remaining: null, resetPolicy: null }],
  },
];

const ACTIVITY = [
  {
    id: 1, entityId: "lock.puerta_principal_vivienda", doorName: LONG_DOOR, success: true,
    guestSlug: "maria-jose-fernandez", guestName: GUESTS[0].name, errorCode: null,
    deviceLabel: "iPhone de María José (dispositivo habitual)",
    label: "María José Fernández de la Torre abrió la puerta principal de la vivienda", createdAt: "2026-12-25T10:24:31.000Z",
  },
  {
    id: 2, entityId: "lock.puerta_principal_vivienda", doorName: LONG_DOOR, success: false,
    guestSlug: "juan-pedro-alvarez", guestName: "Juan Pedro Álvarez del Castillo",
    errorCode: "outside_area_descripcion_muy_larga_para_romper_layout",
    deviceLabel: "Samsung Galaxy de Juan Pedro Álvarez del Castillo (dispositivo personal)",
    label: "Intento de acceso rechazado: el dispositivo estaba fuera del radio permitido", createdAt: "2026-12-25T09:02:11.000Z",
  },
];

async function mockApi(page: Page): Promise<void> {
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
      return json({ haConnected: false, haVersion: null, appVersion: "2.18.0", externalUrl: null, counts: { guests: GUESTS.length, activeGuests: 2, devices: DEVICES.length, todayAccesses: 1 } });
    }
    return json({});
  });
}

async function openConsole(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 950 });
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  if (width < 768) await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Accesos" }).click();
  await expect(page.locator(".person-row").first()).toBeVisible();
}

async function hOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function chipOverflowOfFirstRow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const cell = document.querySelector(".person-row .permission-cell");
    if (!cell) return -1;
    const cellRight = cell.getBoundingClientRect().right;
    let max = 0;
    for (const chip of cell.querySelectorAll(".permission-chip")) {
      max = Math.max(max, chip.getBoundingClientRect().right - cellRight);
    }
    return max;
  });
}

type Box = { x: number; y: number; width: number; height: number };
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
function intersects(a: Box, b: Box): boolean {
  return Math.min(right(a), right(b)) - Math.max(a.x, b.x) > 0.5 && Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > 0.5;
}
async function boxOf(page: Page, selector: string): Promise<Box> {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, `boundingBox for ${selector}`).not.toBeNull();
  return b as Box;
}

test("Personas 1024: real table — header aligns with cells, chips stay inside their column", async ({ page }) => {
  await openConsole(page, 1024);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  // Cells participate in table layout again (were flex-stacked blocks pre-fix).
  const display = await page.locator(".person-row .person-cell").first().evaluate((el) => getComputedStyle(el).display);
  expect(display).toBe("table-cell");

  // Header column edges line up with body cell edges.
  const thPerson = await boxOf(page, ".people-table thead th >> nth=0");
  const tdPerson = await boxOf(page, ".person-row .person-cell");
  expect(Math.abs(thPerson.x - tdPerson.x)).toBeLessThanOrEqual(2);
  const thPerms = await boxOf(page, ".people-table thead th >> nth=1");
  const tdPerms = await boxOf(page, ".person-row .permission-cell");
  expect(Math.abs(thPerms.x - tdPerms.x)).toBeLessThanOrEqual(2);

  // Long device-name chips wrap inside the PERMISOS column (overflowed 139px pre-fix).
  const chipOverflow = await page.evaluate(() => {
    const cell = document.querySelector(".person-row .permission-cell");
    if (!cell) return -1;
    const cellRight = cell.getBoundingClientRect().right;
    let max = 0;
    for (const chip of cell.querySelectorAll(".permission-chip")) {
      max = Math.max(max, chip.getBoundingClientRect().right - cellRight);
    }
    return max;
  });
  expect(chipOverflow).toBeLessThanOrEqual(1);
});

test("Personas 320: no horizontal scroll, toolbar search stacks below tabs without overlapping", async ({ page }) => {
  await openConsole(page, 320);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  const toolbar = await boxOf(page, ".table-toolbar");
  const tabs = await boxOf(page, ".table-toolbar .filter-tabs");
  const search = await boxOf(page, ".table-toolbar .search-box");
  expect(right(search)).toBeLessThanOrEqual(right(toolbar) + 1);
  expect(right(tabs)).toBeLessThanOrEqual(right(toolbar) + 1);
  expect(intersects(tabs, search)).toBe(false);
  await expect(page.locator(".table-toolbar .search-box")).toBeVisible();
});

test("Personas 390: row actions do not overlap permission chips", async ({ page }) => {
  await openConsole(page, 390);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  const overlap = await page.evaluate(() => {
    const row = document.querySelector(".person-row");
    const actions = row?.querySelector(".row-actions");
    if (!row || !actions) return -1;
    const a = actions.getBoundingClientRect();
    let hit = 0;
    for (const chip of row.querySelectorAll(".permission-chip")) {
      const c = chip.getBoundingClientRect();
      const ox = Math.min(a.right, c.right) - Math.max(a.left, c.left);
      const oy = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
      if (ox > 0.5 && oy > 0.5) hit = 1;
    }
    return hit;
  });
  expect(overlap).toBe(0);
});

test("Personas 320 (T-B): long name wraps fully visible (not one-line truncated), title carries it, no overflow", async ({ page }) => {
  await openConsole(page, 320);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
  const name = page.locator(".person-row .person-cell strong").first();
  await expect(name).toHaveText(GUESTS[0].name);
  await expect(name).toHaveAttribute("title", GUESTS[0].name);
  const box = await name.boundingBox();
  expect(box).not.toBeNull();
  // Wrapped over multiple lines (one 11px line is ~17px tall), not clipped.
  expect((box as Box).height).toBeGreaterThan(24);
  const clipped = await name.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(clipped).toBeLessThanOrEqual(1);
});

test("Personas 320 (T-D): long name and Revocado pill bounding boxes are disjoint", async ({ page }) => {
  await openConsole(page, 320);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
  const row = page.locator(".person-row.revoked-row", { hasText: "Lucía del Carmen" }).first();
  await expect(row).toBeVisible();
  const name = await row.locator(".person-cell strong").boundingBox();
  const pill = await row.locator(".status-pill").boundingBox();
  expect(name).not.toBeNull();
  expect(pill).not.toBeNull();
  expect(intersects(name as Box, pill as Box)).toBe(false);
});

test("Personas 390 (1.3.1): thead stays in the tree sr-only and each mobile cell carries its field label", async ({ page }) => {
  await openConsole(page, 390);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  // Thead must NOT be display:none (that removed headers from the a11y tree);
  // pattern A keeps it visually-hidden but present, mapping td2->th2 PERMISOS,
  // td3->th3 CADUCIDAD, td4->th4 ESTADO (real AccessConsole column order).
  const head = await page.evaluate(() => {
    const el = document.querySelector(".people-table thead");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { display: getComputedStyle(el).display, height: r.height, width: r.width };
  });
  expect(head).not.toBeNull();
  expect(head?.display).not.toBe("none");
  expect(head?.height).toBeLessThanOrEqual(2);

  const perms = page.locator(".person-row .permission-cell .cell-field-label").first();
  await expect(perms).toHaveText("PERMISOS");
  expect(((await perms.boundingBox()) as Box).height).toBeGreaterThan(0);

  const expiry = page.locator(".person-row .expiry-cell .cell-field-label").first();
  await expect(expiry).toHaveText("CADUCIDAD");
  expect(((await expiry.boundingBox()) as Box).height).toBeGreaterThan(0);

  const status = page.locator(".person-row .status-cell .cell-field-label").first();
  await expect(status).toHaveText("ESTADO");
  // Status label is sr-only even on mobile (the pill already reads its value).
  expect(((await status.boundingBox()) as Box).height).toBeLessThanOrEqual(2);
});

test("Personas 1024: per-cell labels hidden, real thead visible", async ({ page }) => {
  await openConsole(page, 1024);
  const labelDisplay = await page
    .locator(".person-row .permission-cell .cell-field-label")
    .first()
    .evaluate((el) => getComputedStyle(el).display);
  expect(labelDisplay).toBe("none");
  const head = await page.evaluate(() => {
    const el = document.querySelector(".people-table thead");
    if (!el) return null;
    return { display: getComputedStyle(el).display, height: el.getBoundingClientRect().height };
  });
  expect(head?.display).not.toBe("none");
  expect(head?.height).toBeGreaterThan(10);
});

async function openActivity(page: Page, width: number): Promise<void> {
  await openConsole(page, width);
  if (width < 768) await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Actividad" }).click();
  await expect(page.locator(".activity-panel .act-filters")).toBeVisible();
  await expect(page.locator(".activity-panel .event-row").first()).toBeVisible();
}

test("Actividad 1024: filters separated from the divider, Desde/Hasta share one row", async ({ page }) => {
  await openActivity(page, 1024);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  const intro = await boxOf(page, ".activity-panel .view-panel-intro");
  const search = await boxOf(page, ".act-filters .search-box");
  // Pre-fix this gap was 0px (filters glued to the divider at every width).
  expect(search.y - bottom(intro)).toBeGreaterThanOrEqual(8);

  // Pre-fix Hasta wrapped alone to a second row; now both dates align.
  // Tolerance 4px (not 2): CI Chromium reports a ~2.03px subpixel Y delta
  // between the pair, while a wrapped row would be ~36px off.
  const dates = page.locator(".act-filters .act-date input");
  const from = await dates.nth(0).boundingBox();
  const to = await dates.nth(1).boundingBox();
  expect(from).not.toBeNull();
  expect(to).not.toBeNull();
  expect(Math.abs((from as Box).y - (to as Box).y)).toBeLessThanOrEqual(4);

  const buttons = page.locator(".activity-panel .view-panel-intro .subtle-button");
  for (let i = 0; i < (await buttons.count()); i++) {
    const b = await buttons.nth(i).boundingBox();
    expect(b).not.toBeNull();
    expect(right(b as Box)).toBeLessThanOrEqual(right(intro) + 1);
  }
});

test("Actividad 320: title not squeezed, buttons inside the panel, filters visible below the divider", async ({ page }) => {
  await openActivity(page, 320);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  const intro = await boxOf(page, ".activity-panel .view-panel-intro");
  const title = await boxOf(page, ".activity-panel .view-panel-intro h2");
  // Pre-fix the title column collapsed to 56px and wrapped over 2 tall lines (45px).
  expect(title.height).toBeLessThanOrEqual(30);

  const buttons = page.locator(".activity-panel .view-panel-intro .subtle-button");
  expect(await buttons.count()).toBe(2);
  for (let i = 0; i < 2; i++) {
    const b = await buttons.nth(i).boundingBox();
    expect(b).not.toBeNull();
    expect(right(b as Box)).toBeLessThanOrEqual(right(intro) + 1);
  }

  const search = await boxOf(page, ".act-filters .search-box");
  expect(search.y - bottom(intro)).toBeGreaterThanOrEqual(8);
  await expect(page.locator(".act-filters .act-date input").first()).toBeVisible();
  await expect(page.locator(".act-success-group .subtle-button").first()).toBeVisible();
});

test("Actividad 390: no horizontal scroll", async ({ page }) => {
  await openActivity(page, 390);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
  await expect(page.locator(".act-filters .search-box")).toBeVisible();
});

test("Guest 390: long entity name does not overflow horizontally", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route("**/api/giltza/guests/*/access", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        guestName: "María José Fernández de la Torre y García-López de los Santos",
        entities: [
          { name: LONG_DOOR, entity_id: "lock.puerta_principal_vivienda", domain: "lock", service: "unlock", state: "locked", maxUses: null, uses: 0, remaining: null, resetPolicy: null },
        ],
        expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
        valid: true, active: true, linkable: true, deviceRegistered: true, hasGeo: false, geoRadiusM: null,
      }),
    });
  });
  await page.goto("/guest/e2e-guest", { waitUntil: "networkidle" });
  await expect(page.getByText(LONG_DOOR)).toBeVisible();
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});

test("Keyboard (T-E): focus survives a 1024 -> 320 resize in the Personas toolbar", async ({ page }) => {
  await openConsole(page, 1024);
  const search = page.locator(".table-toolbar .search-box input");
  await search.click();
  await expect(search).toBeFocused();
  await page.setViewportSize({ width: 320, height: 950 });
  await expect(search).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toBeVisible();
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});

for (const width of [768, 900]) {
  test(`Personas ${width}: no horizontal overflow, chips inside PERMISOS column`, async ({ page }) => {
    await openConsole(page, width);
    expect(await hOverflow(page)).toBeLessThanOrEqual(1);
    expect(await chipOverflowOfFirstRow(page)).toBeLessThanOrEqual(1);
    await expect(page.locator(".person-row .permission-chip").first()).toBeVisible();
  });

  test(`Actividad ${width}: no horizontal overflow, filters visible`, async ({ page }) => {
    await openActivity(page, width);
    expect(await hOverflow(page)).toBeLessThanOrEqual(1);
    await expect(page.locator(".act-filters .search-box")).toBeVisible();
    await expect(page.locator(".act-filters .act-date input").first()).toBeVisible();
  });
}
