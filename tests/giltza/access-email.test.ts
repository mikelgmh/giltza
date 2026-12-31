import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

// No load-time unlink (setup-status-api.test.ts pattern): another file may
// already hold the singleton connection; the DB-touching describe below
// closes + unlinks in beforeAll before its first DB import.

afterAll(async () => {
  try {
    const { setMailTransportForTests, resetSentInvitationsForTests } = await import("@/shared/email");
    setMailTransportForTests(null);
    resetSentInvitationsForTests();
    const db = await import("@/db");
    for (const k of ["smtp_host", "smtp_port", "smtp_username", "smtp_password", "smtp_from_address", "smtp_from_name", "smtp_encryption", "external_url", "admin_theme"]) {
      await db.setConfig(k, "");
    }
  } catch {}
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      if (existsSync(f)) unlinkSync(f);
    }
  } catch {}
});

const PASSWORD_SENTINEL = "SMTP-PASSWORD-SENTINEL-xyz";

type CapturedMail = any;

function sampleData(overrides: any = {}) {
  return {
    recipientName: "Lucía",
    devices: [
      { name: "Puerta principal", maxUses: 5, resetPolicy: null },
      { name: "Puerta del garaje", maxUses: null, resetPolicy: "daily" },
      { name: "Acceso al portal", maxUses: null, resetPolicy: null },
    ],
    expiresAt: "2027-01-15 23:59:00",
    expiresLabel: "Personalizado",
    schedule: { mode: "daily", startTime: "08:00", endTime: "22:00" },
    requireApproval: true,
    accessUrl: "https://example.com/guest/slug-123",
    logoCid: "giltza-logo",
    palette: { background: "#f2f9fc", foreground: "#212b36", card: "#fcffff", primary: "#2a4b6d", onPrimary: "#f5fdff", secondary: "#cae4f9", muted: "#e6f0f5", mutedForeground: "#5a656c", border: "#d4e2e9", sageDeep: "#afd2f4" },
    year: 2031,
    ...overrides,
  };
}

