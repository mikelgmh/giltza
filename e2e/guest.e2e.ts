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

async function mockOpen(page: Page, onOpen: () => Promise<void> | void): Promise<void> {
  await page.route("**/api/giltza/open", async (route) => {
    await onOpen();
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

/** Real keyboard Tab until the knob is the active element: this is the
 *  path that matches :focus-visible (programmatic .focus() may not). */
async function tabToKnob(page: Page): Promise<boolean> {
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const onKnob = await page.evaluate(() => document.activeElement?.classList.contains("slide-knob") ?? false);
    if (onKnob) return true;
  }
  return false;
}

type RGB = [number, number, number];

function parseRgb(value: string): RGB {
  const nums = value.match(/[\d.]+/g)?.map(Number) ?? [];
  if (nums.length < 3) throw new Error(`cannot parse colour: ${value}`);
  return [nums[0], nums[1], nums[2]];
}

function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: RGB, b: RGB): number {
  const hi = Math.max(luminance(a), luminance(b));
  const lo = Math.min(luminance(a), luminance(b));
  return (hi + 0.05) / (lo + 0.05);
}

/** Source-over wash toward white at the glare peak alpha. */
function wash(c: RGB, alpha: number): RGB {
  return c.map((v) => Math.round(v + (255 - v) * alpha)) as RGB;
}

function diffColour(src: RGB, bg: RGB): RGB {
  return src.map((v, i) => Math.abs(v - bg[i])) as RGB;
}

interface SliderStyles {
  knobBg: string;
  knobBorder: string;
  knobBorderWidth: string;
  knobColor: string;
  knobShadow: string;
  knobOutlineStyle: string;
  knobWidth: number;
  knobHeight: number;
  fillBg: string;
  trackBg: string;
  baseLabelColor: string;
  fillLabelColor: string;
  glareToken: string;
  glareAfter: { content: string; animationName: string; animationDuration: string; animationPlayState: string; backgroundImage: string; pointerEvents: string };
}

async function sliderStyles(page: Page): Promise<SliderStyles> {
  return page.evaluate(() => {
    const grab = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`missing ${sel}`);
      return el as HTMLElement;
    };
    const knob = grab(".slide-knob");
    const track = grab(".slide-track");
    const guest = grab(".guest-page");
    const kc = getComputedStyle(knob);
    const after = getComputedStyle(track, "::after");
    const rect = knob.getBoundingClientRect();
    return {
      knobBg: kc.backgroundColor,
      knobBorder: kc.borderTopColor,
      knobBorderWidth: kc.borderTopWidth,
      knobColor: kc.color,
      knobShadow: kc.boxShadow,
      knobOutlineStyle: kc.outlineStyle,
      knobWidth: rect.width,
      knobHeight: rect.height,
      fillBg: getComputedStyle(grab(".slide-fill")).backgroundColor,
      trackBg: getComputedStyle(track).backgroundColor,
      baseLabelColor: getComputedStyle(grab(".slide-label")).color,
      fillLabelColor: getComputedStyle(grab(".slide-label-fill")).color,
      glareToken: getComputedStyle(guest).getPropertyValue("--slide-glare").trim(),
      glareAfter: {
        content: after.content,
        animationName: after.animationName,
        animationDuration: after.animationDuration,
        animationPlayState: after.animationPlayState,
        backgroundImage: after.backgroundImage,
        pointerEvents: after.pointerEvents,
      },
    };
  });
}

interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SliderGeometry {
  track: BoxRect;
  knob: BoxRect;
  fill: BoxRect;
  trackBorderTopWidth: number;
}

/** Viewport-relative boxes of track and knob, for ring-clipping geometry:
 *  the track clips with overflow:hidden, so the knob's gaps against the
 *  track padding box (border-box inset by the 1px border) must be >= the
 *  4px total focus-ring spread on every side. */
async function sliderGeometry(page: Page): Promise<SliderGeometry> {
  return page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const track = document.querySelector(".slide-track") as HTMLElement;
    const knob = document.querySelector(".slide-knob") as HTMLElement;
    return {
      track: box(track),
      knob: box(knob),
      fill: box(document.querySelector(".slide-fill") as HTMLElement),
      trackBorderTopWidth: parseFloat(getComputedStyle(track).borderTopWidth),
    };
  });
}

