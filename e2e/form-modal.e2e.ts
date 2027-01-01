import { test, expect, type Page } from "@playwright/test";

/**
 * Modal «Crear acceso personal» (AccessConsole): alineación de campos,
 * selects clásicos con chevron propio, lista en el flujo del panel y movimiento.
 * Todo el API va mockeado con page.route (cero HA real). Las mediciones
 * «antes» que motivan estos asserts (2026-12-25, Chromium real):
 * el input «Nombre» bajaba 22px frente a «Relación» por el «(obligatorio)»
 * en su propia fila flex; los selects computaban appearance:auto con la
 * flecha nativa del SO; con 120 dispositivos la lista medía 7.792px dentro
 * del scroll del panel, sin buscador.
 */
test.use({ locale: "es-ES" });

function makeDevices(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    name: `Puerta ${String(i + 1).padStart(3, "0")}${i === 99 ? " BúsquedaXYZ" : " zona"}`,
    entity_id: `lock.puerta_${i + 1}`,
    domain: "lock",
    service: "unlock",
    payload: null,
    state: "locked",
    guestCount: 0,
  }));
}

async function mockApi(page: Page, deviceCount: number): Promise<void> {
  const devices = makeDevices(deviceCount);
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
    if (p.endsWith("/devices")) return json(devices);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({
        haConnected: true, haVersion: "2026.1", appVersion: "2.23.0", externalUrl: "",
        counts: { guests: 0, activeGuests: 0, devices: deviceCount, todayAccesses: 0 },
      });
    }
    return json({});
  });
}

async function openModal(page: Page, width: number, deviceCount: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await mockApi(page, deviceCount);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.locator("#guest-name-input")).toBeFocused();
  // Let the 240ms dialog entrance finish: bounding boxes measured
  // mid-scale would read ~33px instead of the settled 34px.
  await page.waitForTimeout(350);
}

async function hOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

for (const width of [320, 390, 1280]) {
  test(`modal ${width}: Nombre en una línea y grupos Relación/Caducidad visibles, sin overflow`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await openModal(page, width, 3);
    expect(await hOverflow(page)).toBeLessThanOrEqual(1);

    const nameBox = await page.locator("#guest-name-input").boundingBox();
    const relationGroup = page.locator(".form-dialog [data-slot='toggle-group']").first();
    const expiryGroup = page.locator(".form-dialog [data-slot='toggle-group']").nth(1);
    expect(nameBox).not.toBeNull();
    expect((nameBox as { height: number }).height).toBe(44); // Material You field height (44px)
    await expect(relationGroup.locator("button", { hasText: "Visita" })).toBeVisible();
    await expect(expiryGroup.locator("button", { hasText: "24 horas" })).toBeVisible();
    expect((await relationGroup.boundingBox())?.height).toBeGreaterThan(30);
    expect((await expiryGroup.boundingBox())?.height).toBeGreaterThan(30);

    // The Nombre label is one line (label+field ≈ 71px with the 44px
    // Material You field), not two rows.
    const labelH = await page.locator("#guest-name-input").evaluate((el) => el.closest("label")!.getBoundingClientRect().height);
    expect(labelH).toBeLessThan(76);
  });
}

test("modal 390 con 120 dispositivos: lista sin scroll anidado en el flujo del panel, buscador que filtra sin perder la selección", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 120);
  expect(await hOverflow(page)).toBeLessThanOrEqual(1);

  // No nested scrollport (the old max-h-60 clipped expanded cards): the
  // full list flows in the panel, whose own scroll stays usable.
  const m = await page.locator(".device-choice-list--stack").evaluate((el) => ({
    clientH: el.clientHeight,
    scrollH: el.scrollHeight,
    overflowY: getComputedStyle(el).overflowY,
    maxHeight: getComputedStyle(el).maxHeight,
  }));
  expect(m.overflowY).toBe("visible");
  expect(m.maxHeight).toBe("none");
  expect(Math.abs(m.clientH - m.scrollH)).toBeLessThanOrEqual(1);
  const panel = await page.locator(".form-dialog .create-panel").evaluate((el) => ({
    clientH: el.clientHeight,
    scrollH: el.scrollHeight,
  }));
  expect(panel.scrollH).toBeGreaterThan(panel.clientH);
  expect(panel.scrollH).toBeGreaterThan(m.clientH);

  // T7: with 120 devices nothing comes pre-selected (0 de 120).
  await expect(page.locator(".devices-count")).toContainText("0 de 120 seleccionados");

  // Search finds the needle and checking it survives clearing the filter.
  const search = page.locator("#guest-devices-search");
  await expect(search).toBeVisible();
  expect(await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await search.fill("BúsquedaXYZ");
  await expect(page.locator(".device-card")).toHaveCount(1);
  await expect(page.locator(".form-devices-matches")).toContainText("1 de 120 coinciden");
  await page.locator(".device-card [role='switch']").click();
  await expect(page.locator(".devices-count")).toContainText("1 de 120 seleccionados");
  await search.fill("zzz-sin-resultados");
  await expect(page.locator(".device-card")).toHaveCount(0);
  await expect(page.getByText("Ningún dispositivo coincide con la búsqueda.")).toBeVisible();
  await search.fill("");
  await expect(page.locator(".device-card")).toHaveCount(120);
  await expect(page.locator(".devices-count")).toContainText("1 de 120 seleccionados");
});

