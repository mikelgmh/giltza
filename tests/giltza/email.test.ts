import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import path from "path";
import {
  EMAIL_TEST_PATH,
  SETUP_PATH,
  buildSmtpSavePayload,
  buildSmtpTestPayload,
  emptySmtpSettings,
  isValidEmailAddress,
  isValidSmtpPort,
  normalizeSmtpSettings,
  smtpFormFromSettings,
  smtpFormIsDirty,
  type SmtpSettings,
  type SmtpSettingsForm,
} from "../../src/web/lib/email";

const saved: SmtpSettings = {
  host: "smtp.example.com",
  port: 587,
  username: "mailer",
  fromAddress: "no-reply@example.com",
  fromName: "Giltza",
  hasPassword: true,
};

function form(overrides: Partial<SmtpSettingsForm> = {}): SmtpSettingsForm {
  return {
    host: "smtp.example.com",
    port: "587",
    username: "mailer",
    password: "",
    fromAddress: "no-reply@example.com",
    fromName: "Giltza",
    encryption: "starttls",
    ...overrides,
  };
}

describe("guest email validation (access dialog)", () => {
  test("accepts ordinary addresses, trimming surrounding whitespace", () => {
    expect(isValidEmailAddress("  jane.doe+guest@example.co.uk ")).toBe(true);
    expect(isValidEmailAddress("a@b.co")).toBe(true);
  });

  test("rejects empty and malformed addresses (required in the UI)", () => {
    for (const bad of ["", "   ", "jane", "jane@", "@example.com", "jane@example", "jane doe@example.com", "jane@exa mple.com", "jane..doe@example.com"]) {
      expect(isValidEmailAddress(bad), bad).toBe(false);
    }
    expect(isValidEmailAddress(null)).toBe(false);
    expect(isValidEmailAddress(undefined)).toBe(false);
  });
});

describe("SMTP settings normalization (masked password)", () => {
  test("never copies a password out of a server payload; hasPassword carries the state", () => {
    const settings = normalizeSmtpSettings({ ...saved, password: "should-not-leak" });
    expect(settings.hasPassword).toBe(true);
    expect(settings).not.toHaveProperty("password");
    const f = smtpFormFromSettings(settings);
    expect(f.password).toBe("");
    expect(f.host).toBe("smtp.example.com");
    expect(f.port).toBe("587");
  });

  test("tolerates wrappers and alias keys; encryption only when exposed", () => {
    const wrapped = normalizeSmtpSettings({
      settings: { smtpHost: "mail.test", smtpPort: "2525", user: "u", fromEmail: "a@b.co", senderName: "N", passwordSet: true, encryption: "ssl" },
    });
    expect(wrapped).toEqual({
      host: "mail.test",
      port: 2525,
      username: "u",
      fromAddress: "a@b.co",
      fromName: "N",
      hasPassword: true,
      encryption: "tls",
    });
    expect(normalizeSmtpSettings({ host: "h" }).encryption).toBeUndefined();
    expect(normalizeSmtpSettings(null)).toEqual(emptySmtpSettings());
  });

  test("unwraps the final backend shape: GET /setup → values.smtp", () => {
    const setupPayload = {
      complete: true,
      missing: [],
      values: {
        externalUrl: "",
        smtp: { host: "smtp.example.com", port: 587, username: "mailer", hasPassword: true, fromAddress: "no-reply@example.com", fromName: "Giltza", encryption: "starttls" },
      },
    };
    expect(normalizeSmtpSettings(setupPayload)).toEqual({ ...saved, encryption: "starttls" });
  });
});