/**
 * Real side gaps around the knob, measured from layout boxes: track inner
 * border (padding box) to knob on left/top/bottom, knob right edge to the
 * track inner right edge, knob right edge to the fill end (the right-hand
 * breathing room against the fill, 0 by construction when the fill width
 * is exactly slideX + left + knobWidth), and fill end to the inner right.
 */
function sideGaps(g: SliderGeometry) {
  const b = g.trackBorderTopWidth;
  const innerRight = g.track.x + g.track.width - b;
  const innerBottom = g.track.y + g.track.height - b;
  return {
    left: g.knob.x - (g.track.x + b),
    top: g.knob.y - (g.track.y + b),
    bottom: innerBottom - (g.knob.y + g.knob.height),
    rightToTrack: innerRight - (g.knob.x + g.knob.width),
    rightKnobToFill: g.fill.x + g.fill.width - (g.knob.x + g.knob.width),
    fillEndToInnerRight: innerRight - (g.fill.x + g.fill.width),
  };
}

/** Assert the unfocused knob breathing room: top 6px, bottom 4px, 4px of
 *  fill visible right of the knob at every position (mirroring the 4px
 *  fill strip left of the knob at rest), and the fill never spilling past
 *  the track padding box. */
async function expectSideGaps(page: Page, where: string, expectedLeft?: number) {
  const gaps = sideGaps(await sliderGeometry(page));
  expect(gaps.top, `${where} top gap`).toBeCloseTo(6, 0);
  expect(gaps.bottom, `${where} bottom gap`).toBeCloseTo(4, 0);
  expect(gaps.rightKnobToFill, `${where} knob-to-fill-end gap`).toBeCloseTo(4, 0);
  expect(gaps.fillEndToInnerRight, `${where} fill inside padding box`).toBeGreaterThanOrEqual(-0.01);
  if (expectedLeft !== undefined) {
    expect(gaps.left, `${where} left gap`).toBeCloseTo(expectedLeft, 0);
  }
  return gaps;
}

type RingSide = "top" | "bottom" | "left" | "right";

interface RingSample {
  side: RingSide;
  layer: "interior" | "exterior";
  /** CSS px relative to the track border-box origin. */
  x: number;
  y: number;
}

/** Sample PNG screenshot pixels at CSS-relative points by decoding the
 *  screenshot in the page itself (no extra dependency): the PNG is loaded
 *  as an Image, drawn to a canvas and read back pixel by pixel. */
async function sampleScreenshotPixels(
  page: Page,
  png: Buffer,
  trackWidth: number,
  trackHeight: number,
  points: RingSample[],
): Promise<RGB[]> {
  return page.evaluate(
    async ({ b64, trackW, trackH, pts }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d canvas context unavailable");
      ctx.drawImage(img, 0, 0);
      const scaleX = img.naturalWidth / trackW;
      const scaleY = img.naturalHeight / trackH;
      return pts.map((p) => {
        const px = Math.min(img.naturalWidth - 1, Math.max(0, Math.floor(p.x * scaleX)));
        const py = Math.min(img.naturalHeight - 1, Math.max(0, Math.floor(p.y * scaleY)));
        const d = ctx.getImageData(px, py, 1, 1).data;
        return [d[0], d[1], d[2]] as [number, number, number];
      });
    },
    { b64: png.toString("base64"), trackW: trackWidth, trackH: trackHeight, pts: points },
  );
}

function colourDistance(a: RGB, b: RGB): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Assert the focused knob ring is complete and unclipped on all four sides
 * in a track screenshot (not just computed styles): the track is 60px tall
 * in every viewport, the knob gaps against the padding box are top 6px /
 * bottom 4px / left and right >= 4px (never below the 4px spread), and a
 * sampled pixel 1px outside the knob reads the interior --primary layer
 * while a pixel 3px outside reads the exterior --card layer on each side,
 * all strictly inside the track border box.
 */