test("modal: grupos de relación/caducidad y select de reinicio con chevron", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 1280, 3);

  const relGroup = page.locator(".form-dialog [data-slot='toggle-group']").first();
  const expGroup = page.locator(".form-dialog [data-slot='toggle-group']").nth(1);
  // Relación: una opción presionada; el click cambia el valor (aria-pressed).
  await expect(relGroup.locator("button", { hasText: "Visita" })).toHaveAttribute("aria-pressed", "true");
  await relGroup.locator("button", { hasText: "Amigo" }).click();
  await expect(relGroup.locator("button", { hasText: "Amigo" })).toHaveAttribute("aria-pressed", "true");

  // Caducidad personalizada revela la sección de horario con su select de repetición.
  await expect(page.locator(".schedule-mode select")).toHaveCount(0);
  await expGroup.locator("button", { hasText: "Personalizada" }).click();
  await expect(page.locator(".schedule-mode select")).toBeVisible();
  await expect(page.locator("#guest-sch-start-date")).toBeVisible();

  // El select de reinicio por puerta conserva el chevron clásico de fondo,
  // deshabilitado mientras no hay límite, con su fondo disabled.
  await page.locator(".device-card [role='switch']").first().click();
  const resetSel = page.locator(".limit-item select").first();
  await expect(resetSel).toBeVisible();
  expect((await resetSel.boundingBox())?.height).toBe(44); // Material You field height (44px)
  await expect(resetSel).toBeDisabled();
  expect(await resetSel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(238, 239, 229)"); // --muted (Material You)
  const resetGeom = await resetSel.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { appearance: cs.appearance, bgImage: cs.backgroundImage, bgPos: cs.backgroundPosition, bgSize: cs.backgroundSize, paddingRight: cs.paddingRight };
  });
  expect(resetGeom.appearance).toBe("none");
  expect(resetGeom.bgImage).toContain("data:image/svg+xml");
  expect(resetGeom.bgPos).toContain("calc(100% - 8px)");
  expect(resetGeom.bgSize).toBe("14px auto");
  expect(resetGeom.paddingRight).toBe("30px");
});

test("modal dark 390: la consola admin queda en light forzado también con el SO en dark", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await openModal(page, 390, 3);
  // C04: la consola admin queda en light forzado también con el SO en dark.
  const dialogBg = await page.locator(".form-dialog").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(dialogBg).toBe("rgb(254, 255, 252)"); // --card (Material You), admin stays light in dark OS
  await expect(page.locator(".form-dialog [data-slot='toggle-group']").first().locator("button", { hasText: "Visita" })).toBeVisible();
});

