import { test, expect, type Page } from "@playwright/test";

/**
 * Resolved-requests table pagination on the Opening requests screen
 * (page.route only — no DB, HA never touched). The mock mirrors the real
 * endpoint contract added with the table: `limit`/`offset`/`status` page
 * the decided set (most recently resolved first), with the filtered total
 * in the X-Total-Count header and the `historyTotal` body field; pending
 * `requests` ride along unchanged.
 * Sensitivity: with the old plain Resolved list there is no table, no
 * page controls and no empty state, so these assertions fail there.
 */

interface MockRow {
  id: number;
  status: string;
  guestSlug: string;
  guestName: string;
  entityId: string;
  entityName: string;
  deviceLabel: string | null;
  ip: string;
  browser: string;
  os: string;
  hasGeo: boolean;
  geoLat: number | null;
  geoLng: number | null;
  geoAccuracy: number | null;
  distanceM: number | null;
  createdAt: string;
  decidedAt: string;
  expiresAt: string;
}

const STATUSES = ["approved", "denied", "expired"] as const;

function decidedRow(k: number): MockRow {
  const id = 100 - k; // rows are built newest first
  const status = STATUSES[k % 3]!;
  const decided = new Date(Date.UTC(2026, 11, 29, 12, 0, 0) - k * 3_600_000);
  return {
    id,
    status,
    guestSlug: `guest-${k % 4}`,
    guestName: ["Ana López", "Carlos Ruiz", "Marta Gil", "Jon Etxe"][k % 4]!,
    entityId: k % 2 === 0 ? "lock.front_door" : "cover.garage_door",
    entityName: k % 2 === 0 ? "Front door" : "Garage door",
    deviceLabel: `Phone ${k}`,
    ip: `203.0.113.${200 - k}`,
    browser: "Safari",
    os: "iOS",
    hasGeo: false,
    geoLat: null,
    geoLng: null,
    geoAccuracy: null,
    distanceM: null,
    createdAt: decided.toISOString().replace("T", " ").slice(0, 19),
    decidedAt: decided.toISOString().replace("T", " ").slice(0, 19),
    expiresAt: decided.toISOString().replace("T", " ").slice(0, 19),
  };
}

const pendingRow = (): MockRow => ({
  ...decidedRow(0),
  id: 555,
  status: "pending",
  guestName: "Pending Pete",
  decidedAt: "",
  expiresAt: new Date(Date.now() + 240_000).toISOString().replace("T", " ").slice(0, 19),
});

async function mockConsole(
  page: Page,
  opts: { history: MockRow[]; pending?: MockRow[] },
): Promise<{ openRequestsCalls: string[] }> {
  const history = [...opts.history];
  const pending = [...(opts.pending ?? [])];
  const calls: string[] = [];
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      return json({
        complete: true,
        missing: [],
        values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true },
      });
    }
    if (p.endsWith("/open-requests") && method === "GET") {
      calls.push(`${url.pathname}${url.search}`);
      const statusFilter = url.searchParams.get("status");
      const rows = statusFilter ? history.filter((r) => r.status === statusFilter) : history;
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 10) || 10));
      const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
      return json(
        {
          requests: pending,
          history: rows.slice(offset, offset + limit),
          historyTotal: rows.length,
          historyLimit: limit,
          historyOffset: offset,
        },
        200,
        { "X-Total-Count": String(rows.length) },
      );
    }
    const decide = /\/open-requests\/(\d+)\/(approve|deny)$/.exec(p);
    if (decide && method === "POST") {
      const id = Number(decide[1]);
      const idx = pending.findIndex((r) => r.id === id);
      if (idx >= 0) {
        const [row] = pending.splice(idx, 1);
        history.unshift({
          ...row!,
          status: decide[2] === "approve" ? "approved" : "denied",
          decidedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
        });
      }
      return json({ id, status: decide[2] === "approve" ? "approved" : "denied" });
    }
    if (p.endsWith("/devices")) return json([]);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({
        haConnected: true, haVersion: "2026.1", appVersion: "2.41.1", externalUrl: "",
        counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 },
      });
    }
    if (p.endsWith("/security/rate-limits")) return json({ limiters: [] });
    if (p.endsWith("/notify-services")) {
      return json({ services: [{ domain: "notify", service: "mobile_app_phone", mobileApp: true }], defaultService: "notify/mobile_app_phone", haReachable: true });
    }
    return json({});
  });
  return { openRequestsCalls: calls };
}

const rows = (page: Page) => page.locator(".resolved-table .resolved-row");
const rowIds = (page: Page) =>
  rows(page).evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-request-id"))));
const nextBtn = (page: Page) => page.getByRole("button", { name: "Next", exact: true });
const prevBtn = (page: Page) => page.getByRole("button", { name: "Previous", exact: true });