async function expectCompleteRing(
  page: Page,
  styles: SliderStyles,
  png: Buffer,
  where: string,
  atEnd = false,
): Promise<void> {
  const g = await sliderGeometry(page);
  const border = g.trackBorderTopWidth;
  expect(g.track.height, `${where} track height`).toBe(60);
  expect(g.knob.width, `${where} knob width`).toBe(48);
  expect(g.knob.height, `${where} knob height`).toBe(48);

  const gaps = sideGaps(g);
  // Exact design gaps (top 6, bottom 4) and every side >= the 4px spread:
  // nothing the ring paints can fall outside the clipping padding box.
  expect(gaps.top, `${where} top gap`).toBeCloseTo(6, 0);
  expect(gaps.bottom, `${where} bottom gap`).toBeCloseTo(4, 0);
  for (const [side, gap] of [["top", gaps.top], ["bottom", gaps.bottom], ["left", gaps.left], ["right", gaps.rightToTrack]] as const) {
    expect(gap, `${where} ${side} gap >= spread`).toBeGreaterThanOrEqual(3.99);
  }
  // Right-hand symmetry against the fill: the fill ends 4px past the knob
  // right edge at every position (never flush, never past the padding
  // box), and at 100% it lands exactly flush with the inner right edge.
  expect(gaps.rightKnobToFill, `${where} knob-to-fill-end gap`).toBeCloseTo(4, 0);
  expect(gaps.fillEndToInnerRight, `${where} fill inside padding box`).toBeGreaterThanOrEqual(-0.01);
  if (atEnd) {
    expect(gaps.fillEndToInnerRight, `${where} fill flush at 100%`).toBeCloseTo(0, 0);
  }

  const kx = g.knob.x - g.track.x;
  const ky = g.knob.y - g.track.y;
  const cx = kx + g.knob.width / 2;
  const cy = ky + g.knob.height / 2;
  const points: RingSample[] = [
    { side: "top", layer: "interior", x: cx, y: ky - 1 },
    { side: "top", layer: "exterior", x: cx, y: ky - 3 },
    { side: "bottom", layer: "interior", x: cx, y: ky + g.knob.height + 1 },
    { side: "bottom", layer: "exterior", x: cx, y: ky + g.knob.height + 3 },
    { side: "left", layer: "interior", x: kx - 1, y: cy },
    { side: "left", layer: "exterior", x: kx - 3, y: cy },
    { side: "right", layer: "interior", x: kx + g.knob.width + 1, y: cy },
    { side: "right", layer: "exterior", x: kx + g.knob.width + 3, y: cy },
  ];
  for (const p of points) {
    expect(p.x, `${where} ${p.side} ${p.layer} sample inside track`).toBeGreaterThanOrEqual(border);
    expect(p.x, `${where} ${p.side} ${p.layer} sample inside track`).toBeLessThan(g.track.width - border);
    expect(p.y, `${where} ${p.side} ${p.layer} sample inside track`).toBeGreaterThanOrEqual(border);
    expect(p.y, `${where} ${p.side} ${p.layer} sample inside track`).toBeLessThan(g.track.height - border);
  }

  const primary = parseRgb(styles.knobBorder);
  const card = parseRgb(styles.knobBg);
  const pixels = await sampleScreenshotPixels(page, png, g.track.width, g.track.height, points);
  points.forEach((p, i) => {
    const expected = p.layer === "interior" ? primary : card;
    const other = p.layer === "interior" ? card : primary;
    const dExpected = colourDistance(pixels[i], expected);
    const dOther = colourDistance(pixels[i], other);
    // Nearest ring layer wins and stays close to it (generous bound for
    // anti-aliasing at the band edges): a clipped side would read the
    // track/fill background here instead of the ring colour.
    expect(dExpected, `${where} ${p.side} ${p.layer} pixel near ring colour`).toBeLessThanOrEqual(64);
    expect(dExpected, `${where} ${p.side} ${p.layer} pixel is the ${p.layer} layer`).toBeLessThan(dOther);
  });
}

/** Every colour token of a computed box-shadow value, in layer order. */
function shadowColours(shadow: string): RGB[] {
  const matches = [...shadow.matchAll(/rgba?\([^)]+\)/g)];
  if (matches.length === 0) throw new Error(`cannot parse shadow colours: ${shadow}`);
  return matches.map((m) => parseRgb(m[0]));
}

/** Parse a computed colour that may be rgb() or color(srgb r g b / a) with
 *  0-1 float components (what Chromium returns for color-mix results). */
function parseColorValue(value: string): { rgb: RGB; alpha: number } {
  const nums = value.match(/[\d.]+/g)?.map(Number) ?? [];
  if (value.trimStart().startsWith("color(srgb")) {
    return {
      rgb: [Math.round((nums[0] ?? 0) * 255), Math.round((nums[1] ?? 0) * 255), Math.round((nums[2] ?? 0) * 255)] as RGB,
      alpha: nums.length === 4 ? nums[3] : 1,
    };
  }
  return { rgb: parseRgb(value), alpha: nums.length === 4 ? nums[3] : 1 };
}