test("outline completo: el anillo de foco no se recorta en Nombre (clic y Tab) ni en Caducidad/límites, en reposo y scrolleado", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  // El anillo global mide 3px + 2px de offset = 5px_lado fuera de la
  // caja. Un contenedor con scroll recorta en su padding box: el
  // anillo solo se pinta entero si hay ≥5px de padding entre el campo
  // y el borde del padding box de CADA scroll que lo contiene. Esa
  // distancia es exactamente lo que se mide aquí (antes: Nombre a
  // 0px del panel → segmento izquierdo invisible; Caducidad a 2px →
  // 3px recortados a la derecha).
  const RING = 5;
  for (const width of [390, 1280]) {
    await openModal(page, width, 3);

    const gaps = () => page.evaluate(() => {
      const panel = document.querySelector(".form-dialog .create-panel") as HTMLElement;
      const pr = panel.getBoundingClientRect();
      const right = pr.x + panel.clientWidth;
      const name = document.getElementById("guest-name-input")!.getBoundingClientRect();
      const expiry = document.querySelectorAll(".form-dialog [data-slot='toggle-group']")[1].getBoundingClientRect();
      const header = document.querySelector(".form-dialog .form-header strong")!.getBoundingClientRect();
      const pc = getComputedStyle(panel);
      const nc = getComputedStyle(document.getElementById("guest-name-input")!);
      return {
        nameLeftGap: name.x - pr.x,
        expiryRightGap: right - (expiry.x + expiry.width),
        headerX: header.x,
        nameX: name.x,
        panelPadding: [pc.paddingLeft, pc.paddingRight, pc.paddingBottom],
        scrollPaddingTop: pc.scrollPaddingTop,
        scrollPaddingBottom: pc.scrollPaddingBottom,
        nameOutline: { style: nc.outlineStyle, width: nc.outlineWidth, offset: nc.outlineOffset },
        panelBorder: pc.borderTopWidth,
      };
    });

    // En reposo no hay marco doble: sin foco no hay outline y el
    // panel no tiene borde propio. (Al abrir, el modal enfoca Nombre
    // por autofocus; se desenfoca clicando la cabecera.)
    await page.locator(".form-dialog .form-header strong").click();
    await page.waitForTimeout(100);
    await expect(page.locator("#guest-name-input")).not.toBeFocused();
    let g = await gaps();
    expect(g.nameOutline.style).toBe("none");
    expect(g.panelBorder).toBe("0px");

    // Clic en Nombre: :focus-visible con el anillo global y hueco
    // completo a la izquierda dentro del padding box del panel.
    await page.locator("#guest-name-input").click();
    await expect(page.locator("#guest-name-input")).toBeFocused();
    g = await gaps();
    expect(g.nameOutline).toEqual({ style: "solid", width: "3px", offset: "2px" });
    expect(g.nameLeftGap).toBeGreaterThanOrEqual(RING);
    expect(g.expiryRightGap).toBeGreaterThanOrEqual(RING);
    expect(g.panelPadding).toEqual(["24px", "24px", "16px"]);
    expect(g.scrollPaddingTop).toBe("6px");
    // Footer clearance: scroll-padding-bottom covers the flex footer
    // (133px mobile / 75px desktop, measured) so reveals park rows clear.
    expect(g.scrollPaddingBottom).toBe(width === 390 ? "140px" : "80px");
    // Alineación visual intacta pese al padding: Nombre sigue a la
    // misma x que el título de la cabecera (inset del diálogo).
    expect(Math.abs(g.nameX - g.headerX)).toBeLessThanOrEqual(1);

    // Por teclado (Tab y vuelta con Shift+Tab) el anillo es el mismo.
    // Tras Nombre viene el campo Email (obligatorio) sobre los toggles.
    await page.keyboard.press("Tab");
    await expect(page.locator("#guest-email-input")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator(".form-dialog [data-slot='toggle-group']").first().locator("button").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#guest-email-input")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#guest-name-input")).toBeFocused();
    g = await gaps();
    expect(g.nameOutline.style).toBe("solid");
    expect(g.nameLeftGap).toBeGreaterThanOrEqual(RING);

    // Scrolleado en el flujo del panel: el input de límite (borde
    // izquierdo) y el select de reset (derecho) también dejan el anillo
    // entero dentro del padding box del panel.
    await page.locator(".device-card [role='switch']").first().click();
    await page.locator("#guest-limit-1").click();
    const inner = await page.evaluate(() => {
      const list = document.querySelector(".device-choice-list--stack") as HTMLElement;
      const panel = document.querySelector(".form-dialog .create-panel") as HTMLElement;
      const lr = list.getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      const input = document.getElementById("guest-limit-1")!.getBoundingClientRect();
      const reset = document.querySelector(".limit-item select")!.getBoundingClientRect();
      const ic = getComputedStyle(document.getElementById("guest-limit-1")!);
      return {
        inputLeftGapInList: input.x - lr.x,
        inputLeftGapInPanel: input.x - pr.x,
        resetRightGapInList: lr.x + list.clientWidth - (reset.x + reset.width),
        listPaddingLeft: getComputedStyle(list).paddingLeft,
        listPaddingRight: getComputedStyle(list).paddingRight,
        outlineStyle: ic.outlineStyle,
        panelScrollTop: panel.scrollTop,
      };
    });
    expect(inner.outlineStyle).toBe("solid");
    expect(inner.inputLeftGapInList).toBeGreaterThanOrEqual(RING);
    expect(inner.inputLeftGapInPanel).toBeGreaterThanOrEqual(RING);
    expect(inner.resetRightGapInList).toBeGreaterThanOrEqual(RING);
    expect(inner.listPaddingLeft).toBe("6px");
    expect(inner.listPaddingRight).toBe("6px");

    // Cerrar limpio y repetir en el otro ancho sin rutas duplicadas.
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const discard = page.getByRole("button", { name: "Descartar cambios" });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(page.locator(".form-dialog")).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("outline lista de límites: tabular hasta el último input con el panel scrolleado deja ≥5px de anillo arriba y abajo (además de los laterales)", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  // Residual de Accessibility sobre el arreglo del outline: sin
  // scroll-padding-block el revelado por Tab pegaba el campo al borde
  // superior/inferior del scrollport y el segmento horizontal del
  // anillo (3px + offset 2px = 5px) quedaba recortado por el padding
  // box. La lista ya no scrollea anidada: el scrollport es el panel,
  // con scroll-padding-top 6px y bottom de clearance del footer
  // (140px móvil / 80px desktop). Con 8 puertas seleccionadas el panel
  // scrollea de verdad al tabular.
  const RING = 5;
  for (const width of [390, 1280]) {
    await openModal(page, width, 8);
    const checkboxes = page.locator(".device-card [role='switch']");
    await expect(checkboxes).toHaveCount(8);
    for (let i = 0; i < 8; i++) await checkboxes.nth(i).check();
    await expect(page.locator("#guest-limit-8")).toBeVisible();

    const panelMetrics = () => page.evaluate(() => {
      const panel = document.querySelector(".form-dialog .create-panel") as HTMLElement;
      const pr = panel.getBoundingClientRect();
      const last = document.getElementById("guest-limit-8")!.getBoundingClientRect();
      const reset = document.querySelectorAll(".limit-item select")[7].getBoundingClientRect();
      const cs = getComputedStyle(panel);
      const ic = getComputedStyle(document.getElementById("guest-limit-8")!);
      return {
        scrollTop: panel.scrollTop,
        scrollable: panel.scrollHeight > panel.clientHeight,
        scrollPaddingTop: cs.scrollPaddingTop,
        scrollPaddingBottom: cs.scrollPaddingBottom,
        outline: { style: ic.outlineStyle, width: ic.outlineWidth, offset: ic.outlineOffset },
        topGap: last.y - pr.y,
        bottomGap: pr.y + panel.clientHeight - (last.y + last.height),
        leftGap: last.x - pr.x,
        resetRightGap: pr.x + panel.clientWidth - (reset.x + reset.width),
      };
    });

    // Tabular desde el primer input de límite hasta el último: el
    // trap enfoca sin preventScroll y el UA desplaza el panel para
    // revelar cada campo.
    await page.locator("#guest-limit-1").click();
    await expect(page.locator("#guest-limit-1")).toBeFocused();
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = (await page.evaluate(() => document.activeElement?.id)) === "guest-limit-8";
    }
    expect(reached, `${width}px: Tab alcanza el último input de límite`).toBe(true);
    await expect.poll(async () => (await panelMetrics()).scrollTop, { timeout: 10_000 }).toBeGreaterThan(0);

    const m = await panelMetrics();
    expect(m.scrollable).toBe(true);
    expect(m.scrollPaddingTop).toBe("6px");
    expect(m.scrollPaddingBottom).toBe(width === 390 ? "140px" : "80px");
    expect(m.outline).toEqual({ style: "solid", width: "3px", offset: "2px" });
    // Anillo entero dentro del padding box del panel en los cuatro
    // lados: arriba y abajo gracias al scroll-padding-block al
    // revelar por Tab; izquierda y derecha por el padding del panel.
    expect(m.topGap).toBeGreaterThanOrEqual(RING);
    expect(m.bottomGap).toBeGreaterThanOrEqual(RING);
    expect(m.leftGap).toBeGreaterThanOrEqual(RING);
    expect(m.resetRightGap).toBeGreaterThanOrEqual(RING);

    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const discard = page.getByRole("button", { name: "Descartar cambios" });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(page.locator(".form-dialog")).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("modal reduced-motion: sin animación nueva en diálogo, subpaneles ni selects", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await openModal(page, 390, 3);
  const dialogAnim = await page.locator(".form-dialog").evaluate((el) => getComputedStyle(el).animationName);
  expect(dialogAnim).toBe("none");

  await page.getByRole("switch", { name: "Permitir otros dispositivos con contraseña" }).click();
  const gridAnim = await page.locator(".multi-pw-grid").evaluate((el) => getComputedStyle(el).animationName);
  expect(gridAnim).toBe("none");
  await page.locator(".device-card [role='switch']").first().click();
  const relationSel = page.locator(".limit-item select").first();
  const selStyle = await relationSel.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { transitionDuration: cs.transitionDuration, bgImage: cs.backgroundImage, bgPos: cs.backgroundPosition };
  });
  // Sin picker propio que animar (popup nativo): la única transición
  // del select (border-color 150ms) cae bajo la regla global de
  // reduced-motion y el chevron de fondo queda intacto.
  expect(selStyle.transitionDuration).not.toBe("0.15s");
  expect(selStyle.bgImage).toContain("data:image/svg+xml");
  expect(selStyle.bgPos).toContain("calc(100% - 8px)");
});

test("modal: al validar, la sección avanzada colapsada se abre sola y el foco cae en el campo (A11-B intacto)", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 1280, 3);
  await page.locator("#guest-name-input").fill("Ana Ejemplo");
  await page.locator("#guest-email-input").fill("ana.ejemplo@example.com");
  // T7: 3 devices → none pre-selected; the multi error is only reached
  // once a door is chosen (devices validation runs earlier).
  await page.locator(".device-card [role='switch']").first().click();

await expect(page.locator("#guest-multi-password")).toBeHidden();
  await page.getByRole("switch", { name: "Permitir otros dispositivos con contraseña" }).click();
  const gridAnim = await page.locator(".multi-pw-grid").evaluate((el) => getComputedStyle(el).animationName);
  expect(gridAnim).toBe("giltza-enter");

  // Sin contraseña y con puerta elegida, al validar el foco cae en el campo.
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-multi-password")).toBeVisible();
  await expect(page.locator("#guest-multi-password")).toBeFocused();
  await expect(page.locator("#guest-multi-password-error")).toBeVisible();
  await expect(page.locator("#guest-multi-password")).toHaveAttribute("aria-describedby", /guest-multi-password-error/);
});