describe("access email templates", () => {
  it("invitation: fills devices/expiry/schedule/approval, dynamic year, footer link == button link, no template purple", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    const { html } = renderInvitationEmail(sampleData());
    expect(html).toContain("Lucía");
    expect(html).toContain("Puerta principal");
    expect(html).toContain("5 aperturas en total");
    expect(html).toContain("Puerta del garaje");
    expect(html).toContain("Aperturas ilimitadas · Se reinicia cada día");
    expect(html).toContain("15 de enero de 2027 · 23:59");
    expect(html).toContain("Todos los días, de 08:00 a 22:00");
    expect(html).toContain("Se requiere aprobación del administrador");
    expect(html).toContain("Aprobación necesaria");
    expect(html).toContain("https://example.com/guest/slug-123");
    expect(html).toContain("© 2031 Giltza");
    expect(html).not.toContain("2026 Giltza");
    // Footer link equals the CTA button link.
    const cta = /class="cta" href="([^"]+)"/.exec(html)?.[1];
    const footer = /<span class="url">([^<]+)<\/span>/.exec(html)?.[1];
    expect(cta).toBe("https://example.com/guest/slug-123");
    expect(footer).toBe(cta);
    // Theme-derived colors, original purples gone.
    expect(html).toContain("#2a4b6d");
    for (const purple of ["#6750a4", "#513b83", "#eee8f8", "#e8def5", "#f3eff7", "#f5f1f8", "example.com/invitation"]) {
      expect(html.toLowerCase()).not.toContain(purple);
    }
    // Logo present (CID inline image), not the ⌑ glyph.
    expect(html).toContain('src="cid:giltza-logo"');
    expect(html).not.toContain("⌑");
  });

  it("invitation without approval requirement says so and drops the badge", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    const { html } = renderInvitationEmail(sampleData({ requireApproval: false }));
    expect(html).toContain("No se requiere aprobación del administrador");
    expect(html).not.toContain("Aprobación necesaria");
  });

  it("edited: fills changes + current access, dynamic year, footer link == button link, theme colors", async () => {
    const { renderEditedEmail } = await import("@/shared/email-templates");
    const { html } = renderEditedEmail(sampleData(), [
      { mark: "+", title: "Se ha añadido un dispositivo", detail: "Puerta del garaje · Ahora también puedes solicitar su apertura." },
      { mark: "!", title: "Ahora se requiere aprobación", detail: "Las solicitudes deberán ser aprobadas." },
    ]);
    expect(html).toContain("Tu acceso se ha actualizado.");
    expect(html).toContain("Se ha añadido un dispositivo");
    expect(html).toContain("Puerta principal y Puerta del garaje y Acceso al portal");
    expect(html).toContain("15 de enero de 2027 · 23:59");
    expect(html).toContain("Necesaria para cada apertura");
    expect(html).toContain("© 2031 Giltza");
    const cta = /class="cta" href="([^"]+)"/.exec(html)?.[1];
    const footer = /<span class="url">([^<]+)<\/span>/.exec(html)?.[1];
    expect(footer).toBe(cta);
    expect(html).toContain("#2a4b6d");
    expect(html.toLowerCase()).not.toContain("#6750a4");
    expect(html).toContain('src="cid:giltza-logo"');
  });

  it("escapes recipient/device names (no HTML injection)", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    const { html } = renderInvitationEmail(sampleData({
      recipientName: "<script>alert(1)</script>",
      devices: [{ name: "<img src=x onerror=1>", maxUses: null, resetPolicy: null }],
    }));
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img src=x onerror=1>");
  });

  it("en invitation: lang/subject/heading/CTA, localized month/schedule/uses, footer link == CTA, year/theme/logo intact", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    const { subject, html, text } = renderInvitationEmail(sampleData({ locale: "en" }));
    expect(subject).toBe("Invitation to Giltza · Your access");
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>Invitation to Giltza</title>");
    expect(html).toContain("You've been given access.");
    expect(html).toContain("Shared devices");
    expect(html).toContain("5 openings in total");
    expect(html).toContain("Unlimited openings · Resets every day");
    expect(html).toContain("January 15, 2027");
    expect(html).toContain("Every day, 08:00 to 22:00");
    expect(html).toContain("Administrator approval is required");
    expect(html).toContain("Approval required");
    expect(html).toContain(">View my access&nbsp; →</a>");
    expect(html).toContain("© 2031 Giltza");
    expect(html).toContain("#2a4b6d");
    expect(html).toContain('src="cid:giltza-logo"');
    const cta = /class="cta" href="([^"]+)"/.exec(html)?.[1];
    const footer = /<span class="url">([^<]+)<\/span>/.exec(html)?.[1];
    expect(footer).toBe(cta);
    expect(text).toContain("The invitation expires: January 15, 2027");
    expect(text).not.toContain("{value}");
    expect(text).not.toContain("Te han dado acceso");
  });

  it("ja invitation: lang/subject/heading/CTA and localized date; eu invitation likewise", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    const ja = renderInvitationEmail(sampleData({ locale: "ja" }));
    expect(ja.subject).toContain("招待");
    expect(ja.html).toContain('<html lang="ja">');
    expect(ja.html).toContain("アクセスが与えられました。");
    expect(ja.html).toContain("私のアクセスを見る");
    expect(ja.html).toContain("2027年1月15日");
    expect(ja.html).toContain("23:59");
    expect(ja.html).toContain("管理者の承認が必要です");
    expect(ja.html).not.toContain("Te han dado acceso");
    const eu = renderInvitationEmail(sampleData({ locale: "eu" }));
    expect(eu.subject).toContain("gonbidapena");
    expect(eu.html).toContain('<html lang="eu">');
    expect(eu.html).toContain("Sarera eman dizute.");
    expect(eu.html).toContain("Ikusi nire sarera");
    expect(eu.html).toContain("urtarrilaren");
    expect(eu.html).toContain("Egunero, 08:00tik 22:00ra");
    expect(eu.html).toContain("Administratzailearen onarpena behar da");
  });

  it("edited email renders localized (en + zh) with localized fallback change", async () => {
    const { renderEditedEmail } = await import("@/shared/email-templates");
    const en = renderEditedEmail(sampleData({ locale: "en-US" }), []);
    expect(en.subject).toBe("Your access has been updated · Giltza");
    expect(en.html).toContain('<html lang="en">');
    expect(en.html).toContain("Your access has been updated.");
    expect(en.html).toContain("What has changed");
    expect(en.html).toContain("Your access has been updated");
    expect(en.html).toContain("Required for every opening");
    const cta = /class="cta" href="([^"]+)"/.exec(en.html)?.[1];
    const footer = /<span class="url">([^<]+)<\/span>/.exec(en.html)?.[1];
    expect(footer).toBe(cta);
    const zh = renderEditedEmail(sampleData({ locale: "zh-CN" }), []);
    expect(zh.html).toContain('<html lang="zh">');
    expect(zh.html).toContain("您的访问权限已更新。");
    expect(zh.html).toContain("2027年1月15日");
    expect(zh.text).toContain("变更内容");
  });

  it("localized dynamic formatting: weekday names, once-date, permanent expiry per locale", async () => {
    const { formatScheduleLabel, formatEmailExpiry, formatUsesLabel } = await import("@/shared/email-templates");
    // Custom weekdays Mon(0)..Fri(4): Intl weekday names per locale.
    expect(formatScheduleLabel({ mode: "custom", days: [0, 4], startTime: "08:00", endTime: "22:00" } as any, "en")).toContain("Monday, Friday");
    expect(formatScheduleLabel({ mode: "custom", days: [0, 4], startTime: "08:00", endTime: "22:00" } as any, "ja")).toContain("月曜日, 金曜日");
    expect(formatScheduleLabel({ mode: "custom", days: [0, 4], startTime: "08:00", endTime: "22:00" } as any, "eu")).toContain("astelehena, ostirala");
    expect(formatScheduleLabel({ mode: "custom", days: [0, 4], startTime: "08:00", endTime: "22:00" } as any, "en")).toContain("08:00 to 22:00");
    // Once date localized.
    expect(formatScheduleLabel({ mode: "once", startDate: "2027-01-15", startTime: "08:00", endTime: "22:00" } as any, "en")).toContain("January 15, 2027");
    // Permanent: stored Spanish label only survives in Spanish.
    expect(formatEmailExpiry(null, "Permanente", "es")).toBe("Permanente");
    expect(formatEmailExpiry(null, "Permanente", "en")).toBe("Permanent");
    expect(formatEmailExpiry(null, "Permanente", "ja")).toBe("無期限");
    expect(formatEmailExpiry(null, "", "eu")).toBe("Iraunkorra");
    // Uses singular/plural + reset cadence.
    expect(formatUsesLabel({ name: "x", maxUses: 1, resetPolicy: "weekly" }, "en")).toBe("1 opening in total · Resets every week");
    expect(formatUsesLabel({ name: "x", maxUses: null, resetPolicy: null }, "ja")).toBe("開閉回数無制限");
  });

  it("fallback: no locale and unsupported locale both render Spanish (v1/API compatibility)", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    for (const locale of [undefined, null, "", "ko-KR", "xx", "klingon"]) {
      const { subject, html } = renderInvitationEmail(sampleData({ locale }));
      expect(subject).toBe("Invitación a Giltza · Tu acceso");
      expect(html).toContain('<html lang="es">');
      expect(html).toContain("15 de enero de 2027 · 23:59");
      expect(html).toContain("Todos los días, de 08:00 a 22:00");
    }
  });

  it("resolveEmailLocale maps browser tags to the supported set, else Spanish", async () => {
    const { resolveEmailLocale } = await import("@/shared/email-i18n");
    const cases: Array<[string, string]> = [
      ["en-US", "en"], ["en", "en"], ["pt-BR", "pt"], ["zh-CN", "zh"], ["zh-Hans-CN", "zh"],
      ["de-DE", "de"], ["ja-JP", "ja"], ["eu-ES", "eu"], ["fr-FR", "fr"], ["it-IT", "it"], ["es-MX", "es"],
    ];
    for (const [input, expected] of cases) expect(resolveEmailLocale(input)).toBe(expected);
    for (const input of ["ko", "xx-YY", "", null, undefined, 42]) {
      expect(resolveEmailLocale(input as any)).toBe("es");
    }
  });

  it("all 9 locales render a complete invitation (lang, subject, no leftover placeholders)", async () => {
    const { renderInvitationEmail } = await import("@/shared/email-templates");
    const { EMAIL_LOCALES, getEmailStrings } = await import("@/shared/email-i18n");
    const esKeys = Object.keys(getEmailStrings("es"));
    for (const locale of EMAIL_LOCALES) {
      const strings = getEmailStrings(locale) as Record<string, string>;
      expect(Object.keys(strings).sort()).toEqual([...esKeys].sort(), locale);
      for (const [key, value] of Object.entries(strings)) {
        expect(typeof value, `${locale}.${key}`).toBe("string");
        expect(value.length, `${locale}.${key}`).toBeGreaterThan(0);
      }
    }
    expect(EMAIL_LOCALES).toEqual(["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"]);
    for (const locale of EMAIL_LOCALES) {
      const { subject, html, text } = renderInvitationEmail(sampleData({ locale }));
      expect(html).toContain(`<html lang="${locale}">`);
      expect(subject.length).toBeGreaterThan(3);
      expect(html).not.toContain("{value}");
      expect(html).not.toContain("{name}");
      expect(html).not.toContain("{url}");
      expect(text).not.toContain("{value}");
      expect(html).toContain("Lucía");
      expect(html).toContain("Puerta principal");
      expect(html).toContain("© 2031 Giltza");
      expect(html).toContain("#2a4b6d");
    }
  });

  it("computeAccessChanges localizes titles/details (en, ja) and keeps raw device names", async () => {
    const { computeAccessChanges } = await import("@/shared/email");
    const beforeGuest: any = { requireApproval: false, expiresAt: null, expiresLabel: "Permanente", schedule: null };
    const afterGuest: any = { requireApproval: true, expiresAt: "2027-01-15 23:59:00", expiresLabel: "Personalizado", schedule: { mode: "daily", startTime: "08:00", endTime: "22:00" } };
    const beforeDevices: any[] = [{ id: 1, name: "Puerta principal", maxUses: 3, resetPolicy: null }];
    const afterDevices: any[] = [
      { id: 1, name: "Puerta principal", maxUses: 5, resetPolicy: null },
      { id: 2, name: "Garage", maxUses: null, resetPolicy: null },
    ];
    const en = computeAccessChanges(beforeGuest, beforeDevices, afterGuest, afterDevices, "en");
    expect(en.map((c) => c.title)).toContain("A device has been added");
    expect(en.map((c) => c.title)).toContain("The opening limit has been updated");
    expect(en.map((c) => c.title)).toContain("Approval is now required");
    expect(en.map((c) => c.title)).toContain("The expiry has been updated");
    expect(en.map((c) => c.title)).toContain("The schedule has been updated");
    expect(en.find((c) => c.title.includes("opening limit"))?.detail).toContain("Puerta principal");
    expect(en.find((c) => c.title.includes("opening limit"))?.detail).toContain("From 3 openings to 5 openings.");
    expect(en.find((c) => c.title.includes("expiry"))?.detail).toContain("January 15, 2027");
    expect(en.find((c) => c.title.includes("schedule"))?.detail).toContain("Every day, 08:00 to 22:00");
    const ja = computeAccessChanges(beforeGuest, beforeDevices, afterGuest, afterDevices, "ja-JP");
    expect(ja.map((c) => c.title)).toContain("デバイスが追加されました");
    expect(ja.map((c) => c.title)).toContain("承認が必要になりました");
    expect(ja.find((c) => c.title.includes("上限"))?.detail).toContain("Puerta principal");
    expect(ja.find((c) => c.title.includes("上限"))?.detail).toContain("5回");
    // Spanish default unchanged.
    const es = computeAccessChanges(beforeGuest, beforeDevices, afterGuest, afterDevices);
    expect(es.map((c) => c.title)).toContain("Se ha añadido un dispositivo");
    expect(es.find((c) => c.title.includes("límite"))?.detail).toBe("Puerta principal · De 3 aperturas a 5 aperturas.");
  });

  it("email palette follows the stored admin theme (sage default, never the template purple)", async () => {
    const { getEmailPalette } = await import("@/shared/email-theme");
    expect(getEmailPalette("sage").primary).toBe("#3c5126");
    expect(getEmailPalette("ocean").primary).toBe("#2a4b6d");
    expect(getEmailPalette("violet").primary).toBe("#45436d");
    expect(getEmailPalette("lagoon").primary).toBe("#005555");
    expect(getEmailPalette("amber").primary).toBe("#5f4318");
    expect(getEmailPalette("bogus").primary).toBe("#3c5126");
    expect(getEmailPalette(null).primary).toBe("#3c5126");
  });
});