function glarePeakAlpha(token: string): number {
  const nums = token.match(/[\d.]+/g)?.map(Number) ?? [];
  return nums[nums.length - 1] ?? 0;
}

/** Worst label contrast while the glare peak crosses the glyphs: the
 *  translucent white band sits above both label layers, washing glyph and
 *  background toward white at the token alpha (see giltza.css). */
function worstLabelContrastWithGlare(s: SliderStyles): number {
  const a = glarePeakAlpha(s.glareToken);
  const track = parseRgb(s.trackBg);
  const fill = parseRgb(s.fillBg);
  const overTrack = contrast(wash(diffColour(parseRgb(s.baseLabelColor), track), a), wash(track, a));
  const overFill = contrast(wash(parseRgb(s.fillLabelColor), a), wash(fill, a));
  return Math.min(overTrack, overFill);
}

async function holdKnobAt(page: Page, fractionOfTrack: number): Promise<void> {
  const knob = page.getByRole("slider");
  const knobBox = await knob.boundingBox();
  const trackBox = await page.locator(".slide-track").boundingBox();
  if (!knobBox || !trackBox) throw new Error("slider geometry unavailable");
  const midY = knobBox.y + knobBox.height / 2;
  await page.mouse.move(knobBox.x + knobBox.width / 2, midY);
  await page.mouse.down();
  await page.mouse.move(trackBox.x + trackBox.width * fractionOfTrack, midY, { steps: 12 });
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

test("knob distinguible del relleno al 50% en claro: borde contra el relleno, superficie contra la pista, sin halo", async ({ page }) => {
  let attempts = 0;
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await mockOpen(page, () => {
    attempts++;
  });

  await page.goto(`/guest/${SLUG}`);
  await armSlider(page);
  await holdKnobAt(page, 0.5);

  const s = await sliderStyles(page);
  // Square rounded knob redesign: --card surface with a 2px --primary
  // border and a right-arrow icon. The surface stands out from the blue
  // fill behind it (5,75:1) and the border traces the knob against the
  // light track ahead (5,23:1). No exterior halo ring: the only shadow
  // is the soft diffuse elevation (no spread ring).
  expect(parseRgb(s.knobBg)).not.toEqual(parseRgb(s.fillBg));
  expect(contrast(parseRgb(s.knobBg), parseRgb(s.fillBg))).toBeGreaterThanOrEqual(3);
  expect(contrast(parseRgb(s.knobBorder), parseRgb(s.trackBg))).toBeGreaterThanOrEqual(3);
  expect(contrast(parseRgb(s.knobColor), parseRgb(s.knobBg))).toBeGreaterThanOrEqual(3);
  expect(parseFloat(s.knobBorderWidth)).toBe(2);
  expect(s.knobShadow).not.toContain("0px 0px 0px");
  expect(s.knobShadow).toContain("0px 1px 4px 0px");
  expect(s.knobWidth).toBe(48);
  expect(s.knobHeight).toBe(48);

  await page.mouse.up();
  expect(attempts).toBe(0);
});

test("knob distinguible del relleno al 50% en oscuro: borde contra el relleno, superficie contra la pista, y etiqueta base legible sobre la pista", async ({ page }) => {
  let attempts = 0;
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await mockOpen(page, () => {
    attempts++;
  });

  await page.goto(`/guest/${SLUG}`);
  await armSlider(page);
  await holdKnobAt(page, 0.5);

  const s = await sliderStyles(page);
  // Same square-knob logic in dark: the dark --card surface stands out
  // from the light fill (17,18:1) and the light --primary border traces
  // the knob against the dark track ahead (12,01:1); arrow icon in
  // --primary on the surface. No exterior halo ring (soft diffuse only).
  expect(parseRgb(s.knobBorder)).not.toEqual(parseRgb(s.knobBg));
  expect(contrast(parseRgb(s.knobBg), parseRgb(s.fillBg))).toBeGreaterThanOrEqual(3);
  expect(contrast(parseRgb(s.knobBorder), parseRgb(s.trackBg))).toBeGreaterThanOrEqual(3);
  expect(contrast(parseRgb(s.knobColor), parseRgb(s.knobBg))).toBeGreaterThanOrEqual(3);
  expect(parseFloat(s.knobBorderWidth)).toBe(2);
  expect(s.knobShadow).not.toContain("0px 0px 0px");
  expect(s.knobShadow).toContain("0px 1px 4px 0px");
  expect(s.knobWidth).toBe(48);
  expect(s.knobHeight).toBe(48);

  // Dark base layer in difference mode: the light source (--foreground)
  // over the dark track must stay >=4.5:1 (was 1.29:1 with a dark source).
  const track = parseRgb(s.trackBg);
  const baseGlyph = diffColour(parseRgb(s.baseLabelColor), track);
  expect(contrast(baseGlyph, track)).toBeGreaterThanOrEqual(4.5);

  await page.mouse.up();
  expect(attempts).toBe(0);
});

test("glare presente con movimiento normal y peor caso de etiqueta >=4,5:1 en claro y oscuro", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
    await mockAccess(page, async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
    });
    await mockOpen(page, () => {});

    await page.goto(`/guest/${SLUG}`);
    await armSlider(page);

    const s = await sliderStyles(page);
    expect(s.glareAfter.content).not.toBe("none");
    expect(s.glareAfter.animationName).toBe("slide-glare");
    expect(s.glareAfter.animationDuration).toBe("6s");
    expect(s.glareAfter.backgroundImage).toContain("linear-gradient");
    expect(s.glareAfter.pointerEvents).toBe("none");
    expect(glarePeakAlpha(s.glareToken)).toBeGreaterThan(0);
    // Worst case = band peak over the glyphs, at rest and mid-drag alike.
    expect(worstLabelContrastWithGlare(s)).toBeGreaterThanOrEqual(4.5);

    await holdKnobAt(page, 0.5);
    const midDrag = await sliderStyles(page);
    expect(midDrag.glareAfter.animationName).toBe("slide-glare");
    expect(worstLabelContrastWithGlare(midDrag)).toBeGreaterThanOrEqual(4.5);
    await page.mouse.up();

    await page.unrouteAll({ behavior: "wait" });
  }
});