test("T1 geo P0: sin fijar punto no se crea en 0,0 (0 POST, error en el campo vacío); 0 explícito sí vale", async ({ page }) => {
  const posts: Array<Record<string, unknown>> = [];
  await page.route("**tiles.basemaps.cartocdn.com/**", (route) => route.abort());
  await page.route("**demotiles.maplibre.org/**", (route) => route.abort());
  await page.route("**photon.komoot.io/**", (route) => route.abort());
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (route.request().method() === "POST" && p.endsWith("/guests")) {
      posts.push(route.request().postDataJSON() as Record<string, unknown>);
      return json({ slug: "geo-cero", name: "Ana Geo", relation: "Visita", expiresAt: null, expiresLabel: "", expiryPreset: "24h", schedule: null, active: true, valid: true, entities: [] });
    }
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true } });
    if (p.endsWith("/devices")) return json(makeDevices(1));
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) return json({ haConnected: true, haVersion: "2026.1", appVersion: "2.23.0", externalUrl: "", counts: { guests: 0, activeGuests: 0, devices: 1, todayAccesses: 0 } });
    return json({});
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.locator("#guest-name-input").fill("Ana Geo");
  await page.locator("#guest-email-input").fill("ana.geo@example.com");
  await page.getByRole("switch", { name: "Limitar por ubicación" }).click();
  await expect(page.locator("#guest-geo-lat")).toBeVisible();

  // Sin punto: ni un POST (pre-fix Number("")===0 creaba el acceso en 0,0).
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-geo-error")).toBeVisible();
  await expect(page.locator("#guest-geo-lat")).toBeFocused();
  expect(posts).toHaveLength(0);

  // Solo lat=0 explícito: sigue faltando lng, el error/foco va a lng.
  await page.locator("#guest-geo-lat").fill("0");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-geo-lng")).toBeFocused();
  expect(posts).toHaveLength(0);

  // 0,0 explícito: válido y se envía como 0 (no como vacío).
  await page.locator("#guest-geo-lng").fill("0");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ geoLat: 0, geoLng: 0, geoRadiusM: 100, email: "ana.geo@example.com" });
});

test("email: requerido y con foco al enviar vacío; inválido no envía; válido va recortado en el POST", async ({ page }) => {
  const posts: Array<Record<string, unknown>> = [];
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (route.request().method() === "POST" && p.endsWith("/guests")) {
      posts.push(route.request().postDataJSON() as Record<string, unknown>);
      return json({ slug: "ana-email", name: "Ana Email", email: "ana.correo@example.com", relation: "Visita", expiresAt: null, expiresLabel: "", expiryPreset: "24h", schedule: null, active: true, valid: true, entities: [] });
    }
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true } });
    if (p.endsWith("/devices")) return json(makeDevices(1));
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) return json({ haConnected: true, haVersion: "2026.1", appVersion: "2.23.0", externalUrl: "", counts: { guests: 0, activeGuests: 0, devices: 1, todayAccesses: 0 } });
    return json({});
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.locator("#guest-name-input").fill("Ana Email");

  // Vacío: error por campo con foco y descripción ARIA, cero POSTs.
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-email-error")).toBeVisible();
  await expect(page.locator("#guest-email-input")).toBeFocused();
  await expect(page.locator("#guest-email-input")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#guest-email-input")).toHaveAttribute("aria-describedby", /guest-email-error/);
  expect(posts).toHaveLength(0);

  // Formato inválido: mismo campo, sigue sin enviar.
  await page.locator("#guest-email-input").fill("no-es-un-correo");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-email-error")).toContainText("correo válido");
  await expect(page.locator("#guest-email-input")).toBeFocused();
  expect(posts).toHaveLength(0);

  // Válido (con espacios): se envía recortado en el payload de creación.
  await page.locator("#guest-email-input").fill("  ana.correo@example.com ");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ name: "Ana Email", email: "ana.correo@example.com" });
});

test("email en edición: viene precargado del acceso y se puede corregir (PUT)", async ({ page }) => {
  const puts: Array<Record<string, unknown>> = [];
  const guest = {
    slug: "ana-editable", name: "Ana Editable", email: "viejo@example.com", relation: "family",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 1, name: "Puerta 001 zona", entityId: "lock.puerta_1", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (route.request().method() === "PUT" && p.endsWith(`/guests/${guest.slug}`)) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(body);
      return json({ ...guest, name: body.name, email: body.email });
    }
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true } });
    if (p.endsWith("/devices")) return json(makeDevices(1));
    if (p.endsWith("/guests")) return json([guest]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) return json({ haConnected: true, haVersion: "2026.1", appVersion: "2.23.0", externalUrl: "", counts: { guests: 1, activeGuests: 1, devices: 1, todayAccesses: 0 } });
    return json({});
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".nav-item", { hasText: "Accesos" }).click();
  await expect(page.locator(".person-row")).toBeVisible();
  await page.getByRole("button", { name: /Editar acceso de Ana Editable/ }).click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.locator("#guest-email-input")).toHaveValue("viejo@example.com");

  await page.locator("#guest-email-input").fill("nuevo@example.com");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toMatchObject({ email: "nuevo@example.com" });
});

