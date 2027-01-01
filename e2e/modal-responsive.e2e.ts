import { test, expect, type Page } from "@playwright/test";

/**
 * Responsive defects from the owner's real browser at mobile width
 * (412px Chrome + Safari iOS horizontal scroll), measured before the fix:
 * - Caducidad toggle group: clientHeight 36 (h-9) with scrollHeight 80 —
 *   the wrapped second row (Permanente/Personalizada) overflowed the
 *   fixed-height box and overlapped the "Enlace de acceso" heading.
 * - "Puerta principal" expanded card: 270px tall inside the device list's
 *   max-h-60 (240px) nested scrollport; its limits section was clipped.
 * - Panel scroll-padding-bottom was 6px against a 133px (mobile) / 75px
 *   (desktop) flex footer: native reveal could park the last security
 *   rows flush under the footer edge.
 * - Safari iOS reported horizontal panning. Playwright WebKit (iPhone-like
 *   390x844, is_mobile/has_touch project) and Chromium show
 *   scrollWidth == clientWidth with the long slug prefix truncated; the
 *   only off-viewport boxes are the closed drawer's subtree, entirely to
 *   the left (right edge at 0), contained by the root overflow-x: clip.
 * Runs in chromium and in the webkit-mobile project (see
 * playwright.config.ts). API mocked like form-modal.e2e.ts.
 */
test.use({ locale: "es-ES" });

const DEVICES = [
  { id: 1, name: "Puerta de entrada", entity_id: "lock.puerta_entrada", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 0 },
  { id: 2, name: "Puerta principal", entity_id: "lock.puerta_principal", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 0 },
  { id: 3, name: "Puerta trasera", entity_id: "lock.puerta_trasera", domain: "lock", service: "unlock", payload: null, state: "locked", guestCount: 0 },
];

// Deliberately long public origin: the slug prefix must truncate inside
// its row instead of pushing the document wider than the viewport.
const LONG_EXTERNAL_URL = "https://una-direccion-publica-muy-larga-para-probar-overflow.example.com";

async function mockApi(page: Page): Promise<void> {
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
    if (p.endsWith("/devices")) return json(DEVICES);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({
        haConnected: true, haVersion: "2026.1", appVersion: "2.46.0", externalUrl: LONG_EXTERNAL_URL,
        counts: { guests: 0, activeGuests: 0, devices: DEVICES.length, todayAccesses: 0 },
      });
    }
    return json({});
  });
}

async function openModal(page: Page, width: number, height = 844): Promise<void> {
  await page.setViewportSize({ width, height });
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.waitForTimeout(350); // dialog entrance settled
}

async function hOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function attachShot(page: Page, name: string): Promise<void> {
  await test.info().attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

test("390: sin scroll horizontal en home ni con el modal abierto; prefijo slug largo truncado", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  expect(await hOverflow(page), "home sin overflow horizontal").toBeLessThanOrEqual(1);

  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.waitForTimeout(350);
  expect(await hOverflow(page), "modal sin overflow horizontal").toBeLessThanOrEqual(1);

  // The long link prefix truncates within its row (min-w-0) instead of
  // widening the row/document with its unbreakable text.
  const prefix = await page.evaluate(() => {
    const span = document.querySelector("#guest-custom-slug")?.previousElementSibling as HTMLElement | null;
    const row = span?.parentElement?.getBoundingClientRect();
    const r = span?.getBoundingClientRect();
    return {
      spanRight: r ? r.right : null,
      rowRight: row ? row.right : null,
      truncated: span ? span.scrollWidth > span.clientWidth : null,
    };
  });
  expect(prefix.spanRight).not.toBeNull();
  expect(prefix.spanRight!).toBeLessThanOrEqual(prefix.rowRight! + 1);
  expect(prefix.truncated).toBe(true);
});

test("390: las filas envueltas de Relación/Caducidad no solapan el título «Enlace de acceso»", async ({ page }) => {
  await openModal(page, 390);
  await attachShot(page, "modal-390-datos");

  const disjoint = await page.evaluate(() => {
    const heading = [...document.querySelectorAll(".form-dialog h2")].find((h) => h.textContent.includes("Enlace"));
    const hr = heading?.getBoundingClientRect();
    const groups = [...document.querySelectorAll(".form-dialog [data-slot='toggle-group']")];
    const buttons = groups.flatMap((g) => [...g.querySelectorAll("button")].map((b) => b.getBoundingClientRect()));
    return {
      headingTop: hr?.top ?? null,
      headingBottom: hr?.bottom ?? null,
      // The container grew with the wrapped rows: nothing overflows it.
      grown: groups.map((g) => ({ clientH: g.clientHeight, scrollH: g.scrollHeight })),
      // No chip box intersects the heading box.
      overlapsHeading: hr ? buttons.some((b) => b.bottom > hr.top + 1 && b.top < hr.bottom - 1) : null,
      rows: new Set(buttons.map((b) => Math.round(b.top))).size,
    };
  });
  expect(disjoint.headingTop).not.toBeNull();
  expect(disjoint.overlapsHeading).toBe(false);
  // At 390px both groups wrap to two rows in Chromium and WebKit alike.
  expect(disjoint.rows).toBeGreaterThanOrEqual(2);
  for (const g of disjoint.grown) {
    expect(g.clientH).toBeGreaterThanOrEqual(72); // 36 + gap 8 + 36
    expect(g.clientH).toBeGreaterThanOrEqual(g.scrollH - 1);
  }
});