test("glare ausente con prefers-reduced-motion emulado", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await mockOpen(page, () => {});

  await page.goto(`/guest/${SLUG}`);
  await armSlider(page);

  const s = await sliderStyles(page);
  expect(s.glareAfter.animationName).toBe("none");
});

test("dark guest header: giltza-dark.svg carga (200) y marca/secure/home-label/lead >=4,5:1 sobre el fondo real", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  const logoResponses: number[] = [];
  page.on("response", (r) => {
    if (r.url().includes("giltza-dark.svg")) logoResponses.push(r.status());
  });
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await expect(page.locator(".guest-lead")).toBeVisible();

  // Dark logo variant loads and is the visible one in dark scheme.
  const logo = await page.evaluate(() => {
    const img = document.querySelector("img.brand-logo-dark") as HTMLImageElement | null;
    const light = document.querySelector("img.brand-logo-light") as HTMLImageElement | null;
    return {
      naturalWidth: img?.naturalWidth ?? 0,
      complete: img?.complete ?? false,
      darkDisplay: img ? getComputedStyle(img).display : "missing",
      lightDisplay: light ? getComputedStyle(light).display : "missing",
    };
  });
  expect(logoResponses).toContain(200);
  expect(logo.naturalWidth).toBeGreaterThan(0);
  expect(logo.complete).toBe(true);
  expect(logo.darkDisplay).toBe("block");
  expect(logo.lightDisplay).toBe("none");

  // Computed colour vs the real (nearest opaque ancestor) background.
  // .guest-home-label only renders on the add-on public landing
  // (index.astro, not served by the dev harness), so a probe element with
  // that class is measured inside the real .guest-page dark scope and
  // removed straight away. h1 and card-head strong inherit colour: in
  // dark they must land on --foreground via .guest-page (see giltza.css
  // dark block); pre-fix they measured 1.05:1 / 1.10:1.
  const measured = await page.evaluate(() => {
    const effBg = (start: HTMLElement): string => {
      let el: HTMLElement | null = start;
      while (el) {
        const bg = getComputedStyle(el).backgroundColor;
        const nums = (bg.match(/[\d.]+/g) ?? []).map(Number);
        if (nums.length === 3 || (nums.length === 4 && nums[3] > 0)) return bg;
        el = el.parentElement;
      }
      return "rgb(0, 0, 0)";
    };
    const pair = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) throw new Error(`missing ${sel}`);
      return { name: sel, color: getComputedStyle(el).color, bg: effBg(el) };
    };
    const guest = document.querySelector(".guest-page") as HTMLElement;
    const probe = document.createElement("div");
    probe.className = "guest-home-label";
    probe.textContent = "probe";
    guest.appendChild(probe);
    const homeLabel = { name: ".guest-home-label (probe)", color: getComputedStyle(probe).color, bg: effBg(probe) };
    probe.remove();
    return [
      pair(".brand"),
      pair(".secure-label"),
      pair(".guest-lead"),
      homeLabel,
      pair(".guest-content h1"),
      pair(".guest-card-head strong"),
    ];
  });
  for (const m of measured) {
    expect(contrast(parseRgb(m.color), parseRgb(m.bg)), `${m.name} ${m.color} on ${m.bg}`).toBeGreaterThanOrEqual(4.5);
  }
});

