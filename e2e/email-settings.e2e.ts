import { test, expect, type Page } from "@playwright/test";

/**
 * Email settings (Ajustes → Email tab): SMTP rides on GET/PUT
 * /api/giltza/setup (`values.smtp` / body `{smtp:{...}}`) and the test
 * mail goes to POST /api/giltza/email/test with the CURRENT form values.
 * All /api/giltza/** traffic is mocked (page.route, zero real SMTP).
 * Asserts: password never pre-filled (hasPassword only), an empty
 * password is omitted from the save PUT, the test button sends unsaved
 * values and surfaces success/error inline.
 */

interface SmtpMock {
  host: string;
  port: number | null;
  username: string;
  password: string;
  fromAddress: string;
  fromName: string;
  encryption: string;
}

const state = {
  smtp: {
    host: "smtp.example.com",
    port: 587,
    username: "mailer",
    password: "stored-secret",
    fromAddress: "no-reply@example.com",
    fromName: "Giltza",
    encryption: "starttls",
  } as SmtpMock,
  puts: [] as Array<Record<string, unknown>>,
  tests: [] as Array<Record<string, unknown>>,
};

function setupPayload() {
  return {
    complete: true,
    missing: [] as string[],
    values: {
      haUrl: "https://ha.test",
      haTokenSet: true,
      externalUrl: "",
      trustedProxies: "",
      suggestedProxy: null,
      managedByAddon: false,
      localAccountSet: true,
      oidcEnabled: false,
      oidcIssuerUrl: "",
      oidcClientId: "",
      oidcClientSecretSet: false,
      oidcLinked: false,
      oidcLinkedEmail: "",
      adminTheme: "sage",
      smtp: {
        host: state.smtp.host,
        port: state.smtp.port,
        username: state.smtp.username,
        hasPassword: state.smtp.password !== "",
        fromAddress: state.smtp.fromAddress,
        fromName: state.smtp.fromName,
        encryption: state.smtp.encryption,
      },
    },
  };
}

async function mockApi(page: Page): Promise<void> {
  await page.route("**/api/giltza/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p.endsWith("/auth/status")) return json({ admin: true });
    if (p.endsWith("/setup")) {
      if (route.request().method() === "PUT") {
        const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
        state.puts.push(body);
        const smtp = body.smtp as Partial<SmtpMock> | undefined;
        if (smtp) {
          if (smtp.host !== undefined) state.smtp.host = String(smtp.host ?? "");
          if (smtp.port !== undefined) state.smtp.port = smtp.port === null ? null : Number(smtp.port);
          if (smtp.username !== undefined) state.smtp.username = String(smtp.username ?? "");
          if (smtp.fromAddress !== undefined) state.smtp.fromAddress = String(smtp.fromAddress ?? "");
          if (smtp.fromName !== undefined) state.smtp.fromName = String(smtp.fromName ?? "");
          if (smtp.encryption !== undefined) state.smtp.encryption = String(smtp.encryption);
          if (typeof smtp.password === "string" && smtp.password !== "") state.smtp.password = smtp.password;
        }
      }
      return json(setupPayload());
    }
    if (p.endsWith("/email/test")) {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      state.tests.push(body);
      if (body.to === "fail@example.com") return json({ error: "SMTP unreachable (demo)", code: "smtp_failed" }, 502);
      return json({ success: true, sent: true });
    }
    if (p.endsWith("/devices")) return json([]);
    if (p.endsWith("/guests")) return json([]);
    if (p.endsWith("/activity")) return json([]);
    if (p.endsWith("/open-requests")) return json({ requests: [], history: [], historyTotal: 0 });
    if (p.endsWith("/status")) {
      return json({ haConnected: false, haVersion: null, appVersion: "test", externalUrl: null, counts: { guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 } });
    }
    return json({});
  });
}

test("email settings: masked stored password, save omits empty password, test sends unsaved values with success/error", async ({ page }) => {
  await mockApi(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator(".sidebar .nav-item", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Email" }).click();

  // Loaded from values.smtp; password field EMPTY (never pre-filled),
  // only the hasPassword state shows, via placeholder + hint.
  await expect(page.locator("#settings-email-host")).toHaveValue("smtp.example.com");
  await expect(page.locator("#settings-email-port")).toHaveValue("587");
  await expect(page.locator("#settings-email-username")).toHaveValue("mailer");
  await expect(page.locator("#settings-email-from-address")).toHaveValue("no-reply@example.com");
  // Sender block is explicit: labelled sender name + sender email fields.
  await expect(page.getByLabel("Sender email")).toHaveValue("no-reply@example.com");
  await expect(page.getByLabel("Sender name")).toHaveValue("Giltza");
  await expect(page.locator("#settings-email-password")).toHaveValue("");
  await expect(page.locator("#settings-email-password")).toHaveAttribute("placeholder", /already stored/);
  await expect(page.locator("#settings-email-encryption")).toHaveValue("starttls");

  // Unsaved change: the test button sends the CURRENT form values.
  await page.locator("#settings-email-host").fill("unsaved.example.com");
  await page.locator("#settings-email-test-to").fill("ops@example.com");
  await page.getByRole("button", { name: "Send test email" }).click();
  await expect(page.getByText("Test email sent to ops@example.com.")).toBeVisible();
  expect(state.tests).toHaveLength(1);
  expect(state.tests[0]).toMatchObject({ to: "ops@example.com" });
  expect(state.tests[0]!.smtp).toMatchObject({ host: "unsaved.example.com", port: 587, encryption: "starttls" });
  expect(state.tests[0]!.smtp).not.toHaveProperty("password");

  // Backend failure surfaces inline as an alert, not a bare crash.
  await page.locator("#settings-email-test-to").fill("fail@example.com");
  await page.getByRole("button", { name: "Send test email" }).click();
  await expect(page.locator("#settings-email-test-to-error")).toBeVisible();
  await expect(page.locator("#settings-email-test-to-error")).toContainText("Could not send the test email");

  // Invalid port blocks the save with a field error + focus.
  await page.locator("#settings-email-port").fill("70000");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#settings-email-port-error")).toBeVisible();
  await expect(page.locator("#settings-email-port")).toBeFocused();
  expect(state.puts).toHaveLength(0);

  // Malformed sender email is rejected on its own field too.
  await page.locator("#settings-email-port").fill("2525");
  await page.getByLabel("Sender email").fill("no-es-email");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#settings-email-from-address-error")).toBeVisible();
  await expect(page.locator("#settings-email-from-address")).toBeFocused();
  expect(state.puts).toHaveLength(0);
  await page.getByLabel("Sender email").fill("no-reply@example.com");

  // Valid save: PUT {smtp:{...}} WITHOUT the empty password key.
  await page.locator("#settings-email-port").fill("2525");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Email settings saved.")).toBeVisible();
  expect(state.puts).toHaveLength(1);
  expect(state.puts[0]).toHaveProperty("smtp");
  expect(state.puts[0]!.smtp).toMatchObject({ host: "unsaved.example.com", port: 2525, encryption: "starttls" });
  expect(state.puts[0]!.smtp).not.toHaveProperty("password");
  // Reloaded state: unsaved host now saved, password still masked + stored.
  await expect(page.locator("#settings-email-host")).toHaveValue("unsaved.example.com");
  await expect(page.locator("#settings-email-password")).toHaveValue("");
});
