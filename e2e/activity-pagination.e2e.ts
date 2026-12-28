import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

/**
 * Numbered Activity pagination (237 mocked rows, page.route only — no DB,
 * HA never touched). The mock mirrors the real endpoint contract: JSON cap
 * 100/request with limit/offset, CSV export without a screen limit. Total
 * delivery follows the Backend contract exactly (73f8553): X-Total-Count
 * header on 200 JSON (and CSV) with the filtered COUNT ignoring limit/offset,
 * body unchanged as a bare array; the fallback mock sends no header at all
 * (old base) and must still page in degraded mode.
 * Sensitivity: with the old «Cargar más» UI the «Página X de Y» / Anterior /
 * «Siguiente deshabilitado en la última» assertions do not exist (there was no
 * numbered control), so those tests fail there; the export test, by contrast,
 * already passed before (export always asked the server for format=csv).
 */

test.use({ locale: "es-ES" });

const GUESTS = [
  { slug: "ana-lopez-1", name: "Ana López", relation: "family", expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null, active: true, valid: true, accessStatus: "vigente", entities: [] },
  { slug: "carlos-3", name: "Carlos Servicio", relation: "friend", expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null, active: true, valid: true, accessStatus: "vigente", entities: [] },
];
const DEVICES = [
  { id: 1, name: "Puerta principal", entity_id: "lock.front_door", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 1 },
  { id: 2, name: "Garaje", entity_id: "cover.garage", domain: "cover", service: "open_cover", payload: null, state: "closed", guestCount: 1 },
];

type Row = {
  id: number; entityId: string; doorName: string; success: boolean;
  guestSlug: string; guestName: string; errorCode: string | null; deviceLabel: string | null;
  label: string; createdAt: string;
};

function buildRows(): Row[] {
  const rows: Row[] = [];
  for (let k = 0; k < 237; k++) {
    const id = 237 - k; // newest first: EVT-237 ... EVT-1
    const ana = k % 3 === 0;
    const front = k % 2 === 0;
    const success = k % 4 !== 3;
    rows.push({
      id,
      entityId: front ? "lock.front_door" : "cover.garage",
      doorName: front ? "Puerta principal" : "Garaje",
      success,
      guestSlug: ana ? "ana-lopez-1" : "carlos-3",
      guestName: ana ? "Ana López" : "Carlos Servicio",
      errorCode: success ? null : "outside_area",
      deviceLabel: null,
      label: `EVT-${id} ${success ? "ok" : "fail"}`,
      createdAt: new Date(Date.UTC(2026, 11, 25, 10, 0, 0) - k * 3_600_000).toISOString(),
    });
  }
  return rows;
}
const ALL = buildRows();

function applyFilters(url: URL): Row[] {
  let rows = ALL;
  const guest = url.searchParams.get("guest");
  if (guest) rows = rows.filter((r) => r.guestSlug === guest);
  const entity = url.searchParams.get("entity");
  if (entity) rows = rows.filter((r) => r.entityId === entity);
  const success = url.searchParams.get("success");
  if (success === "true") rows = rows.filter((r) => r.success);
  if (success === "false") rows = rows.filter((r) => !r.success);
  const from = url.searchParams.get("from");
  if (from) rows = rows.filter((r) => r.createdAt.slice(0, 10) >= from);
  const to = url.searchParams.get("to");
  if (to) rows = rows.filter((r) => r.createdAt.slice(0, 10) <= to);
  return rows;
}