test("dark guest: h2 de instalacion y parrafo del dialogo geo >=4,5:1 sobre card", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  // Mocked /open failure that opens the geo alertdialog (never real HA).
  await page.route("**/api/giltza/open", async (route) => {
    await route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: "Outside the allowed area", code: "outside_area" }),
    });
  });

  const pair = async (sel: string) =>
    page.evaluate((s) => {
      const el = document.querySelector(s) as HTMLElement | null;
      if (!el) throw new Error(`missing ${s}`);
      let bgEl: HTMLElement | null = el;
      let bg = "rgb(0, 0, 0)";
      while (bgEl) {
        const b = getComputedStyle(bgEl).backgroundColor;
        const nums = (b.match(/[\d.]+/g) ?? []).map(Number);
        if (nums.length === 3 || (nums.length === 4 && nums[3] > 0)) { bg = b; break; }
        bgEl = bgEl.parentElement;
      }
      return { name: s, color: getComputedStyle(el).color, bg };
    }, sel);

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();

  // Install card (device already registered): .guest-install h2 inherits
  // the dark .guest-page colour and sits on the card background.
  await page.evaluate(() => { window.dispatchEvent(new Event("beforeinstallprompt")); });
  await expect(page.locator(".guest-install h2")).toBeVisible();
  const installH2 = await pair(".guest-install h2");
  expect(contrast(parseRgb(installH2.color), parseRgb(installH2.bg)), `${installH2.name} ${installH2.color} on ${installH2.bg}`).toBeGreaterThanOrEqual(4.5);

  // Geo dialog: paragraph on the card background after a mocked
  // outside_area failure on a full drag.
  await armSlider(page);
  await dragKnob(page, 0.97);
  await expect(page.locator(".qr-dialog .qr-heading p")).toBeVisible();
  const geoP = await pair(".qr-dialog .qr-heading p");
  expect(contrast(parseRgb(geoP.color), parseRgb(geoP.bg)), `${geoP.name} ${geoP.color} on ${geoP.bg}`).toBeGreaterThanOrEqual(4.5);
});

test("glare pausado con el knob enfocado y en none con reduced-motion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await mockAccess(page, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
  });
  await mockOpen(page, () => {});

  await page.goto(`/guest/${SLUG}`);
  await armSlider(page);
  // Arming moves focus to the knob: focus-within on the track pauses glare.
  await expect(page.getByRole("slider")).toBeFocused();
  let s = await sliderStyles(page);
  expect(s.glareAfter.animationName).toBe("slide-glare");
  expect(s.glareAfter.animationPlayState).toBe("paused");

  // Blurring the knob resumes the animation.
  await page.getByRole("slider").blur();
  s = await sliderStyles(page);
  expect(s.glareAfter.animationPlayState).toBe("running");

  // Refocusing pauses again.
  await page.getByRole("slider").focus();
  s = await sliderStyles(page);
  expect(s.glareAfter.animationPlayState).toBe("paused");

  // Reduced motion still disables it outright (not just paused).
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  s = await sliderStyles(page);
  expect(s.glareAfter.animationName).toBe("none");
});