describe("SMTP settings (write-only password)", () => {
  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
  });

  it("stores settings, never returns the password, empty-password update keeps the old one", async () => {
    const { saveSmtpSettings, getPublicSmtpSettings, getSmtpSettings, sanitizeMailError } = await import("@/shared/email-settings");
    const pub = await saveSmtpSettings({
      host: "smtp.example.invalid",
      port: 587,
      username: "mailer@example.invalid",
      password: PASSWORD_SENTINEL,
      fromAddress: "no-reply@example.invalid",
      fromName: "Giltza",
      encryption: "starttls",
    });
    expect(pub.hasPassword).toBe(true);
    expect(pub.host).toBe("smtp.example.invalid");
    expect(JSON.stringify(pub)).not.toContain(PASSWORD_SENTINEL);
    expect("password" in pub).toBe(false);
    expect(JSON.stringify(await getPublicSmtpSettings())).not.toContain(PASSWORD_SENTINEL);

    // Empty/absent password keeps the stored one.
    const after = await saveSmtpSettings({ host: "smtp2.example.invalid" });
    expect(after.host).toBe("smtp2.example.invalid");
    expect(after.hasPassword).toBe(true);
    expect((await getSmtpSettings()).password).toBe(PASSWORD_SENTINEL);

    // Sanitized errors scrub the password.
    const err = sanitizeMailError(new Error(`535 auth failed for ${PASSWORD_SENTINEL}`), await getSmtpSettings());
    expect(err).not.toContain(PASSWORD_SENTINEL);
    expect(err).toContain("[redacted]");
  });

  it("validates smtp input (port range, encryption allowlist, from address)", async () => {
    const { validateSmtpInput, validateSetupInput } = await import("@/shared/email-settings").then(async (m) => {
      const setup = await import("@/shared/setup");
      return { ...m, validateSetupInput: setup.validateSetupInput };
    });
    expect(validateSmtpInput({ port: 0 }).ok).toBe(false);
    expect(validateSmtpInput({ port: 70000 }).ok).toBe(false);
    expect(validateSmtpInput({ port: "587" }).ok).toBe(false);
    expect(validateSmtpInput({ encryption: "ssl-ish" }).ok).toBe(false);
    expect(validateSmtpInput({ fromAddress: "not-an-email" }).ok).toBe(false);
    expect(validateSmtpInput({ host: "smtp.example.invalid", port: 465, encryption: "tls" }).ok).toBe(true);
    const setupParsed = validateSetupInput({ smtp: { host: "smtp.example.invalid", password: "" } });
    expect(setupParsed.ok).toBe(true);
    if (setupParsed.ok) {
      // Empty password is dropped from the patch (keeps the stored one).
      expect(setupParsed.value.smtp?.password).toBeUndefined();
      expect(setupParsed.value.smtp?.host).toBe("smtp.example.invalid");
    }
  });
});