async function mockApi(page: Page, opts: { sendTotal: boolean }, seen: { activity: string[]; csv: string[] }): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });
    if (p.endsWith("/activity")) {
      seen.activity.push(decodeURIComponent(url.pathname + url.search));
      const rows = applyFilters(url);
      if (url.searchParams.get("format") === "csv") {
        seen.csv.push(decodeURIComponent(url.pathname + url.search));
        const body = "id,label\n" + rows.map((r) => `${r.id},${r.label}`).join("\n") + "\n";
        return route.fulfill({
          status: 200, contentType: "text/csv",
          headers: {
            "Content-Disposition": 'attachment; filename="giltza-activity.csv"',
            // CSV also carries the full filtered total (may exceed exported
            // rows when the server export cap truncates; here it is all rows).
            ...(opts.sendTotal ? { "X-Total-Count": String(rows.length) } : {}),
          }, body,
        });
      }
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const headers = opts.sendTotal ? { "X-Total-Count": String(rows.length) } : {};
      return json(rows.slice(offset, offset + limit), 200, headers);
    }
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "" } });
    if (p.endsWith("/devices")) return json(DEVICES);
    if (p.endsWith("/guests")) return json(GUESTS);
    if (p.endsWith("/status")) return json({ haConnected: false, haVersion: null, appVersion: "2.18.1", externalUrl: null, counts: { guests: 2, activeGuests: 2, devices: 2, todayAccesses: 1 } });
    return json({});
  });
}

async function openActivity(page: Page, sendTotal = true, width = 1024): Promise<{ activity: string[]; csv: string[] }> {
  const seen = { activity: [] as string[], csv: [] as string[] };
  await page.setViewportSize({ width, height: 950 });
  await mockApi(page, { sendTotal }, seen);
  await page.goto("/", { waitUntil: "networkidle" });
  if (width < 768) await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator(".nav-item", { hasText: "Actividad" }).click();
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(100);
  await expect(page.locator(".act-pagination")).toBeVisible();
  return seen;
}

async function eventIds(page: Page): Promise<number[]> {
  return page.locator(".event-row").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-event-id"))));
}

const prevBtn = (page: Page) => page.getByRole("button", { name: "Anterior" });
const nextBtn = (page: Page) => page.getByRole("button", { name: "Siguiente" });
const pageInfo = (page: Page) => page.locator(".act-pagination .act-page-info");
const hOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("entry shows page 1 of 3 with total; Next/Previous walk 100+100+37 without duplicating; focus retained", async ({ page }) => {
  const seen = await openActivity(page);

  await expect(pageInfo(page)).toHaveText("Página 1 de 3 · 237 registros");
  await expect(prevBtn(page)).toBeDisabled();
  await expect(nextBtn(page)).toBeEnabled();
  expect(seen.activity.filter((r) => r.includes("/activity"))).toEqual([
    "/api/giltza/activity?lang=es&limit=100&offset=0",
  ]);
  const page1 = await eventIds(page);
  expect(page1[0]).toBe(237);
  expect(page1[99]).toBe(138);

  await nextBtn(page).click();
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(100);
  await expect(pageInfo(page)).toHaveText("Página 2 de 3 · 237 registros");
  await expect(prevBtn(page)).toBeEnabled();
  await expect(nextBtn(page)).toBeFocused();
  const page2 = await eventIds(page);
  expect(page2[0]).toBe(137);
  expect(page2[99]).toBe(38);
  expect(page1.filter((id) => page2.includes(id))).toEqual([]); // no overlap/duplication

  await nextBtn(page).click();
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(37);
  await expect(pageInfo(page)).toHaveText("Página 3 de 3 · 237 registros");
  await expect(nextBtn(page)).toBeDisabled();
  await expect(prevBtn(page)).toBeEnabled();
  // The clicked button became disabled: focus moves to its counterpart, not body.
  await expect(prevBtn(page)).toBeFocused();
  const page3 = await eventIds(page);
  expect(page3[0]).toBe(37);
  expect(page3[36]).toBe(1);
  expect([...page1, ...page2, ...page3].length).toBe(237);
  expect(new Set([...page1, ...page2, ...page3]).size).toBe(237);

  await prevBtn(page).click();
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(100);
  await expect(pageInfo(page)).toHaveText("Página 2 de 3 · 237 registros");
  expect((await eventIds(page))[0]).toBe(137);

  await prevBtn(page).click();
  await expect(pageInfo(page)).toHaveText("Página 1 de 3 · 237 registros");
  await expect(prevBtn(page)).toBeDisabled();
  await expect(nextBtn(page)).toBeFocused(); // focus moved off the now-disabled Previous
  expect((await eventIds(page))[0]).toBe(237);

  expect(seen.activity).toEqual([
    "/api/giltza/activity?lang=es&limit=100&offset=0",
    "/api/giltza/activity?lang=es&limit=100&offset=100",
    "/api/giltza/activity?lang=es&limit=100&offset=200",
    "/api/giltza/activity?lang=es&limit=100&offset=100",
    "/api/giltza/activity?lang=es&limit=100&offset=0",
  ]);
});