test("390: la segunda puerta expandida queda entera en el panel, sin scroll anidado", async ({ page }) => {
  await openModal(page, 390);

  const listMetrics = await page.evaluate(() => {
    const list = document.querySelector(".device-choice-list--stack") as HTMLElement;
    const cs = getComputedStyle(list);
    return { overflowY: cs.overflowY, maxHeight: cs.maxHeight, clientH: list.clientHeight, scrollH: list.scrollHeight };
  });
  // No nested scroll trap: the list flows in the panel's own scroll.
  expect(listMetrics.overflowY).toBe("visible");
  expect(listMetrics.maxHeight).toBe("none");
  expect(Math.abs(listMetrics.clientH - listMetrics.scrollH)).toBeLessThanOrEqual(1);

  const secondSwitch = page.locator(".device-card [role='switch']").nth(1);
  await secondSwitch.click();
  await expect(secondSwitch).toHaveAttribute("aria-checked", "true");

  // Scroll the expanded card into view in the OUTER panel (permitted):
  // header (name + switch), limit field and reset select all end up
  // fully inside the panel's visible box.
  await page.locator("[data-device-card='2']").scrollIntoViewIfNeeded();
  await attachShot(page, "modal-390-device-expanded");

  const inside = async () => page.evaluate(() => {
    const panel = document.querySelector(".form-dialog .create-panel")!.getBoundingClientRect();
    const header = document.querySelector("[data-device-card='2'] .device-choice")!.getBoundingClientRect();
    const limit = document.getElementById("guest-limit-2")!.getBoundingClientRect();
    const reset = document.querySelector("[data-device-card='2'] .limit-item select")!.getBoundingClientRect();
    const within = (r: DOMRect) => r.top >= panel.top - 1 && r.bottom <= panel.bottom + 1 && r.left >= panel.left - 1 && r.right <= panel.right + 1;
    return { header: within(header), limit: within(limit), reset: within(reset) };
  });
  await expect.poll(inside, { timeout: 10_000 }).toEqual({ header: true, limit: true, reset: true });
});

test("390: al llevar el panel al final, el último switch de seguridad queda sobre el footer, no oculto", async ({ page }) => {
  await openModal(page, 390);

  const clearance = await page.evaluate(async () => {
    const panel = document.querySelector(".form-dialog .create-panel") as HTMLElement;
    panel.scrollTop = panel.scrollHeight;
    await new Promise((r) => setTimeout(r, 300));
    const footer = document.querySelector(".form-dialog .form-footer")!.getBoundingClientRect();
    const lastSwitch = document.querySelector("[aria-label='Limitar por ubicación']")!.getBoundingClientRect();
    const atCenter = document.elementFromPoint(lastSwitch.left + lastSwitch.width / 2, lastSwitch.top + lastSwitch.height / 2);
    return {
      footerTop: footer.top,
      footerHeight: footer.height,
      scrollPaddingBottom: parseFloat(getComputedStyle(panel).scrollPaddingBottom),
      lastSwitchBottom: lastSwitch.bottom,
      switchCoveredByFooter: lastSwitch.bottom > footer.top + 1,
      centerIsSwitch: Boolean(atCenter?.closest?.("[role='switch']")),
      centerInFooter: Boolean(atCenter?.closest?.(".form-footer")),
      panelBottom: panel.getBoundingClientRect().bottom,
    };
  });
  expect(clearance.switchCoveredByFooter).toBe(false);
  expect(clearance.centerIsSwitch).toBe(true);
  expect(clearance.centerInFooter).toBe(false);
  // Reveal padding matches (covers) the observed 133px mobile footer so
  // Tab/focus reveals also park rows clear of the footer edge.
  expect(clearance.scrollPaddingBottom).toBeGreaterThanOrEqual(clearance.footerHeight);
  await attachShot(page, "modal-390-bottom");
});

test("desktop 1280: grupos en una sola fila de 36px y scroll-padding cubre el footer de 75px", async ({ page }) => {
  await openModal(page, 1280, 900);

  const desktop = await page.evaluate(() => {
    const groups = [...document.querySelectorAll(".form-dialog [data-slot='toggle-group']")] as HTMLElement[];
    const panel = document.querySelector(".form-dialog .create-panel") as HTMLElement;
    return {
      // Layout heights (clientHeight), not bounding rects: the dialog's
      // 240ms entrance animation scales from 0.96 (giltza-dialog-enter),
      // and CI WebKit may still be on its first frame after the 350ms
      // settle wait in openModal — rect height 34.56px (|34.56-36| =
      // 1.44) while the layout height stays 36px. A wrapped group would
      // still measure ~80px here, so the tight assertion below keeps
      // its teeth; offsetTop (also layout-based) proves the single row.
      heights: groups.map((g) => g.clientHeight),
      rowsPerGroup: groups.map(
        (g) => new Set([...g.querySelectorAll("button")].map((b) => (b as HTMLElement).offsetTop)).size,
      ),
      scrollPaddingBottom: parseFloat(getComputedStyle(panel).scrollPaddingBottom),
      footerHeight: document.querySelector(".form-dialog .form-footer")!.getBoundingClientRect().height,
    };
  });
  // Single-row desktop appearance untouched by the wrap fix.
  for (const rows of desktop.rowsPerGroup) expect(rows).toBe(1);
  for (const h of desktop.heights) expect(Math.abs(h - 36)).toBeLessThanOrEqual(1);
  expect(desktop.scrollPaddingBottom).toBeGreaterThanOrEqual(desktop.footerHeight);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);
});