describe("send-on-create / send-on-edit with a stub transport", () => {
  let db: typeof import("@/db");
  let sent: CapturedMail[];
  let cookies: { get: (n: string) => { value: string } | undefined };

  beforeAll(async () => {
    db = await import("@/db");
    const { setMailTransportForTests, resetSentInvitationsForTests } = await import("@/shared/email");
    resetSentInvitationsForTests();
    sent = [];
    setMailTransportForTests({
      sendMail: async (mail: any) => { sent.push(mail); return { messageId: "stub-1" }; },
    });
    const { saveSmtpSettings } = await import("@/shared/email-settings");
    await saveSmtpSettings({
      host: "smtp.example.invalid", port: 587, username: "mailer@example.invalid",
      password: PASSWORD_SENTINEL, fromAddress: "no-reply@example.invalid", fromName: "Giltza", encryption: "starttls",
    });
    await db.setConfig("external_url", "https://giltza.example.test");
    const { createAdminSession } = await import("@/shared/auth");
    const token = await createAdminSession();
    cookies = { get: (n: string) => (n === "session" ? { value: token } : undefined) };
  });

  it("create with email sends the invitation exactly once (duplicate call deduped)", async () => {
    const { createGuestFromBody } = await import("@/shared/guest-api");
    const door = await db.createEntity("Email Door A", "lock.email_a", "lock", "open");
    const before = sent.length;
    const res = await createGuestFromBody(
      { name: "Email Recipient", email: "Recipient@Example.com", relation: "Visita", entityIds: [door.id] },
      { requestOrigin: "http://localhost:8099" },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.body.email).toBe("recipient@example.com");
    expect(sent.length).toBe(before + 1);
    const mail = sent[sent.length - 1];
    expect(mail.to).toBe("recipient@example.com");
    expect(mail.subject).toContain("Invitación");
    expect(mail.html).toContain("Email Door A");
    expect(mail.html).toContain("https://giltza.example.test/guest/" + res.body.slug);
    expect(mail.html).toContain(`© ${new Date().getFullYear()} Giltza`);
    expect(mail.attachments?.[0]?.cid).toBe("giltza-logo");
    expect(JSON.stringify(mail)).not.toContain(PASSWORD_SENTINEL);

    // Dedupe: a second send for the same slug is dropped.
    const { sendAccessInvitationEmail } = await import("@/shared/email");
    const guest = (await db.getGuestBySlug(res.body.slug))!;
    const dup = await sendAccessInvitationEmail(guest, await db.getGuestEntities(guest.slug), { requestOrigin: "http://localhost:8099" });
    expect(dup.sent).toBe(false);
    expect(dup.reason).toBe("duplicate");
    expect(sent.length).toBe(before + 1);
  });

  it("edit sends the edited-invitation email with the computed changes", async () => {
    const { updateGuestFromBody } = await import("@/shared/guest-api");
    const doorA = await db.createEntity("Email Door B", "lock.email_b", "lock", "open");
    const doorB = await db.createEntity("Email Door C", "lock.email_c", "lock", "open");
    const created = await db.createGuest({ name: "Edited Recipient", email: "edited@example.com", relation: "Visita" });
    await db.setGuestEntities(created.slug, [{ entityId: doorA.id, maxUses: 3 }]);
    const before = sent.length;
    const res = await updateGuestFromBody(created.slug, {
      entityIds: [doorA.id, doorB.id],
      entityLimits: { [doorA.id]: 5 },
      requireApproval: true,
    }, undefined, { requestOrigin: "http://localhost:8099" });
    expect(res.ok).toBe(true);
    expect(sent.length).toBe(before + 1);
    const mail = sent[sent.length - 1];
    expect(mail.to).toBe("edited@example.com");
    expect(mail.html).toContain("Tu acceso se ha actualizado.");
    expect(mail.html).toContain("Se ha añadido un dispositivo");
    expect(mail.html).toContain("Email Door C");
    expect(mail.html).toContain("Se ha actualizado el límite de aperturas");
    expect(mail.html).toContain("Ahora se requiere aprobación");
    expect(mail.html).toContain("Necesaria para cada apertura");
  });

  it("create with emailLocale sends the invitation in that locale; without it stays Spanish (v1)", async () => {
    const { createGuestFromBody } = await import("@/shared/guest-api");
    const door = await db.createEntity("Email Door EN", "lock.email_en", "lock", "open");
    const before = sent.length;
    const res = await createGuestFromBody(
      { name: "English Recipient", email: "english@example.com", entityIds: [door.id], emailLocale: "en-US" },
      { requestOrigin: "http://localhost:8099" },
    );
    expect(res.ok).toBe(true);
    expect(sent.length).toBe(before + 1);
    const mail = sent[sent.length - 1];
    expect(mail.subject).toBe("Invitation to Giltza · Your access");
    expect(mail.html).toContain('<html lang="en">');
    expect(mail.html).toContain("You've been given access.");
    expect(mail.html).toContain("Email Door EN");
    expect(mail.html).toContain("View my access");
    // emailLocale is never persisted on the guest record.
    if (res.ok) expect((res.body as any).emailLocale).toBeUndefined();
  });

  it("edit with emailLocale sends the edited invitation + computed changes in that locale", async () => {
    const { updateGuestFromBody } = await import("@/shared/guest-api");
    const doorA = await db.createEntity("Email Door JA", "lock.email_ja", "lock", "open");
    const doorB = await db.createEntity("Email Door JA2", "lock.email_ja2", "lock", "open");
    const created = await db.createGuest({ name: "Japanese Recipient", email: "japanese@example.com", relation: "Visita" });
    await db.setGuestEntities(created.slug, [{ entityId: doorA.id, maxUses: 3 }]);
    const before = sent.length;
    const res = await updateGuestFromBody(created.slug, {
      entityIds: [doorA.id, doorB.id],
      requireApproval: true,
      emailLocale: "ja",
    }, undefined, { requestOrigin: "http://localhost:8099" });
    expect(res.ok).toBe(true);
    expect(sent.length).toBe(before + 1);
    const mail = sent[sent.length - 1];
    expect(mail.subject).toBe("アクセスが更新されました · Giltza");
    expect(mail.html).toContain('<html lang="ja">');
    expect(mail.html).toContain("デバイスが追加されました");
    expect(mail.html).toContain("Email Door JA2");
    expect(mail.html).toContain("承認が必要になりました");
    expect(mail.html).toContain("私のアクセスを確認する");
  });

  it("no email on the access → no send and no failure", async () => {
    const { createGuestFromBody } = await import("@/shared/guest-api");
    const before = sent.length;
    const res = await createGuestFromBody({ name: "No Mail Person", entityIds: [] }, { requestOrigin: "http://localhost:8099" });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.body.email).toBeNull();
    expect(sent.length).toBe(before);
  });

  it("broken SMTP → create still succeeds (no rollback)", async () => {
    const { setMailTransportForTests } = await import("@/shared/email");
    const { createGuestFromBody } = await import("@/shared/guest-api");
    setMailTransportForTests({
      sendMail: async () => { throw new Error(`535 rejected, password=${PASSWORD_SENTINEL}`); },
    });
    try {
      const res = await createGuestFromBody(
        { name: "Broken SMTP Person", email: "broken@example.com", entityIds: [] },
        { requestOrigin: "http://localhost:8099" },
      );
      expect(res.ok).toBe(true);
      if (res.ok) expect(await db.getGuestBySlug(res.body.slug)).not.toBeNull();
    } finally {
      setMailTransportForTests({
        sendMail: async (mail: any) => { sent.push(mail); return { messageId: "stub-2" }; },
      });
    }
  });

  it("invalid email in create payload is rejected, guest email is editable/clearable via PUT core", async () => {
    const { createGuestFromBody, updateGuestFromBody } = await import("@/shared/guest-api");
    const bad = await createGuestFromBody({ name: "Bad Email", email: "not-an-email", entityIds: [] });
    expect(bad.ok).toBe(false);

    const guest = await db.createGuest({ name: "Clearable", email: "clear@example.com", relation: "Visita" });
    const upd = await updateGuestFromBody(guest.slug, { email: "" });
    expect(upd.ok).toBe(true);
    if (upd.ok) expect(upd.body.email).toBeNull();
    const badUpd = await updateGuestFromBody(guest.slug, { email: "nope" });
    expect(badUpd.ok).toBe(false);
  });

  it("test endpoint: sends with unsaved body settings, sanitizes failures, rejects bad input", async () => {
    const { POST } = await import("@/web/pages/api/giltza/email/test");
    const { setMailTransportForTests } = await import("@/shared/email");
    const before = sent.length;
    const req = new Request("http://localhost/api/giltza/email/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: "admin@example.com",
        smtp: { host: "smtp.unsaved.invalid", port: 465, username: "u", password: PASSWORD_SENTINEL, fromAddress: "from@unsaved.invalid", encryption: "tls" },
      }),
    });
    const res = (await POST({ request: req, cookies, params: {} } as any)) as Response;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(sent.length).toBe(before + 1);
    expect(sent[sent.length - 1].subject).toContain("correo de prueba");
    expect(JSON.stringify(body)).not.toContain(PASSWORD_SENTINEL);
    // Unsaved settings were NOT persisted.
    const { getSmtpSettings } = await import("@/shared/email-settings");
    expect((await getSmtpSettings()).host).not.toBe("smtp.unsaved.invalid");

    // Broken transport → 502 with sanitized error (no credentials).
    setMailTransportForTests({
      sendMail: async () => { throw new Error(`connect failed pass=${PASSWORD_SENTINEL}`); },
    });
    try {
      const req2 = new Request("http://localhost/api/giltza/email/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "admin@example.com" }),
      });
      const res2 = (await POST({ request: req2, cookies, params: {} } as any)) as Response;
      expect(res2.status).toBe(502);
      const body2 = await res2.json();
      expect(body2.code).toBe("smtp_send_failed");
      expect(JSON.stringify(body2)).not.toContain(PASSWORD_SENTINEL);
    } finally {
      setMailTransportForTests({
        sendMail: async (mail: any) => { sent.push(mail); return { messageId: "stub-3" }; },
      });
    }

    // Bad recipient → 400.
    const req3 = new Request("http://localhost/api/giltza/email/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "nope" }),
    });
    const res3 = (await POST({ request: req3, cookies, params: {} } as any)) as Response;
    expect(res3.status).toBe(400);
  });

  it("test endpoint honours emailLocale and falls back to Spanish for unsupported locales", async () => {
    const { POST } = await import("@/web/pages/api/giltza/email/test");
    const mk = (emailLocale?: string) => new Request("http://localhost/api/giltza/email/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "admin@example.com", ...(emailLocale ? { emailLocale } : {}) }),
    });
    let before = sent.length;
    const enRes = (await POST({ request: mk("en"), cookies, params: {} } as any)) as Response;
    expect(enRes.status).toBe(200);
    expect(sent.length).toBe(before + 1);
    expect(sent[sent.length - 1].subject).toBe("Giltza — test email");
    expect(sent[sent.length - 1].html).toContain('<html lang="en">');
    expect(sent[sent.length - 1].html).toContain("This is a test email.");
    before = sent.length;
    const badRes = (await POST({ request: mk("ko-KR"), cookies, params: {} } as any)) as Response;
    expect(badRes.status).toBe(200);
    expect(sent[sent.length - 1].subject).toBe("Giltza — correo de prueba");
    expect(sent[sent.length - 1].html).toContain('<html lang="es">');
    expect(before).toBe(sent.length - 1);
  });
});
