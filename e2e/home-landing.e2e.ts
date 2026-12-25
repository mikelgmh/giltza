import { test, expect, type Page } from "@playwright/test";

/**
 * Standalone public home at `/` (owner request 2026-12-25): without an
 * administrator session the root is the guest landing — the saved
 * accesses of this browser (`giltza.device.<slug>` in localStorage),
 * validated against the public guest-access endpoint. Exactly one live
 * access redirects straight to it, several are listed, none shows the
 * empty state. The administrator sign-in is the header link to `/login`
 * (next to the "Guest access" label); `/login` remains the only place
 * the local username/password (or the one-time legacy HA token) is
 * asked, and a successful sign-in lands on the console at `/`.
 *
 * Every /api/giltza/** request is mocked via page.route; the admin
 * device list carries a distinctive name so a leak through the public
 * home would be visible here. No real HA, no real credentials.
 */

const STRONG = "ClaveSegura1!";
const DOOR_NAME = "DISTINCTIVE-DOOR-LEAK-PROBE";

interface MockState {
  session: boolean;
  devicesCalls: number;
  accesses: Record<string, { valid: boolean; active: boolean; guestName: string }>;
}

const INSTALLED = { haUrl: "https://ha.test", haTokenSet: true, externalUrl: "", trustedProxies: "", suggestedProxy: null, managedByAddon: false, localAccountSet: true };

async function mockApi(page: Page, state: MockState): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: "application/json", headers: extraHeaders, body: JSON.stringify(body) });
    const bodyJson = () => {
      try { return route.request().postDataJSON() as any; } catch { return {}; }
    };

    if (p.endsWith("/auth/status")) {
      return json({ admin: state.session, needsLocalAccount: false, migrationSession: false });
    }
    if (p.endsWith("/auth/login") && method === "POST") {
      const b = bodyJson();
      if (b.username === "owner" && b.password === STRONG) {
        state.session = true;
        return json({ ok: true }, 200, { "Set-Cookie": "session=local-ok; Path=/; HttpOnly" });
      }
      return json({ error: "Invalid username or password", code: "invalid_credentials" }, 401);
    }
    const guestMatch = p.match(/\/guests\/([^/]+)\/access$/);
    if (guestMatch) {
      const rec = state.accesses[decodeURIComponent(guestMatch[1]!)];
      if (!rec) return json({ error: "Guest not found", code: "guest_not_found" }, 404);
      return json({ guestName: rec.guestName, valid: rec.valid, active: rec.active, entities: [] });
    }
    if (p.endsWith("/setup")) {
      return json({ complete: true, missing: [], values: INSTALLED });
    }
    if (p === "/api/giltza/devices") {
      state.devicesCalls++;
      return json([{ id: 1, name: DOOR_NAME, entityId: "lock.front_door", domain: "lock", state: "locked" }]);
    }
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({ haConnected: true, haVersion: "2026.1.0", appVersion: "2.22.0", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 1, todayAccesses: 0 } });
    }
    return json({});
  });
}

function seedAccesses(page: Page, slugs: string[]): Promise<void> {
  return page.addInitScript((list) => {
    for (const slug of list) localStorage.setItem(`giltza.device.${slug}`, `key-${slug}`);
  }, slugs);
}

test("standalone home without session and without saved accesses shows the landing empty state, no login fields, no dashboard data", async ({ page }) => {
  const state: MockState = { session: false, devicesCalls: 0, accesses: {} };
  await mockApi(page, state);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Guest access" })).toBeVisible();
  await expect(page.getByText("Use your personal link to open your doors.")).toBeVisible();
  await expect(page.getByText("No saved access in this browser. Ask the administrator for your personal link.")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  await expect(page.locator(".sidebar")).toHaveCount(0);
  expect(state.devicesCalls).toBe(0);
  await expect(page.getByText(DOOR_NAME)).toHaveCount(0);
});

test("standalone home with exactly one saved access redirects straight to it", async ({ page }) => {
  const state: MockState = { session: false, devicesCalls: 0, accesses: { ana: { valid: true, active: true, guestName: "Ana" } } };
  await mockApi(page, state);
  await seedAccesses(page, ["ana"]);

  await page.goto("/");
  await expect(page).toHaveURL(/\/guest\/ana$/);
  expect(state.devicesCalls).toBe(0);
});

test("standalone home with several saved accesses lists the live ones and filters dead slugs", async ({ page }) => {
  const state: MockState = {
    session: false,
    devicesCalls: 0,
    accesses: {
      ana: { valid: true, active: true, guestName: "Ana" },
      luis: { valid: true, active: true, guestName: "Luis" },
      gone: { valid: false, active: true, guestName: "Gone" },
    },
  };
  await mockApi(page, state);
  await seedAccesses(page, ["ana", "luis", "gone"]);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Guest access" })).toBeVisible();
  await expect(page.getByText("Your passes:")).toBeVisible();
  const ana = page.getByRole("link", { name: "Ana" });
  const luis = page.getByRole("link", { name: "Luis" });
  await expect(ana).toBeVisible();
  await expect(ana).toHaveAttribute("href", "/guest/ana");
  await expect(luis).toBeVisible();
  await expect(luis).toHaveAttribute("href", "/guest/luis");
  await expect(page.getByText("Gone")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect(state.devicesCalls).toBe(0);
  await expect(page.getByText(DOOR_NAME)).toHaveCount(0);
});

test("header sign-in link leads to /login; wrong password is the generic error without cookie, right one lands on the console at /", async ({ page }) => {
  const state: MockState = { session: false, devicesCalls: 0, accesses: {} };
  await mockApi(page, state);

  await page.goto("/");
  const link = page.getByRole("link", { name: "Sign in" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/login");
  await link.click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Home Assistant URL")).toHaveCount(0);
  await expect(page.getByLabel("Access token")).toHaveCount(0);

  await page.getByLabel("Username", { exact: true }).fill("owner");
  await page.getByLabel("Password", { exact: true }).fill("WrongPass1!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Incorrect username or password.")).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  const cookiesAfterWrong = await page.context().cookies();
  expect(cookiesAfterWrong.filter((c) => c.name === "session")).toHaveLength(0);

  await page.getByLabel("Password", { exact: true }).fill(STRONG);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".sidebar")).toBeVisible();
});

test("direct /login with an existing session redirects to the console at / without asking credentials", async ({ page }) => {
  const state: MockState = { session: true, devicesCalls: 0, accesses: {} };
  await mockApi(page, state);

  await page.goto("/login");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveCount(0);
});

test("login link is visible in the header without scroll or horizontal overflow at 390px and desktop", async ({ page }) => {
  const state: MockState = { session: false, devicesCalls: 0, accesses: {} };
  await mockApi(page, state);

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const link = page.getByRole("link", { name: "Sign in" });
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});