test("filtering by door from page 2 returns to page 1 with the filtered total (118 = 100+18)", async ({ page }) => {
  const seen = await openActivity(page);
  await nextBtn(page).click();
  await expect(pageInfo(page)).toHaveText("Página 2 de 3 · 237 registros");

  const search = page.locator(".act-filters .search-box input");
  await search.fill("Garaje");
  await search.press("Enter");

  await expect(page.locator(".activity-panel .event-row")).toHaveCount(100);
  await expect(pageInfo(page)).toHaveText("Página 1 de 2 · 118 registros");
  await expect(prevBtn(page)).toBeDisabled();
  await expect(nextBtn(page)).toBeEnabled();
  expect(seen.activity.at(-1)).toContain("entity=cover.garage");
  expect(seen.activity.at(-1)).toContain("offset=0");

  await nextBtn(page).click();
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(18);
  await expect(pageInfo(page)).toHaveText("Página 2 de 2 · 118 registros");
  await expect(nextBtn(page)).toBeDisabled();
});

test("export from page 1 downloads the whole filtered set (238 lines), not just the loaded page", async ({ page }) => {
  const seen = await openActivity(page);
  expect(await page.locator(".activity-panel .event-row").count()).toBe(100);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: /Exportar CSV/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("giltza-activity.csv");
  const path = await download.path();
  expect(path).not.toBeNull();
  const content = await readFile(path as string, "utf8");
  const lines = content.trim().split("\n");
  expect(lines[0]).toBe("id,label");
  expect(lines).toHaveLength(238); // header + all 237 filtered rows
  expect(lines[1]).toContain("237");
  expect(lines[237]).toContain(",EVT-1 ");

  expect(seen.csv).toEqual(["/api/giltza/activity?lang=es&format=csv"]);
  expect(seen.csv[0]).not.toContain("limit=");
  expect(seen.csv[0]).not.toContain("offset=");
});

test("fallback without total: numbered paging still works, page count/total stay unknown, last Next disables", async ({ page }) => {
  await openActivity(page, false);
  await expect(pageInfo(page)).toHaveText("Página 1");
  await expect(prevBtn(page)).toBeDisabled();
  await expect(nextBtn(page)).toBeEnabled();

  await nextBtn(page).click();
  await expect(pageInfo(page)).toHaveText("Página 2");
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(100);

  await nextBtn(page).click();
  await expect(pageInfo(page)).toHaveText("Página 3");
  await expect(page.locator(".activity-panel .event-row")).toHaveCount(37);
  await expect(nextBtn(page)).toBeDisabled(); // short page (37 < 100) inferred as last
});

test("pagination controls do not overflow horizontally at 320/390/1024", async ({ page }) => {
  await openActivity(page, true, 320);
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 950 });
    expect(await hOverflow(page)).toBeLessThanOrEqual(1);
    await expect(page.locator(".act-pagination")).toBeVisible();
    await expect(prevBtn(page)).toBeVisible();
    await expect(pageInfo(page)).toHaveText("Página 1 de 3 · 237 registros");
    await expect(nextBtn(page)).toBeVisible();
  }
});