test("spinner busy: aria-busy mas arco solido >=3:1; el atenuado al 30% no llega a 3:1 (T-3)", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
    await mockAccess(page, async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
    });
    // Slow /open so the busy spinner state is observable.
    await page.route("**/api/giltza/open", async (route) => {
      await new Promise((r) => setTimeout(r, 1200));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, verified: true, verification: "verified" }),
      });
    });

    await page.goto(`/guest/${SLUG}`);
    await armSlider(page);
    await dragKnob(page, 0.97);

    await expect.poll(async () => page.getByRole("slider").getAttribute("aria-busy")).toBe("true");
    await expect(page.locator(".slide-spinner")).toBeVisible();

    const m = await page.evaluate(() => {
      const spinner = document.querySelector(".slide-spinner") as HTMLElement;
      const knob = document.querySelector(".slide-knob") as HTMLElement;
      const sc = getComputedStyle(spinner);
      return {
        knobBg: getComputedStyle(knob).backgroundColor,
        solid: sc.borderTopColor,
        faded: sc.borderLeftColor,
      };
    });
    // Solid arc (--primary, the semantic part with aria-busy)
    // vs the knob surface (--card): 5,75:1 light / 12,01:1 dark.
    expect(contrast(parseColorValue(m.solid).rgb, parseRgb(m.knobBg))).toBeGreaterThanOrEqual(3);
    // Faded 30% arc composited over the knob surface stays under 3:1 in
    // both schemes: decorative trail only, as documented in giltza.css
    // (T-3). Chromium reports the colour-mix faded colour as
    // color(srgb 0-1 floats / alpha), scaled back to 0-255 here.
    const faded = parseColorValue(m.faded);
    const bg = parseRgb(m.knobBg);
    const composited = faded.rgb.map((v, i) => Math.round(v * faded.alpha + bg[i] * (1 - faded.alpha))) as RGB;
    expect(contrast(composited, bg)).toBeLessThan(3);
    expect(contrast(composited, bg)).toBeGreaterThan(1);

    await page.unrouteAll({ behavior: "wait" });
  }
});