test("T3 duplicar: Escape sin tocar nada cierra sin confirm; tras teclear sí confirma", async ({ page }) => {
  const guest = {
    slug: "ana-duplicada", name: "Ana Duplicada", relation: "family",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: true, valid: true, accessStatus: "vigente",
    entities: [{ id: 1, name: "Puerta 001 zona", entityId: "lock.puerta_1", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.route("**/api/giltza/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true } });
    if (p.endsWith("/devices")) return json(makeDevices(1));
    if (p.endsWith("/guests")) return json([guest]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) return json({ haConnected: true, haVersion: "2026.1", appVersion: "2.23.0", externalUrl: "", counts: { guests: 1, activeGuests: 1, devices: 1, todayAccesses: 0 } });
    return json({});
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".nav-item", { hasText: "Accesos" }).click();
  await expect(page.locator(".person-row")).toBeVisible();

  const openDuplicate = async () => {
    await page.getByRole("button", { name: /Más acciones para/ }).click();
    await page.getByRole("menuitem", { name: /Duplicar acceso/ }).click();
    await expect(page.locator(".form-dialog")).toBeVisible();
  };

  // Camino limpio: Escape directo, sin diálogo de descarte (pre-fix el
  // snapshot ausente marcaba el formulario precargado como sucio).
  await openDuplicate();
  await page.keyboard.press("Escape");
  await expect(page.locator(".form-dialog")).toHaveCount(0);
  await expect(page.getByText("¿Descartar cambios?")).toBeHidden();

  // Camino sucio: teclear y Escape sí pide confirmación.
  await openDuplicate();
  await page.locator("#guest-name-input").fill("Copia");
  await page.keyboard.press("Escape");
  await expect(page.getByText("¿Descartar cambios?")).toBeVisible();
  await page.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(page.locator(".form-dialog")).toHaveCount(0);
});

test("T7 preselección: con 3 dispositivos arranca 0 de 3 y Crear sin puerta enfoca el error de dispositivos", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 3);
  await expect(page.locator(".devices-count")).toContainText("0 de 3 seleccionados");
  await page.locator("#guest-name-input").fill("Sin Puerta");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-devices-error")).toBeVisible();
  await expect(page.locator("#guest-devices")).toBeFocused();
  await expect(page.locator(".devices-count")).toContainText("0 de 3 seleccionados");
});

/** T2: tras auto-abrir y enfocar, campo y error quedan dentro del rect
 *  visible del panel sin scroll manual (poll: el scroll es smooth). */
async function expectFieldAndErrorInPanel(page: Page, fieldSel: string, errorSel: string): Promise<void> {
  const panel = page.locator(".form-dialog .create-panel");
  const inside = async () => {
    const [p, f, e] = await Promise.all([
      panel.boundingBox(),
      page.locator(fieldSel).boundingBox(),
      page.locator(errorSel).boundingBox(),
    ]);
    if (!p || !f || !e) return false;
    return f.y >= p.y - 2 && f.y + f.height <= p.y + p.height + 2 && e.y >= p.y - 2 && e.y + e.height <= p.y + p.height + 2;
  };
  await expect.poll(inside, { timeout: 10_000 }).toBe(true);
  await expect(page.locator(fieldSel)).toBeFocused();
  await expect(page.locator(errorSel)).toBeVisible();
}

async function abortMapTiles(page: Page): Promise<void> {
  await page.route("**tiles.basemaps.cartocdn.com/**", (route) => route.abort());
  await page.route("**demotiles.maplibre.org/**", (route) => route.abort());
  await page.route("**photon.komoot.io/**", (route) => route.abort());
}

test("T2 foco visible geo @1280x950/3 y @390x900/100: auto-apertura desplaza panel hasta lat+error", async ({ page }) => {
  for (const [width, count] of [[1280, 3], [390, 100]] as const) {
    await abortMapTiles(page);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await openModal(page, width, count);
    await page.locator("#guest-name-input").fill("Geo Foco");
    await page.locator("#guest-email-input").fill("geo.foco@example.com");
    await page.locator(".device-card [role='switch']").first().click();
    await page.getByRole("switch", { name: "Limitar por ubicación" }).click();
    await expect(page.locator("#guest-geo-lat")).toBeVisible();
    await page.locator(".form-dialog .form-footer .primary-button").click();
    await expectFieldAndErrorInPanel(page, "#guest-geo-lat", "#guest-geo-error");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const discard = page.getByRole("button", { name: "Descartar cambios" });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(page.locator(".form-dialog")).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("T2 foco visible límite @390 y multi @1280/100: error dentro del panel sin scroll manual", async ({ page }) => {
  // Límite inválido en sección colapsada.
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 3);
  await page.locator("#guest-name-input").fill("Limite Foco");
  await page.locator("#guest-email-input").fill("limite.foco@example.com");
  await page.locator(".device-card [role='switch']").first().click();
  const limitsToggle = page.locator(".adv-limits-summary");
  await limitsToggle.click();
  await page.locator("#guest-limit-1").fill("0");
  await limitsToggle.click();
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expectFieldAndErrorInPanel(page, "#guest-limit-1", "#guest-limit-1-error");
  await page.unrouteAll({ behavior: "wait" });

  // Multi sin contraseña con 100 dispositivos.
  await openModal(page, 1280, 100);
  await page.locator("#guest-name-input").fill("Multi Foco");
  await page.locator("#guest-email-input").fill("multi.foco@example.com");
  await page.locator(".device-card [role='switch']").first().click();
  await page.getByRole("switch", { name: "Permitir otros dispositivos con contraseña" }).click();
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expectFieldAndErrorInPanel(page, "#guest-multi-password", "#guest-multi-password-error");
});

test("T2 foco visible rango @390: error de fechas dentro del panel tras auto-abrir horario", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 3);
  await page.locator("#guest-name-input").fill("Rango Foco");
  await page.locator("#guest-email-input").fill("rango.foco@example.com");
  await page.locator(".device-card [role='switch']").first().click();
  await page.locator(".form-dialog [data-slot='toggle-group']").nth(1).locator("button", { hasText: "Personalizada" }).click();
  const toggle = page.locator(".adv-schedule-summary");
  await toggle.click();
  await page.locator("#guest-sch-end-date").fill("2020-01-01");
  await toggle.click();
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expectFieldAndErrorInPanel(page, "#guest-sch-end-date", "#guest-sch-range-error");
});

test("T6 footer fijo: Cancelar junto a Crear en desktop y visible en móvil; switches geo/multi", async ({ page }) => {
  for (const width of [1280, 390]) {
    await abortMapTiles(page);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await openModal(page, width, 1);
    const cancel = page.locator(".form-footer .form-cancel-button");
    const primary = page.locator(".form-footer .primary-button");
    await expect(cancel).toBeVisible();
    await expect(primary).toBeVisible();
    const cb = await cancel.boundingBox();
    const pb = await primary.boundingBox();
    const fb = await page.locator(".form-footer").boundingBox();
    expect(cb).not.toBeNull();
    expect(pb).not.toBeNull();
    // Footer fijo dentro del diálogo: su caja inferior queda dentro del diálogo.
    const dlg = await page.locator(".form-dialog").boundingBox();
    expect((fb as { y: number; height: number }).y + (fb as { height: number }).height).toBeLessThanOrEqual((dlg as { y: number; height: number }).y + (dlg as { height: number }).height + 1);
    if (width === 1280) {
      // Misma fila, Cancelar inmediatamente a la izquierda de Crear.
      expect(Math.abs((cb as { y: number }).y - (pb as { y: number }).y)).toBeLessThanOrEqual(2);
      expect((cb as { x: number; width: number }).x + (cb as { width: number }).width).toBeLessThanOrEqual((pb as { x: number }).x + 1);
    } else {
      // Móvil: columna a ancho completo bajo el diálogo.
      expect((cb as { width: number }).width).toBeGreaterThan(200);
      expect((pb as { width: number }).width).toBeGreaterThan(200);
    }
    // Cancelar con el formulario limpio cierra sin confirmación.
    await cancel.click();
    await expect(page.locator(".form-dialog")).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  }

  // Resúmenes honestos en creación.
  await abortMapTiles(page);
  await openModal(page, 390, 1);
  const geoSwitch = page.getByRole("switch", { name: "Limitar por ubicación" });
  await expect(geoSwitch).toHaveAttribute("aria-checked", "false");
  await geoSwitch.click();
  await expect(geoSwitch).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#guest-geo-lat")).toBeVisible();
  await page.locator("#guest-geo-lat").fill("40.4168");
  await page.locator("#guest-geo-lng").fill("-3.7038");
  await expect(page.locator("#guest-geo-lat")).toHaveValue("40.4168");

  const multiSwitch = page.getByRole("switch", { name: "Permitir otros dispositivos con contraseña" });
  await multiSwitch.click();
  await expect(multiSwitch).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#guest-multi-password")).toBeVisible();
  await page.locator("#guest-multi-password").fill("ClaveSegura1!");
  await page.locator("#guest-multi-password-confirm").fill("ClaveSegura1!");
  await expect(page.locator("#guest-multi-password")).toHaveValue("ClaveSegura1!");
});

test("T6 multi en edición con contraseña existente: el switch nace activado", async ({ page }) => {
  const guest = {
    slug: "ana-multi", name: "Ana Multi", relation: "family",
    expiresAt: null, expiresLabel: "", expiryPreset: "permanent", schedule: null,
    active: true, valid: true, accessStatus: "vigente", allowMultiDevice: true, hasPassword: true,
    entities: [{ id: 1, name: "Puerta 001 zona", entityId: "lock.puerta_1", domain: "lock", service: "unlock", maxUses: null, uses: 0, remaining: null, resetPolicy: null }],
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.route("**/api/giltza/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) return json({ complete: true, missing: [], values: { haUrl: "", externalUrl: "", trustedProxies: "", suggestedProxy: "", haToken: "", managedByAddon: false, localAccountSet: true } });
    if (p.endsWith("/devices")) return json(makeDevices(1));
    if (p.endsWith("/guests")) return json([guest]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) return json({ haConnected: true, haVersion: "2026.1", appVersion: "2.23.0", externalUrl: "", counts: { guests: 1, activeGuests: 1, devices: 1, todayAccesses: 0 } });
    if (p.includes("/devices")) return json({ count: 0, firstBoundAt: null, devices: [] });
    return json({});
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.locator(".nav-item", { hasText: "Accesos" }).click();
  await expect(page.locator(".person-row")).toBeVisible();
  await page.getByRole("button", { name: /Editar acceso de Ana Multi/ }).click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Permitir otros dispositivos con contraseña" })).toHaveAttribute("aria-checked", "true");
});

test("T8 móvil 390: resumen de horario sin ellipsis mostrando las fechas", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 1);
  await page.locator(".form-dialog [data-slot='toggle-group']").nth(1).locator("button", { hasText: "Personalizada" }).click();
  const startDate = await page.locator("#guest-sch-start-date").inputValue();
  const endDate = await page.locator("#guest-sch-end-date").inputValue();
  const summary = page.locator(".adv-schedule-summary");
  await expect(summary).toContainText(startDate);
  await expect(summary).toContainText(endDate);
  // Sin ellipsis: el texto no está recortado (scrollWidth ≈ clientWidth).
  const clipped = await summary.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(clipped).toBeLessThanOrEqual(1);
});

test("Dispositivos UX: chips 3+k visibles sobre la lista, Tab buscador→tarjeta, límites con 10 en el flujo del panel", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 120);

  // Tab desde el buscador cae en la primera tarjeta visible.
  const search = page.locator("#guest-devices-search");
  await search.focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(".device-card [role='switch']").first()).toBeFocused();

  // Seleccionar 5 puertas (sin scroll manual: el test desplaza, no el código).
  for (let i = 0; i < 5; i++) {
    await page.locator(".device-card [role='switch']").nth(i).click();
  }
  await expect(page.locator(".devices-count")).toContainText("5 de 120 seleccionados");
  const chips = page.locator(".selected-chip");
  await expect(chips).toHaveCount(4); // 3 nombres + «+2 más»
  await expect(page.locator(".selected-chip-more")).toContainText("+2 más");
  // Los chips viven por encima de la lista, en el flujo del panel.
  const chipBox = await page.locator(".form-selected-chips").boundingBox();
  const listBox = await page.locator(".device-choice-list--stack").boundingBox();
  expect((chipBox as { y: number }).y).toBeLessThan((listBox as { y: number }).y);
  // Sin scroll anidado: la lista mide su contenido completo.
  expect((listBox as { height: number }).height).toBeGreaterThan(320);

  // 10 seleccionados → límites visibles en el flujo; scrollea el panel.
  for (let i = 5; i < 10; i++) {
    await page.locator(".device-card [role='switch']").nth(i).click();
  }
  const limitsBox = await page.locator(".device-choice-list--stack").evaluate((el) => ({
    clientH: el.clientHeight,
    scrollH: el.scrollHeight,
    overflowY: getComputedStyle(el).overflowY,
  }));
  expect(Math.abs(limitsBox.clientH - limitsBox.scrollH)).toBeLessThanOrEqual(1);
  expect(limitsBox.overflowY).toBe("visible");
  const panelScrollable = await page.locator(".form-dialog .create-panel").evaluate((el) => el.scrollHeight > el.clientHeight);
  expect(panelScrollable).toBe(true);
});

