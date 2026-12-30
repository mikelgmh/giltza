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
  knobColor: string;
  knobShadow: string;
  knobOutlineStyle: string;
  knobWidth: number;
  knobHeight: number;
  fillBg: string;
  fillAlpha: number;
  trackBg: string;
  labelColor: string;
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
    const kc = getComputedStyle(knob);
    const rect = knob.getBoundingClientRect();
    const fillNums = getComputedStyle(grab(".slide-fill")).backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [];
    return {
      knobBg: kc.backgroundColor,
      knobColor: kc.color,
      knobShadow: kc.boxShadow,
      knobOutlineStyle: kc.outlineStyle,
      knobWidth: rect.width,
      knobHeight: rect.height,
      fillBg: getComputedStyle(grab(".slide-fill")).backgroundColor,
      fillAlpha: fillNums.length === 4 ? fillNums[3] : 1,
      trackBg: getComputedStyle(track).backgroundColor,
      labelColor: getComputedStyle(grab(".slide-label")).color,
    };
  });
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

// ── Unlinked-browser gate (stale passkey flag) ──────────────────────────────
// Regression: the localStorage passkey-linked flag was read on mount and
// never reconciled against the server payload, so a browser whose passkey
// credential was deleted/unlinked server-side (passkeyEnrolled=false) still
// rendered the door sliders via passkeyLinkedHere — next to the enroll card.