// One generated test per viewport so each stays well inside the 60s test
// timeout while covering desktop (1024) and mobile (390) in both schemes.
// Desktop is the regression case: the 56px desktop track left only a 2px
// bottom gap, so the exterior --card layer was clipped by overflow:hidden
// (mobile's 60px track hid it); the track is now 60px everywhere.
for (const viewportWidth of [1024, 390] as const) {
  test(`foco visible de dos capas con Tab real: interior --primary y exterior --card, sin anillo en reposo (viewport ${viewportWidth})`, async ({ page }, testInfo) => {
    for (const scheme of ["light", "dark"] as const) {
      let attempts = 0;
      await page.setViewportSize({ width: viewportWidth, height: 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
      await mockAccess(page, async (route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
      });
      // Delayed /open (1.2s): after End jumps to 100% the knob stays
      // focused and busy long enough to measure the ring at 100% before
      // the confirmed-open state moves focus away.
      await mockOpen(page, async () => {
        attempts++;
        await new Promise((r) => setTimeout(r, 1200));
      });

      await page.goto(`/guest/${SLUG}`);
      await armSlider(page);

      // Resting (blurred): single surface + single 2px border, no spread
      // ring at all, only the soft diffuse shadow.
      await page.getByRole("slider").blur();
      let s = await sliderStyles(page);
      expect(s.knobShadow).not.toContain("0px 0px 0px");
      expect(s.knobShadow).toContain("0px 1px 4px 0px");
      expect(s.knobOutlineStyle).toBe("none");
      expect(s.knobBorderWidth).toBe("2px");
      // Unfocused side gaps at rest: left 4px (border to knob), top 6px,
      // bottom 4px, and 4px of fill past the knob right edge (mirroring
      // the left strip) instead of the fill ending flush with the knob.
      await expectSideGaps(page, `${scheme} rest 0% blurred`, 4);

      expect(await tabToKnob(page)).toBe(true);
      await expect(page.getByRole("slider")).toBeFocused();

      // Two-layer ring mirroring the composed perimeter: first listed (top
      // paint) is the 2px interior spread resolving --primary (the knob
      // background), second is the 4px total exterior spread resolving
      // --card (the knob border); the diffuse elevation shadow follows
      // beneath both with no spread. No outline duplicating the ring.
      // Witness ratios, recomputed from the computed styles, must stay
      // exactly: exterior --card vs fill 5,75:1 light / 17,18:1 dark and
      // interior --primary vs track 5,23:1 light / 12,01:1 dark.
      // (Tema del prototipo shadcn: primario azul #1565c0 en claro; dark
      // neutro #e5e5e5/#262626. Todos los pares ≥5:1, sobre el mínimo 3:1.)
      const witness = scheme === "light" ? { exterior: 5.75, interior: 5.23 } : { exterior: 17.18, interior: 12.01 };
      const expectRingStyles = (styles: SliderStyles, where: string) => {
        expect(styles.knobOutlineStyle).toBe("none");
        expect(styles.knobShadow.match(/0px 0px 0px 2px/g)).toHaveLength(1);
        expect(styles.knobShadow.match(/0px 0px 0px 4px/g)).toHaveLength(1);
        expect(styles.knobShadow).toContain("0px 1px 4px 0px");
        const colours = shadowColours(styles.knobShadow);
        expect(colours).toHaveLength(3);
        expect(colours[0]).toEqual(parseRgb(styles.knobBorder));
        expect(colours[1]).toEqual(parseRgb(styles.knobBg));
        const exteriorRatio = contrast(colours[1], parseRgb(styles.fillBg));
        const interiorRatio = contrast(colours[0], parseRgb(styles.trackBg));
        expect(Number(exteriorRatio.toFixed(2)), `${scheme} ${where} exterior --card vs fill`).toBe(witness.exterior);
        expect(Number(interiorRatio.toFixed(2)), `${scheme} ${where} interior --primary vs track`).toBe(witness.interior);
        expect(styles.knobWidth).toBe(48);
        expect(styles.knobHeight).toBe(48);
        // Glare stays intact and paused while the knob holds keyboard focus.
        expect(styles.glareAfter.animationName).toBe("slide-glare");
        expect(styles.glareAfter.animationPlayState).toBe("paused");
      };

      const captureAndCheckRing = async (where: string, shotName: string, atEnd = false) => {
        // Let the state-swap entrance animation (giltza-swap-in, 180ms) settle:
        // mid-animation the track is scaled and ring pixels/boxes are transient.
        await page.locator(".slide-track").evaluate(async (el) => {
          await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined)));
        });
        const styles = await sliderStyles(page);
        expectRingStyles(styles, where);
        const shot = await page.locator(".slide-track").screenshot({ path: testInfo.outputPath(shotName) });
        await expectCompleteRing(page, styles, shot, `${scheme} ${where}`, atEnd);
      };

      // At rest (0%) the knob sits over the fill: capture + measure the
      // complete ring there, including the bottom side that desktop used
      // to clip.
      await captureAndCheckRing("rest 0%", `knob-focus-${scheme}-${viewportWidth}-rest.png`);

      // Mid-track (~50%) by real keyboard (PageUp twice = +25% each) while
      // :focus-visible still holds: capture + measure the ring straddling
      // fill behind and track ahead. 350ms lets the transform settle.
      await page.keyboard.press("PageUp");
      await page.keyboard.press("PageUp");
      await expect(page.getByRole("slider")).toHaveAttribute("aria-valuenow", "50");
      await page.waitForTimeout(350);
      await expect(page.getByRole("slider")).toBeFocused();
      await captureAndCheckRing("mid-track 50%", `knob-focus-${scheme}-${viewportWidth}-mid.png`);
      expect(attempts).toBe(0);

      // Same 50% position without the ring: blur, re-measure the side gaps
      // (travel is symmetric: left border-to-knob equals knob-to-right
      // inner edge) with no spread shadow, then Tab back to the knob so
      // :focus-visible holds again for the End jump below.
      await page.getByRole("slider").blur();
      s = await sliderStyles(page);
      expect(s.knobShadow).not.toContain("0px 0px 0px");
      const gapsAt50 = await expectSideGaps(page, `${scheme} mid-track 50% blurred`);
      expect(gapsAt50.left, `${scheme} mid-track 50% travel symmetry`).toBeCloseTo(gapsAt50.rightToTrack, 0);
      expect(await tabToKnob(page)).toBe(true);
      await expect(page.getByRole("slider")).toBeFocused();

      // End (100%) by real keyboard: the delayed /open keeps the busy knob
      // focused while the transform settles, so the right-hand gap (4px at
      // max travel) is measured with real ring pixels too. The confirmed
      // open then lands within the expect timeout below.
      await page.keyboard.press("End");
      await expect(page.getByRole("slider")).toHaveAttribute("aria-valuenow", "100");
      await page.waitForTimeout(350);
      await expect(page.getByRole("slider")).toBeFocused();
      await captureAndCheckRing("end 100%", `knob-focus-${scheme}-${viewportWidth}-end.png`, true);
      await expect(page.getByText("Front door is open.")).toBeVisible();
      expect(attempts).toBe(1);

      await page.unrouteAll({ behavior: "wait" });
    }
  });
}