test("T9 errores acumulados: una validación muestra todos los campos y la cabecera enlaza a cada uno", async ({ page }) => {
  await abortMapTiles(page);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 3);
  await page.locator("#guest-name-input").fill("Errores Todos");
  await page.locator("#guest-email-input").fill("errores.todos@example.com");
  // Sin puerta seleccionada (T7) + geo vacío + multi con contraseña débil y distinta.
  await page.getByRole("switch", { name: "Limitar por ubicación" }).click();
  await page.getByRole("switch", { name: "Permitir otros dispositivos con contraseña" }).click();
  await page.locator("#guest-multi-password").fill("debil");
  await page.locator("#guest-multi-password-confirm").fill("otra_cosa");

  await page.locator(".form-dialog .form-footer .primary-button").click();

  // Los cuatro errores por campo están presentes a la vez (antes solo el primero).
  await expect(page.locator("#guest-devices-error")).toBeVisible();
  await expect(page.locator("#guest-geo-error")).toBeVisible();
  await expect(page.locator("#guest-multi-password-error")).toBeVisible();
  await expect(page.locator("#guest-multi-password-confirm-error")).toBeVisible();
  // El foco inicial sigue la prioridad anterior: dispositivos.
  await expect(page.locator("#guest-devices")).toBeFocused();

  // Cabecera con un enlace por error; cada enlace enfoca y hace visible su campo.
  const summary = page.locator(".form-error-summary");
  await expect(summary).toBeVisible();
  await expect(summary.locator("a")).toHaveCount(4);
  await summary.locator("a", { hasText: "La contraseña debe tener" }).click();
  await expect(page.locator("#guest-multi-password")).toBeFocused();
  await expectFieldAndErrorInPanel(page, "#guest-multi-password", "#guest-multi-password-error");

  await summary.locator("a", { hasText: "Activa la ubicación" }).click();
  await expect(page.locator("#guest-geo-lat")).toBeFocused();
  await expect(page.locator("#guest-geo-error")).toBeVisible();

  // Corregir un campo retira su entrada de la cabecera (derivada de formErrs).
  await page.locator("#guest-multi-password").fill("ClaveSegura1!");
  await expect(page.locator(".form-error-summary a")).toHaveCount(3);
});