describe("SMTP save payload (PUT /setup {smtp:{...}})", () => {
  test("sends the full current smtp object and omits an empty (unchanged) password", () => {
    expect(buildSmtpSavePayload(form(), saved)).toEqual({
      smtp: {
        host: "smtp.example.com",
        port: 587,
        username: "mailer",
        fromAddress: "no-reply@example.com",
        fromName: "Giltza",
      },
    });
    expect(smtpFormIsDirty(form(), saved)).toBe(false);
    expect(smtpFormIsDirty(form({ host: " other.example.com " }), saved)).toBe(true);
  });

  test("includes a typed password, a cleared port as null, and encryption only when exposed", () => {
    expect(buildSmtpSavePayload(form({ password: "new-secret" }), saved).smtp.password).toBe("new-secret");
    expect(buildSmtpSavePayload(form({ port: "" }), saved).smtp.port).toBeNull();
    expect(buildSmtpSavePayload(form({ encryption: "tls" }), saved).smtp).not.toHaveProperty("encryption");
    const withEncryption: SmtpSettings = { ...saved, encryption: "starttls" };
    expect(buildSmtpSavePayload(form({ encryption: "tls" }), withEncryption).smtp.encryption).toBe("tls");
    expect(smtpFormIsDirty(form({ password: "new-secret" }), saved)).toBe(true);
    expect(smtpFormIsDirty(form({ encryption: "tls" }), withEncryption)).toBe(true);
  });

  test("port validation: empty ok, otherwise 1-65535 integer", () => {
    expect(isValidSmtpPort("")).toBe(true);
    expect(isValidSmtpPort("587")).toBe(true);
    expect(isValidSmtpPort("0")).toBe(false);
    expect(isValidSmtpPort("65536")).toBe(false);
    expect(isValidSmtpPort("58.7")).toBe(false);
    expect(isValidSmtpPort("abc")).toBe(false);
  });
});

describe("SMTP test-email payload (current, unsaved form values)", () => {
  test("sends the form as typed, omitting an empty password", () => {
    const payload = buildSmtpTestPayload("  ops@example.com ", form({ host: " unsaved.example.com ", password: "" }), saved);
    expect(payload.to).toBe("ops@example.com");
    expect(payload.smtp).toEqual({
      host: "unsaved.example.com",
      port: 587,
      username: "mailer",
      fromAddress: "no-reply@example.com",
      fromName: "Giltza",
    });
  });

  test("includes a typed password (and encryption only when the backend exposed it)", () => {
    const withEncryption: SmtpSettings = { ...saved, encryption: "starttls" };
    const payload = buildSmtpTestPayload("ops@example.com", form({ password: "typed", encryption: "none" }), withEncryption);
    expect(payload.smtp.password).toBe("typed");
    expect(payload.smtp.encryption).toBe("none");
  });

  test("carries the sender's active UI locale as emailLocale when provided, omits it otherwise", () => {
    expect(buildSmtpTestPayload("ops@example.com", form(), saved, "ja").emailLocale).toBe("ja");
    expect(buildSmtpTestPayload("ops@example.com", form(), saved).emailLocale).toBeUndefined();
  });
});

describe("email seam endpoints (coordinator reconciliation point)", () => {
  test("paths follow the final backend contract", () => {
    expect(SETUP_PATH).toBe("/api/giltza/setup");
    expect(EMAIL_TEST_PATH).toBe("/api/giltza/email/test");
  });
});

// The dialog/settings wiring lives in the AccessConsole monolith; assert the
// load-bearing contracts in source (same style as other source-level tests).
describe("AccessConsole email wiring", () => {
  const src = readFileSync(path.resolve("src/web/components/AccessConsole.vue"), "utf-8");

  test("new/edit dialog has a required, validated email field", () => {
    expect(src).toContain('id="guest-email-input"');
    expect(src).toContain('v-model="guestEmail"');
    expect(src).toContain('type="email"');
    expect(src).toContain("c.form.emailRequired");
    expect(src).toContain("c.form.emailInvalid");
    expect(src).toContain("formErrs.email ? 'guest-email-hint guest-email-error'");
  });

  test("create and edit payloads both send `email`; edit prefills it from the guest", () => {
    expect(src.match(/email: guestEmail\.value\.trim\(\)/g)?.length).toBe(2);
    expect(src).toContain('guestEmail.value = person.email ?? ""');
  });

  test("create/edit/test payloads send the active UI locale (lang ref) as emailLocale", () => {
    // `lang` is the active locale from useI18n(): in-app override (cookie)
    // wins, otherwise the browser language mapped to a supported locale.
    expect(src.match(/emailLocale: lang\.value/g)?.length).toBe(2);
  });

  test("settings Email section: masked password, own save + test actions", () => {
    expect(src).toContain('TabsTrigger value="email"');
    expect(src).toContain('id="settings-email-password"');
    expect(src).toContain("smtpSaved.hasPassword ? t('c.set.email.passwordSet')");
    expect(src).toContain("buildSmtpSavePayload(smtpForm.value, smtpSaved.value)");
    expect(src).toContain("buildSmtpTestPayload(to, smtpForm.value, smtpSaved.value, lang.value)");
    expect(src).toContain('id="settings-email-test-to"');
    expect(src).toContain("c.set.email.testSent");
    expect(src).toContain("c.set.email.testError");
  });
});