test("fresh context: unbound approval guest shows the link card and no slider", async ({ page }) => {
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: false,
          passkeyEnrolled: false,
          passkeyCount: 0,
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Device not linked")).toBeVisible();
  await expect(page.getByRole("button", { name: /link this device/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toHaveCount(0);
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
});

const LOCAL_CRED_ID = "credLocal1";
const ELSEWHERE_CRED_ID = "credElsewhere1";
const NEW_CRED_ID = "credNew1";

test("stale passkey flag (passkeyEnrolled=false): enroll card visible, no slider, flag cleared", async ({ page }) => {
  await page.addInitScript((slug) => {
    localStorage.setItem(`giltza.passkey.${slug}`, "1");
  }, SLUG);
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: false,
          passkeyCount: 0,
          passkeyCredentialIds: [],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Create your passkey")).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toHaveCount(0);
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBeNull();
});

test("passkey linked here (local id enrolled server-side): doors visible, no enroll card, ids kept", async ({ page }) => {
  await page.addInitScript(
    (args) => {
      localStorage.setItem(`giltza.passkey.${args.slug}`, JSON.stringify([args.credId]));
    },
    { slug: SLUG, credId: LOCAL_CRED_ID },
  );
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: true,
          passkeyCount: 1,
          passkeyCredentialIds: [LOCAL_CRED_ID],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toBeVisible();
  await expect(page.getByText("Create your passkey")).toHaveCount(0);
  await expect(page.getByText("Link this device with your passkey")).toHaveCount(0);
  // Footer agrees with the doors: linked here via passkey, not "pairing".
  await expect(page.getByText("This device is linked")).toBeVisible();
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBe(JSON.stringify([LOCAL_CRED_ID]));
});

// Regression (owner report): a browser linked BEFORE the enrolled-ids
// binding (legacy giltza.passkey.<slug>="1", which the reader now clears
// as untrusted) whose deviceKey is still bound server-side
// (deviceRegistered=true, e.g. the linking-only tier binds the deviceKey
// under the passkey authorization at link time) rendered BOTH the
// "Link this device with your passkey" card (showPasskeyMissingHere ignored
// deviceRegistered) AND the footer "This device is linked" (which counts
// deviceRegistered), next to the doors (also via deviceRegistered).
test("device already bound server-side (legacy passkey flag): no link card, doors visible, footer linked", async ({ page }) => {
  await page.addInitScript((slug) => {
    localStorage.setItem(`giltza.passkey.${slug}`, "1");
  }, SLUG);
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: true,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: false,
          passkeyEnrolled: true,
          passkeyCount: 1,
          passkeyCredentialIds: [ELSEWHERE_CRED_ID],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Front door")).toBeVisible();
  await expect(page.getByText("This device is linked")).toBeVisible();
  await expect(page.getByText("Link this device with your passkey")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Link with my passkey/ })).toHaveCount(0);
});

// Mirror invariant, per-open tier: a deviceKey bound before passkeys were
// required (deviceRegistered=true) does NOT count as passkey-linked here —
// per-open openings ignore the deviceKey server-side and require an
// assertion — so the link card shows WITHOUT operative door cards and the
// footer must not claim "linked" next to it.
test("per-open legacy device bind without local passkey id: link card, no slider, footer not linked", async ({ page }) => {
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: true,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: true,
          passkeyCount: 1,
          passkeyCredentialIds: [ELSEWHERE_CRED_ID],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Link this device with your passkey")).toBeVisible();
  await expect(page.getByRole("button", { name: /Link with my passkey/ })).toBeVisible();
  await expect(page.getByText("Front door")).toHaveCount(0);
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect(page.getByText("This device is linked")).toHaveCount(0);
});

test("fresh browser, passkey enrolled elsewhere: add-device card, no slider", async ({ page }) => {
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: true,
          passkeyCount: 1,
          passkeyCredentialIds: [ELSEWHERE_CRED_ID],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Link this device with your passkey")).toBeVisible();
  await expect(page.getByRole("button", { name: /Link with my passkey/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toHaveCount(0);
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBeNull();
});

test('legacy flag "1" with enrolled=true but no matching local id: add-device card, no slider, storage cleared', async ({ page }) => {
  await page.addInitScript((slug) => {
    localStorage.setItem(`giltza.passkey.${slug}`, "1");
  }, SLUG);
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: true,
          passkeyCount: 1,
          passkeyCredentialIds: [ELSEWHERE_CRED_ID],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Link this device with your passkey")).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toHaveCount(0);
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBeNull();
});

test("local credential id but server credential deleted (enrolled=false): enroll card, no slider, storage cleared", async ({ page }) => {
  await page.addInitScript(
    (args) => {
      localStorage.setItem(`giltza.passkey.${args.slug}`, JSON.stringify([args.credId]));
    },
    { slug: SLUG, credId: LOCAL_CRED_ID },
  );
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: false,
          passkeyCount: 0,
          passkeyCredentialIds: [],
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Create your passkey")).toBeVisible();
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBeNull();
});

/** Minimal WebAuthn stub: credentials.create/get return a credential whose
 *  toJSON id is the given credential id (the ceremonies then take the
 *  server-returned credentialId, falling back to this id). */
async function mockWebAuthn(page: Page, credId: string): Promise<void> {
  await page.addInitScript((id) => {
    (window as unknown as Record<string, unknown>).PublicKeyCredential = class {};
    const cred = {
      id,
      type: "public-key",
      rawId: id,
      response: { clientDataJSON: "e30", attestationObject: "e30", authenticatorData: "e30", signature: "e30" },
      toJSON() {
        return {
          id,
          type: "public-key",
          rawId: id,
          response: { clientDataJSON: "e30", attestationObject: "e30", authenticatorData: "e30", signature: "e30" },
        };
      },
      getClientExtensionResults: () => ({}),
    };
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create: async () => cred, get: async () => cred },
    });
  }, credId);
}

test("enrollment on this browser stores the new credential id and doors appear", async ({ page }) => {
  let enrolled = false;
  await mockWebAuthn(page, NEW_CRED_ID);
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: enrolled,
          passkeyCount: enrolled ? 1 : 0,
          passkeyCredentialIds: enrolled ? [NEW_CRED_ID] : [],
        }),
      ),
    });
  });
  await page.route("**/api/giltza/guests/*/webauthn/register-options", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ challenge: "Y2hhbGxlbmdl", rp: { id: "localhost" }, user: { id: "dXNlcg", name: "guest" }, excludeCredentials: [] }),
    });
  });
  await page.route("**/api/giltza/guests/*/webauthn/register", async (route) => {
    enrolled = true;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, credentialId: NEW_CRED_ID }),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Create your passkey")).toBeVisible();
  await page.getByRole("button", { name: /Create passkey on this device/ }).click();

  await expect(page.getByText("Front door")).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toBeVisible();
  await expect(page.getByText("This device is linked")).toBeVisible();
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBe(JSON.stringify([NEW_CRED_ID]));
});