test("A/R1 Escape con picker abierto (desktop y 390): el 1º cierra solo el picker y el 2º actúa sobre la modal, en limpio y en sucio", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 1280, 3);
  const relationSel = page.locator(".schedule-mode select");
  // El picker es el nativo (sin base-select): en Chromium el select
  // clásico abierto también casa :open, que es justo lo que lee la
  // guardia R1 del trap. Se sondea soporte y se exige si lo hay.
  await page.locator(".form-dialog [data-slot='toggle-group']").nth(1).locator("button", { hasText: "Personalizada" }).click();
  const openPseudoSupported = await relationSel.evaluate((el) => {
    try { el.matches(":open"); return true; } catch { return false; }
  });

  const escapeWithPickerOpen = async (label: string) => {
    const preset = page.locator(".form-dialog [data-slot='toggle-group']").nth(1).locator("button", { hasText: "Personalizada" });
    if ((await preset.getAttribute("aria-pressed")) !== "true") await preset.click();
    await relationSel.click();
    if (openPseudoSupported) {
      await expect.poll(() => relationSel.evaluate((el) => el.matches(":open")), { timeout: 5_000 }).toBe(true);
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // El diálogo sigue presente y sin confirmación de descarte (en limpio
    // el trap lo cerraría; en sucio abriría la confirmación sobre él).
    await expect(page.locator(".form-dialog"), label).toBeVisible();
    await expect(page.getByText("¿Descartar cambios?"), label).toBeHidden();
    await expect(relationSel, label).toBeFocused();
    if (openPseudoSupported) {
      expect(await relationSel.evaluate((el) => el.matches(":open")), label).toBe(false);
    }
  };

  // Recorrido completo en un ancho: limpio (1er Escape solo picker,
  // 2º cierra la modal) y sucio (1º solo picker con valores intactos,
  // 2º sí abre la confirmación de descarte).
  const runScenario = async (w: string) => {
    await escapeWithPickerOpen(`${w}-limpio`);
    // Elegir Personalizada ensucia el formulario: el 2º Escape abre la confirmación.
    await page.keyboard.press("Escape");
    await expect(page.getByText("¿Descartar cambios?"), `${w}-segundo-escape-limpio`).toBeVisible();
    await page.getByRole("button", { name: "Descartar cambios" }).click();
    await expect(page.locator(".form-dialog")).toHaveCount(0);

    await page.locator(".page-heading .primary-button").first().click();
    await expect(page.locator(".form-dialog")).toBeVisible();
    await page.locator("#guest-name-input").fill("Ana Escape");
    await escapeWithPickerOpen(`${w}-sucio`);
    await expect(page.locator("#guest-name-input"), `${w}-valores`).toHaveValue("Ana Escape");
    await expect.poll(() => relationSel.inputValue(), `${w}-valores`).toBe("once");
    await page.keyboard.press("Escape");
    await expect(page.getByText("¿Descartar cambios?"), `${w}-segundo-escape-sucio`).toBeVisible();
    await page.getByRole("button", { name: "Descartar cambios" }).click();
    await expect(page.locator(".form-dialog")).toHaveCount(0);
  };

  await runScenario("1280");
  await page.setViewportSize({ width: 390, height: 900 });
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await runScenario("390");
});

