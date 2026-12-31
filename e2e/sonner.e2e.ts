import { test, expect, type Page } from "@playwright/test";

/**
 * Open-request sonner: new pending requests arriving over the console's
 * existing 5s polling raise one toast each (never for the load-time
 * backlog), with working Aceptar/Rechazar wired to the real decision
 * endpoints. Every /api/giltza/** request is mocked via page.route; the
 * mock pending list is mutated by the test to simulate live arrivals.
 */

interface MockRequest {
  id: number;
  status: string;
  guestSlug: string;
  guestName: string;
  entityId: string;
  entityName: string;
  createdAt: string;
  expiresAt: string;
}

const mkReq = (id: number, name: string): MockRequest => ({
  id,
  status: "pending",
  guestSlug: name.toLowerCase().replace(/\s+/g, "-"),
  guestName: name,
  entityId: "lock.puerta_principal",
  entityName: "Puerta principal",
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 240_000).toISOString(),
});

interface MockState {
  pending: MockRequest[];
  decided: MockRequest[];
  decisions: Array<{ id: number; verb: string }>;
  failNextApprove: boolean;
}

async function mockApi(page: Page, state: MockState): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      return json({
        complete: true,
        missing: [],
        values: {
          haUrl: "https://ha.test", haTokenSet: true, externalUrl: "", trustedProxies: "", suggestedProxy: null,
          managedByAddon: false, localAccountSet: true, oidcEnabled: false, oidcIssuerUrl: "", oidcClientId: "",
          oidcClientSecretSet: false, oidcLinked: false, oidcLinkedEmail: "", adminTheme: "sage",
        },
      });
    }
    if (p.endsWith("/devices")) return json([]);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/status")) {
      return json({ haConnected: false, haVersion: null, appVersion: "test", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 } });
    }
    const decide = /\/open-requests\/(\d+)\/(approve|deny)$/.exec(p);
    if (decide) {
      const id = Number(decide[1]);
      const verb = decide[2];
      if (verb === "approve" && state.failNextApprove) {
        state.failNextApprove = false;
        return json({ error: "boom" }, 500);
      }
      state.decisions.push({ id, verb });
      const idx = state.pending.findIndex((r) => r.id === id);
      if (idx >= 0) state.decided.push({ ...state.pending[idx], status: verb === "approve" ? "approved" : "denied" });
      state.pending = state.pending.filter((r) => r.id !== id);
      return json({ success: true });
    }
    if (p.endsWith("/open-requests")) {
      return json({ requests: state.pending, history: state.decided, historyTotal: state.decided.length });
    }
    return json({});
  });
}

test("sonner: new arrival toasts once, reject removes it, error keeps it retryable", async ({ page }) => {
  const state: MockState = { pending: [], decided: [], decisions: [], failNextApprove: false };
  await mockApi(page, state);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

  // Live arrival while the admin sits on Inicio (not Solicitudes).
  state.pending = [mkReq(901, "Ana Ejemplo")];
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1, { timeout: 12_000 });
  await expect(page.locator("[data-sonner-toast]")).toContainText("Ana Ejemplo");
  await expect(page.locator("[data-sonner-toast]")).toContainText("Puerta principal");

  // No duplicates across further polls (poll is 5s; wait past one cycle).
  await page.waitForTimeout(6_000);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);

  // Reject from the toast hits the real decision endpoint shape once.
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Deny" }).click();
  await expect.poll(() => state.decisions).toEqual([{ id: 901, verb: "deny" }]);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 12_000 });

  // A failing approve keeps the toast with an inline error to retry.
  state.pending = [mkReq(902, "Luis Ejemplo")];
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1, { timeout: 12_000 });
  state.failNextApprove = true;
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Approve" }).click();
  await expect(page.locator("[data-sonner-toast]")).toContainText("could not be completed", { timeout: 12_000 });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Approve" }).click();
  await expect.poll(() => state.decisions.filter((d) => d.verb === "approve")).toEqual([{ id: 902, verb: "approve" }]);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 12_000 });
});

test("sonner: load-time backlog seeds the baseline silently (no toast after reload)", async ({ page }) => {
  const state: MockState = { pending: [mkReq(903, "Marta Ejemplo")], decided: [], decisions: [], failNextApprove: false };
  await mockApi(page, state);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".sidebar")).toBeVisible();
  // Past one full poll cycle: backlog must NOT toast.
  await page.waitForTimeout(7_000);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
});