test("add-device link on this browser stores the asserted credential id and doors appear", async ({ page }) => {
  await mockWebAuthn(page, ELSEWHERE_CRED_ID);
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: true,
          requirePasskeyToOpen: true,
          passkeyEnrolled: true,
          passkeyCount: 1,
          passkeyCredentialIds: [ELSEWHERE_CRED_ID],
        }),
      ),
    });
  });
  await page.route("**/api/giltza/guests/*/webauthn/authentication-options", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        challenge: "Y2hhbGxlbmdl",
        allowCredentials: [{ id: ELSEWHERE_CRED_ID, type: "public-key" }],
      }),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Link this device with your passkey")).toBeVisible();
  await page.getByRole("button", { name: /Link with my passkey/ }).click();

  await expect(page.getByText("Front door")).toBeVisible();
  await expect(page.getByRole("button", { name: /Request access/ })).toBeVisible();
  await expect(page.getByText("This device is linked")).toBeVisible();
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBe(JSON.stringify([ELSEWHERE_CRED_ID]));
});

test("stale passkey flag with requirePasskey off: link card visible, no slider, flag cleared", async ({ page }) => {
  await page.addInitScript((slug) => {
    localStorage.setItem(`giltza.passkey.${slug}`, "1");
  }, SLUG);
  await mockAccess(page, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        accessPayload({
          linkable: true,
          deviceRegistered: false,
          requireApproval: true,
          requirePasskey: false,
          passkeyEnrolled: false,
          passkeyCount: 0,
        }),
      ),
    });
  });

  await page.goto(`/guest/${SLUG}`);
  await expect(page.getByText("Device not linked")).toBeVisible();
  await expect(page.locator(".slide-track")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((slug) => localStorage.getItem(`giltza.passkey.${slug}`), SLUG))
    .toBeNull();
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