test("B Tab revela el foco: 6ª tarjeta dentro del panel y campo bajo el fold visible sin scroll manual", async ({ page }) => {
  await abortMapTiles(page);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 120);

  // Tabular desde el buscador hasta la 6ª tarjeta: el panel (único
  // scroll, ya sin lista anidada) debe desplazar para revelarla.
  await page.locator("#guest-devices-search").focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  const sixth = page.locator(".device-card [role='switch']").nth(5);
  await expect(sixth).toBeFocused();
  const panelRect = await page.locator(".form-dialog .create-panel").boundingBox();
  await expect.poll(async () => {
    const b = await sixth.boundingBox();
    return !!b && !!panelRect && b.y >= panelRect.y - 2 && b.y + b.height <= panelRect.y + panelRect.height + 2;
  }, { timeout: 10_000 }).toBe(true);

  // Campo bajo el fold del panel: con geo abierta, rebobinar el panel
  // arriba y tabular desde Nombre hasta el radio debe revelarlo.
  await page.keyboard.press("Escape"); // limpio: cierra sin confirmación
  await expect(page.locator(".form-dialog")).toHaveCount(0);
  await openModal(page, 390, 1);
  await page.getByRole("switch", { name: "Limitar por ubicación" }).click();
  await expect(page.locator("#guest-geo-radius")).toBeVisible();
  await page.evaluate(() => {
    const p = document.querySelector(".form-dialog .create-panel");
    if (p) p.scrollTop = 0;
    document.getElementById("guest-name-input")?.focus({ preventScroll: true });
  });
  let reached = false;
  for (let i = 0; i < 80 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = (await page.evaluate(() => document.activeElement?.id)) === "guest-geo-radius";
  }
  expect(reached).toBe(true);
  await expect.poll(async () => {
    const b = await page.locator("#guest-geo-radius").boundingBox();
    return !!b && !!panelRect && b.y >= panelRect.y - 2 && b.y + b.height <= panelRect.y + panelRect.height + 2;
  }, { timeout: 10_000 }).toBe(true);
});

test("B Tab desde tabindex=-1 (fieldset de dispositivos): continúa en orden DOM al siguiente enfocable, no a Cerrar", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 3);
  await page.locator("#guest-name-input").fill("Sin Puerta");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-devices")).toBeFocused();
  await page.keyboard.press("Tab");
  // Siguiente enfocable en orden DOM tras el fieldset: su primera tarjeta
  // (antes el trap saltaba al primer focusable de la lista, el botón Cerrar).
  await expect(page.locator(".device-card [role='switch']").first()).toBeFocused();
  await expect(page.locator(".close-button")).not.toBeFocused();
  // Shift+Tab desde la primera tarjeta vuelve al enfocable anterior en
  // orden DOM: el input de enlace personalizado, justo antes del fieldset
  // (el fieldset tabindex=-1 no es parada de Tab, se salta en ambos sentidos).
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#guest-custom-slug")).toBeFocused();
});

test("D al deseleccionar una puerta se borra su error de límite: no reaparece al reseleccionar hasta nuevo input", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 1);
  await page.locator("#guest-name-input").fill("Limite D");
  await page.locator("#guest-email-input").fill("limite.d@example.com");
  await page.locator("#guest-limit-1").fill("0");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-limit-1-error")).toBeVisible();
  await expect(page.locator(".form-error-summary a")).toHaveCount(1);

  // Deseleccionar: el error (y su entrada en cabecera) desaparece.
  await page.locator(".device-card [role='switch']").first().click();
  await expect(page.locator("#guest-limit-1-error")).toHaveCount(0);
  await expect(page.locator(".form-error-summary")).toBeHidden();

  // Reseleccionar: el límite vuelve vacío y SIN el error viejo…
  await page.locator(".device-card [role='switch']").first().click();
  await expect(page.locator("#guest-limit-1")).toBeVisible();
  await expect(page.locator("#guest-limit-1")).toHaveValue("");
  await expect(page.locator("#guest-limit-1-error")).toHaveCount(0);
  await expect(page.locator(".form-error-summary")).toBeHidden();

  // …hasta un nuevo input inválido, que sí lo muestra de nuevo.
  await page.locator("#guest-limit-1").fill("0");
  await page.locator(".form-dialog .form-footer .primary-button").click();
  await expect(page.locator("#guest-limit-1-error")).toBeVisible();
});

test("Escape en buscador geo: con resultados abiertos cierra solo la lista (diálogo presente, sin confirm, texto intacto); sin resultados sigue al trap", async ({ page }) => {
  await page.route("**tiles.basemaps.cartocdn.com/**", (route) => route.abort());
  await page.route("**demotiles.maplibre.org/**", (route) => route.abort());
  await page.route("**photon.komoot.io/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        features: [
          { type: "Feature", properties: { name: "Calle Mayor", city: "Madrid", country: "España" }, geometry: { type: "Point", coordinates: [-3.7038, 40.4168] } },
        ],
      }),
    });
  });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await openModal(page, 390, 1);

  const openGeoWithResults = async () => {
    await page.getByRole("switch", { name: "Limitar por ubicación" }).click();
    const search = page.locator(".geo-search input");
    await expect(search).toBeVisible();
    await search.fill("Calle Mayor");
    await expect(page.locator(".geo-search-results")).toBeVisible();
    await expect(page.locator(".geo-search-option")).toContainText("Calle Mayor");
    return search;
  };

  // Sin nombre tecleado: el 1er Escape lo consume la lista (diálogo
  // presente, sin confirm). El siguiente, ya sin resultados abiertos, NO
  // lo intercepta el buscador: llega al trap — y como activar la geo ya
  // ensucia el formulario, abre el confirm de descarte.
  const searchClean = await openGeoWithResults();
  await page.keyboard.press("Escape");
  await expect(page.locator(".geo-search-results")).toHaveCount(0);
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.getByText("¿Descartar cambios?")).toBeHidden();
  await expect(searchClean).toHaveValue("Calle Mayor");
  await expect(searchClean).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByText("¿Descartar cambios?")).toBeVisible();
  await page.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(page.locator(".form-dialog")).toHaveCount(0);

  // Sucio: Escape con resultados abiertos no dispara el confirm y los
  // valores tecleados quedan intactos.
  await page.locator(".page-heading .primary-button").first().click();
  await expect(page.locator(".form-dialog")).toBeVisible();
  await page.locator("#guest-name-input").fill("Ana Geo");
  const searchDirty = await openGeoWithResults();
  await page.keyboard.press("Escape");
  await expect(page.locator(".geo-search-results")).toHaveCount(0);
  await expect(page.locator(".form-dialog")).toBeVisible();
  await expect(page.getByText("¿Descartar cambios?")).toBeHidden();
  await expect(page.locator("#guest-name-input")).toHaveValue("Ana Geo");
  await expect(searchDirty).toHaveValue("Calle Mayor");
});