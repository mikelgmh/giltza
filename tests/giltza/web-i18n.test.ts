import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "fs";
import path from "path";

// Web-console dictionaries (Vue i18n, `src/web/i18n/`): ES and EN must stay
// in lockstep so no new literal is ever missing a translation.
describe("web i18n parity (es/en)", () => {
  const dir = path.resolve("src/web/i18n");
  const es = JSON.parse(readFileSync(path.join(dir, "es.json"), "utf-8")) as Record<string, string>;
  const en = JSON.parse(readFileSync(path.join(dir, "en.json"), "utf-8")) as Record<string, string>;

  const esKeys = Object.keys(es).sort();
  const enKeys = Object.keys(en).sort();

  it("has identical key sets in both languages", () => {
    expect(enKeys).toEqual(esKeys);
  });

  it("covers every literal added by the giltza batch", () => {
    const added = [
      "c.row.qr",
      "c.row.regenerate",
      "c.row.regenerateConfirm",
      "c.qr.title",
      "c.qr.copy",
      "c.qr.close",
      "c.dev.rename",
      "c.dev.saveName",
      "c.n.linkCopied",
      "c.n.linkRegenerated",
      "c.n.regenerateError",
      "c.n.deviceRenamed",
      "c.n.renameError",
    ];
    for (const key of added) {
      expect(esKeys).toContain(key);
      expect(enKeys).toContain(key);
      expect(es[key]).toBeString();
      expect(en[key]).toBeString();
      expect(es[key]!.length).toBeGreaterThan(0);
      expect(en[key]!.length).toBeGreaterThan(0);
    }
  });

  it("carries the welcome-card keys in ALL nine locales (home hero + dismiss)", () => {
    const welcomeKeys = ["c.welcome.title", "c.welcome.body", "c.welcome.dismiss", "c.addPerson"];
    for (const lang of ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"]) {
      const dict = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), "utf-8")) as Record<string, string>;
      for (const key of welcomeKeys) {
        expect(dict[key], `${lang}: ${key}`).toBeString();
        expect(dict[key]!.length, `${lang}: ${key}`).toBeGreaterThan(0);
      }
      // The hero title/body render pre-line: the line break must survive.
      expect(dict["c.welcome.title"]).toContain("\n");
      expect(dict["c.welcome.body"]).toContain("\n");
    }
  });

  it("carries the approval-notification keys in ALL nine locales (server notify builder)", () => {
    const notifyKeys = [
      "notify.approval.title",
      "notify.approval.message",
      "notify.approval.consoleHint",
      "notify.approval.approve",
      "notify.approval.deny",
    ];
    for (const lang of ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"]) {
      const dict = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), "utf-8")) as Record<string, string>;
      for (const key of notifyKeys) {
        expect(dict[key], `${lang}: ${key}`).toBeString();
        expect(dict[key]!.length, `${lang}: ${key}`).toBeGreaterThan(0);
      }
      // The placeholders the builder interpolates must survive translation.
      expect(dict["notify.approval.message"]).toContain("{door}");
      expect(dict["notify.approval.message"]).toContain("{id}");
      expect(dict["notify.approval.consoleHint"]).toContain("{url}");
    }
  });

  it("carries the sibling-notification keys in ALL nine locales (server notify builders)", () => {
    const siblingKeys = [
      "notify.openSuccess.title",
      "notify.openSuccess.message",
      "notify.openSuccess.verified",
      "notify.openSuccess.unverified",
      "notify.openFailure.title",
      "notify.openFailure.message",
      "notify.firstBind.title",
      "notify.firstBind.message",
      "notify.firstBind.messageNamed",
      "notify.expiringSoon.title",
      "notify.expiringSoon.message",
    ];
    for (const lang of ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"]) {
      const dict = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), "utf-8")) as Record<string, string>;
      for (const key of siblingKeys) {
        expect(dict[key], `${lang}: ${key}`).toBeString();
        expect(dict[key]!.length, `${lang}: ${key}`).toBeGreaterThan(0);
      }
      // The placeholders the builders interpolate must survive translation.
      expect(dict["notify.openSuccess.message"]).toContain("{door}");
      expect(dict["notify.openSuccess.message"]).toContain("{how}");
      expect(dict["notify.openSuccess.message"]).toContain("{slug}");
      expect(dict["notify.openFailure.message"]).toContain("{door}");
      expect(dict["notify.openFailure.message"]).toContain("{code}");
      expect(dict["notify.openFailure.message"]).toContain("{slug}");
      expect(dict["notify.firstBind.message"]).toContain("{slug}");
      expect(dict["notify.firstBind.messageNamed"]).toContain("{name}");
      expect(dict["notify.firstBind.messageNamed"]).toContain("{slug}");
      expect(dict["notify.expiringSoon.message"]).toContain("{name}");
      expect(dict["notify.expiringSoon.message"]).toContain("{slug}");
      expect(dict["notify.expiringSoon.message"]).toContain("{expiresAt}");
    }
  });

  it("carries the public-reachability banner keys in ALL nine locales", () => {
    const pubKeys = [
      "c.pub.ok",
      "c.pub.mismatch",
      "c.pub.unreachable",
      "c.pub.notConfigured",
      "c.pub.savedNotVerified",
      "c.pub.retry",
      "c.pub.checking",
      "c.pub.doc",
    ];
    for (const lang of ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"]) {
      const dict = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), "utf-8")) as Record<string, string>;
      for (const key of pubKeys) {
        expect(dict[key], `${lang}: ${key}`).toBeString();
        expect(dict[key]!.length, `${lang}: ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it("carries the access-email + SMTP settings keys in ALL nine locales", () => {
    const emailKeys = [
      "c.form.email",
      "c.form.emailPh",
      "c.form.emailHint",
      "c.form.emailRequired",
      "c.form.emailInvalid",
      "c.set.tab.email",
      "c.set.email.title",
      "c.set.email.sub",
      "c.set.email.host",
      "c.set.email.port",
      "c.set.email.username",
      "c.set.email.password",
      "c.set.email.passwordPh",
      "c.set.email.passwordSet",
      "c.set.email.passwordHint",
      "c.set.email.passwordSetHint",
      "c.set.email.fromAddress",
      "c.set.email.fromName",
      "c.set.email.encryption",
      "c.set.email.saved",
      "c.set.email.loadError",
      "c.set.email.testTitle",
      "c.set.email.testTo",
      "c.set.email.testSend",
      "c.set.email.testSent",
      "c.set.email.testError",
      "c.set.email.err.port",
      "c.set.email.err.fromAddress",
      "c.set.email.err.testToInvalid",
    ];
    for (const lang of ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"]) {
      const dict = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), "utf-8")) as Record<string, string>;
      for (const key of emailKeys) {
        expect(dict[key], `${lang}: ${key}`).toBeString();
        expect(dict[key]!.length, `${lang}: ${key}`).toBeGreaterThan(0);
      }
      // Interpolations the UI relies on must survive translation.
      expect(dict["c.set.email.testSent"]).toContain("{to}");
      expect(dict["c.set.email.loadError"]).toContain("{error}");
      expect(dict["c.set.email.testError"]).toContain("{error}");
    }
  });

  it("brands the visible app as giltza (no Casa Granero leftovers)", () => {
    expect(es["c.brand.home"]).toContain("Giltza");
    expect(en["c.brand.home"]).toContain("Giltza");
    for (const dict of [es, en]) {
      for (const [key, value] of Object.entries(dict)) {
        expect(value).not.toContain("Casa Granero");
        expect(value).not.toContain("CASA GRANERO");
      }
      expect(Object.keys(dict)).not.toContain("c.home");
    }
  });
});
