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