test("knob distinguible del relleno al 50% en claro y oscuro (diseño de referencia)", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    let attempts = 0;
    await page.setViewportSize({ width: 390, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
    await mockAccess(page, async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
    });
    await mockOpen(page, () => {
      attempts++;
    });

    await page.goto(`/guest/${SLUG}`);
    await armSlider(page);

    // Resting label legible over the track in both schemes.
    const rest = await sliderStyles(page);
    expect(contrast(parseRgb(rest.labelColor), parseRgb(rest.trackBg)), `${scheme} label en reposo`).toBeGreaterThanOrEqual(4.5);

    await holdKnobAt(page, 0.5);
    const st = await sliderStyles(page);
    // Solid primary knob over the translucent primary/15 fill composited
    // on the track: the knob surface must stand out from both.
    const track = parseRgb(st.trackBg);
    const fillComposite = parseRgb(st.fillBg).map((v, i) => Math.round(v * st.fillAlpha + track[i] * (1 - st.fillAlpha))) as RGB;
    expect(contrast(parseRgb(st.knobBg), fillComposite), `${scheme} knob vs relleno`).toBeGreaterThanOrEqual(3);
    expect(contrast(parseRgb(st.knobBg), track), `${scheme} knob vs pista`).toBeGreaterThanOrEqual(3);
    expect(contrast(parseRgb(st.knobColor), parseRgb(st.knobBg)), `${scheme} icono vs knob`).toBeGreaterThanOrEqual(3);
    // 56px knob (size-14), measured mid-drag under the scale-105 grip effect.
    expect(st.knobWidth).toBeGreaterThanOrEqual(54);
    expect(st.knobWidth).toBeLessThanOrEqual(60);
    expect(st.knobHeight).toBeGreaterThanOrEqual(54);
    expect(st.knobHeight).toBeLessThanOrEqual(60);

    await page.mouse.up();
    expect(attempts).toBe(0);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("dark guest header: giltza-dark.svg carga (200) y marca/home-label/lead >=4,5:1 sobre el fondo real", async ({ page }) => {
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
      pair(".guest-lead"),
      homeLabel,
      pair(".guest-content h1"),
      pair(".guest-card-head h2"),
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

test("spinner busy: aria-busy mas icono loader >=3:1 sobre el knob (T-3)", async ({ page }) => {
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
      const knob = document.querySelector(".slide-knob") as HTMLElement;
      const svg = knob.querySelector("svg") as SVGElement | null;
      return {
        knobBg: getComputedStyle(knob).backgroundColor,
        iconColor: svg ? getComputedStyle(svg).color : "",
      };
    });
    // Loader icon (currentColor on the primary knob) must read at >=3:1.
    expect(m.iconColor).toBeTruthy();
    expect(contrast(parseRgb(m.iconColor), parseRgb(m.knobBg))).toBeGreaterThanOrEqual(3);

    await page.unrouteAll({ behavior: "wait" });
  }
});

// One generated test per viewport so each stays well inside the 60s test
// timeout while covering desktop (1024) and mobile (390) in both schemes.
// Reference design: the knob shows a single focus-visible ring while
// focused (Tailwind ring-4) and none at rest.
for (const viewportWidth of [1024, 390] as const) {
  test(`foco visible del knob con Tab real: anillo único al enfocar, sin anillo en reposo (viewport ${viewportWidth})`, async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      let attempts = 0;
      await page.setViewportSize({ width: viewportWidth, height: 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "no-preference" });
      await mockAccess(page, async (route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(accessPayload()) });
      });
      // Delayed /open (1.2s): after End jumps to 100% the knob stays
      // focused and busy long enough to measure the focused ring.
      await mockOpen(page, async () => {
        attempts++;
        await new Promise((r) => setTimeout(r, 1200));
      });

      await page.goto(`/guest/${SLUG}`);
      await armSlider(page);

      // Resting (blurred): no spread ring, no outline.
      await page.getByRole("slider").blur();
      let st = await sliderStyles(page);
      expect(st.knobShadow).not.toContain("0px 0px 0px 4px");
      expect(st.knobOutlineStyle).toBe("none");

      expect(await tabToKnob(page)).toBe(true);
      await expect(page.getByRole("slider")).toBeFocused();
      await page.waitForTimeout(600); // ring transition (500ms) settles
      st = await sliderStyles(page);
      expect(st.knobShadow).toContain("0px 0px 0px 4px");

      // Mid-track (~50%) by real keyboard (PageUp twice = +25% each) while
      // :focus-visible still holds.
      await page.keyboard.press("PageUp");
      await page.keyboard.press("PageUp");
      await expect(page.getByRole("slider")).toHaveAttribute("aria-valuenow", "50");
      await page.waitForTimeout(350);
      await expect(page.getByRole("slider")).toBeFocused();
      st = await sliderStyles(page);
      expect(st.knobShadow).toContain("0px 0px 0px 4px");
      expect(attempts).toBe(0);

      // End (100%) by real keyboard: the delayed /open keeps the busy knob
      // focused long enough to measure the ring at 100%.
      await page.keyboard.press("End");
      await expect(page.getByRole("slider")).toHaveAttribute("aria-valuenow", "100");
      await page.waitForTimeout(600);
      await expect(page.getByRole("slider")).toBeFocused();
      st = await sliderStyles(page);
      expect(st.knobShadow).toContain("0px 0px 0px 4px");
      await expect(page.getByText("Front door is open.")).toBeVisible();
      expect(attempts).toBe(1);

      await page.unrouteAll({ behavior: "wait" });
    }
  });
}