async function openResolved(page: Page): Promise<{ openRequestsCalls: string[] }> {
  const seen = await mockConsole(page, { history: Array.from({ length: 23 }, (_, k) => decidedRow(k)) });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Opening requests/ }).click();
  await expect(page.getByRole("heading", { name: "Resolved", exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(10);
  return seen;
}

test("resolved table: page 1 shows door display names (never raw entity_id), Next/Last walk pages without duplication", async ({ page }) => {
  const seen = await openResolved(page);

  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(page.getByText("Showing 10 of 23 resolved requests")).toBeVisible();
  await expect(prevBtn(page)).toBeDisabled();
  expect(seen.openRequestsCalls.at(-1)).toContain("limit=10");
  expect(seen.openRequestsCalls.at(-1)).toContain("offset=0");

  const tableText = await page.locator(".resolved-table").innerText();
  expect(tableText).toContain("Front door");
  expect(tableText).toContain("Garage door");
  expect(tableText).not.toContain("lock.front_door");
  expect(tableText).not.toContain("cover.garage_door");

  const page1 = await rowIds(page);
  expect(page1).toEqual([100, 99, 98, 97, 96, 95, 94, 93, 92, 91]);

  await nextBtn(page).click();
  await expect(rows(page)).toHaveCount(10);
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  // The footer text follows the requested page immediately; wait for the
  // fetched rows before comparing ids.
  await expect(rows(page).first()).toHaveAttribute("data-request-id", "90");
  const page2 = await rowIds(page);
  expect(page2).toEqual([90, 89, 88, 87, 86, 85, 84, 83, 82, 81]);
  expect(page1.filter((id) => page2.includes(id))).toEqual([]);
  expect(seen.openRequestsCalls.at(-1)).toContain("offset=10");

  await page.getByRole("button", { name: "Last page" }).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect(page.getByText("Showing 3 of 23 resolved requests")).toBeVisible();
  await expect(nextBtn(page)).toBeDisabled();
  expect(await rowIds(page)).toEqual([80, 79, 78]);

  await page.getByRole("button", { name: "First page" }).click();
  await expect(rows(page)).toHaveCount(10);
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  expect(await rowIds(page)).toEqual(page1);
});

test("status filter narrows the resolved set server-side and resets to page 1", async ({ page }) => {
  await openResolved(page);
  await nextBtn(page).click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();

  await page.getByLabel("Request status").click();
  await page.getByRole("option", { name: "Denied" }).click();

  // 23 rows cycle approved/denied/expired -> 8 denied, one page.
  await expect(rows(page)).toHaveCount(8);
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await expect(page.getByText("Showing 8 of 8 resolved requests")).toBeVisible();
  const statuses = (await rows(page).allInnerTexts()).join("\n");
  expect(statuses).toContain("Denied");
  expect(statuses).not.toContain("Approved");
  expect(statuses).not.toContain("Expired");
});

test("page-size selector re-pages (25 shows every resolved row on one page)", async ({ page }) => {
  await openResolved(page);
  await page.getByLabel("Rows per page").click();
  await page.getByRole("option", { name: "25" }).click();
  await expect(rows(page)).toHaveCount(23);
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await expect(page.getByText("Showing 23 of 23 resolved requests")).toBeVisible();
});

test("deciding a pending card puts the new resolution at the top of page 1 of the table", async ({ page }) => {
  await mockConsole(page, {
    history: Array.from({ length: 23 }, (_, k) => decidedRow(k)),
    pending: [pendingRow()],
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Opening requests/ }).click();
  await expect(page.getByText("Pending Pete")).toBeVisible();
  await expect(rows(page)).toHaveCount(10);
  await expect(page.getByText("Showing 10 of 23 resolved requests")).toBeVisible();

  await page.getByRole("button", { name: "Deny" }).first().click();
  await page.keyboard.press("End");

  // The pending card is gone (its slider with it); the name now only
  // appears as the first resolved row.
  await expect(page.getByRole("button", { name: "Deny" })).toHaveCount(0);
  await expect(rows(page)).toHaveCount(10);
  await expect(page.getByText("Showing 10 of 24 resolved requests")).toBeVisible();
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  const first = rows(page).first();
  await expect(first).toContainText("Pending Pete");
  await expect(first).toContainText("Denied");
});

test("mobile 390/320: resolved rows stack full-width with visible field labels, no horizontal overflow, controls reachable", async ({ page }) => {
  // Seed long unbreakable values on every third row: pre-fix (without the
  // .resolved-table 700px CSS) the table-fixed colgroup squeezed each cell
  // to ~19% (~64px at 390px) even though the rows were display:block.
  await mockConsole(page, {
    history: Array.from({ length: 23 }, (_, k) => {
      const r = decidedRow(k);
      return k % 3 === 0
        ? {
            ...r,
            guestName: "Alejandro Konstantinopolitanosupercalifragilistico",
            guestSlug: "un-slug-de-invitado-extremadamente-largo-sin-espacios",
            entityName: "Puerta principal de acceso con un nombre extraordinariamente largo",
            ip: "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
          }
        : r;
    }),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("mobile-drawer-toggle").click();
  await page.locator("#mobile-drawer").getByRole("button", { name: /Opening requests/ }).click();
  await expect(page.getByRole("heading", { name: "Resolved", exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(10);

  const firstRow = rows(page).first();
  // Visible field labels on the mobile stack (status stays sr-only, its
  // pill text is self-explanatory — same as the people table).
  const labels = firstRow.locator(".cell-field-label");
  const labelTexts = ["Guest", "Door", "IP", "Location", "Resolved"];
  for (const [i, text] of labelTexts.entries()) {
    await expect(labels.nth(i)).toHaveText(text);
    const box = await labels.nth(i).boundingBox();
    expect(box, `label ${text} visible`).not.toBeNull();
    expect(box!.height).toBeGreaterThan(0);
  }

  for (const width of [390, 320]) {
    if (width === 320) await page.setViewportSize({ width, height: 844 });
    // No horizontal page overflow at either width (scrollWidth measured
    // equal to clientWidth in-browser; +1 tolerance only on the 320 leg).
    const layout = await page.evaluate(() => {
      const de = document.documentElement;
      const row = document.querySelector(".resolved-table .resolved-row")!;
      const cells = [...row.querySelectorAll("td")];
      const rects = cells.map((td) => td.getBoundingClientRect());
      return {
        scrollWidth: de.scrollWidth,
        clientWidth: de.clientWidth,
        rowDisplay: getComputedStyle(row).display,
        colgroupDisplay: getComputedStyle(document.querySelector(".resolved-table colgroup")!).display,
        guestWidth: rects[0]!.width,
        resolvedTop: rects[4]!.top,
        statusTop: rects[5]!.top,
        statusLeft: rects[5]!.left,
        resolvedRight: rects[4]!.right,
      };
    });
    expect(layout.scrollWidth, `${width}px no horizontal overflow`).toBeLessThanOrEqual(width === 390 ? layout.clientWidth : layout.clientWidth + 1);
    expect(layout.rowDisplay).toBe("flex");
    expect(layout.colgroupDisplay).toBe("none");
    // Guest cell spans (almost) the full row width — pre-fix it was ~64px.
    expect(layout.guestWidth).toBeGreaterThan(layout.clientWidth * 0.6);
    // Resolved timestamp + status pill share the last flex row (people-table pairing).
    expect(Math.abs(layout.resolvedTop - layout.statusTop)).toBeLessThanOrEqual(2);
    expect(layout.statusLeft).toBeGreaterThanOrEqual(layout.resolvedRight - 1);

    // Pagination + selects stay inside the viewport with >=40px touch targets.
    const nextBox = await nextBtn(page).boundingBox();
    expect(nextBox, "Next button box").not.toBeNull();
    expect(nextBox!.x + nextBox!.width).toBeLessThanOrEqual(width + 1);
    expect(nextBox!.height).toBeGreaterThanOrEqual(40);
    expect(nextBox!.width).toBeGreaterThanOrEqual(40);
    const rowsPerPageBox = await page.getByLabel("Rows per page").boundingBox();
    expect(rowsPerPageBox, "rows-per-page trigger box").not.toBeNull();
    expect(rowsPerPageBox!.height).toBeGreaterThanOrEqual(40);
    expect(rowsPerPageBox!.x + rowsPerPageBox!.width).toBeLessThanOrEqual(width + 1);
    const statusBox = await page.getByLabel("Request status").boundingBox();
    expect(statusBox, "status filter trigger box").not.toBeNull();
    expect(statusBox!.height).toBeGreaterThanOrEqual(40);
    expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(width + 1);
  }

  // Stacked rows still page: Next works at mobile width.
  await nextBtn(page).click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(rows(page).first()).toHaveAttribute("data-request-id", "90");
});

test("desktop guard: resolved table keeps real table layout and hidden mobile labels above 700px", async ({ page }) => {
  await openResolved(page);
  const layout = await page.evaluate(() => {
    const row = document.querySelector(".resolved-table .resolved-row")!;
    const label = row.querySelector(".cell-field-label")!;
    return {
      rowDisplay: getComputedStyle(row).display,
      cellDisplay: getComputedStyle(row.querySelector("td")!).display,
      labelDisplay: getComputedStyle(label).display,
      colgroupDisplay: getComputedStyle(document.querySelector(".resolved-table colgroup")!).display,
    };
  });
  expect(layout.rowDisplay).toBe("table-row");
  expect(layout.cellDisplay).toBe("table-cell");
  expect(layout.labelDisplay).toBe("none");
  expect(layout.colgroupDisplay).toBe("table-column-group");
});

test("empty state: zero resolved requests still renders the table shell with its empty row and disabled paging", async ({ page }) => {
  await mockConsole(page, { history: [] });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Opening requests/ }).click();
  await expect(page.getByRole("heading", { name: "Resolved", exact: true })).toBeVisible();
  await expect(page.getByText("No resolved requests yet.")).toBeVisible();
  await expect(page.getByText("Showing 0 of 0 resolved requests")).toBeVisible();
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await expect(nextBtn(page)).toBeDisabled();
  await expect(prevBtn(page)).toBeDisabled();
  await expect(rows(page)).toHaveCount(0);
});
