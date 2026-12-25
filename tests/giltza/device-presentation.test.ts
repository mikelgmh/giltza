import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import path from "path";
import { presentDevice } from "@/web/lib/device-presentation";

const iconVue = readFileSync(path.resolve("src/web/components/Icon.vue"), "utf-8");
const es = JSON.parse(readFileSync(path.resolve("src/web/i18n/es.json"), "utf-8")) as Record<string, string>;
const en = JSON.parse(readFileSync(path.resolve("src/web/i18n/en.json"), "utf-8")) as Record<string, string>;

/** PM (post-integration): B10 domains (script/valve/input_button) need
 *  dedicated G08 entries — own label/icon/tone, never the generic
 *  fallback — in guest and admin (both consume this mapper). */
describe("presentDevice B10 domains (script/valve/input_button)", () => {
  it("script: domain passthrough, dedicated on/off labels, icon and tone", () => {
    const running = presentDevice({ entity_id: "script.night", domain: "script", service: "turn_on", state: "on" });
    expect(running.domain).toBe("script");
    expect(running.labelKey).toBe("devpres.script.on");
    expect(running.domainLabelKey).toBe("devpres.domain.script");
    expect(running.actionLabelKey).toBe("devpres.action.stop");
    expect(running.icon).toBe("scroll-text");
    expect(running.tone).toBe("info");
    expect(running.knownState).toBe(true);

    const stopped = presentDevice({ entity_id: "script.night", domain: "script", service: "turn_on", state: "off" });
    expect(stopped.domain).toBe("script");
    expect(stopped.labelKey).toBe("devpres.script.off");
    expect(stopped.actionLabelKey).toBe("devpres.action.run");
    expect(stopped.icon).toBe("scroll-text");
    expect(stopped.tone).toBe("muted");
    expect(stopped.knownState).toBe(true);
  });

  it("valve: domain passthrough, dedicated open/closed labels, icon and tone", () => {
    const open = presentDevice({ entity_id: "valve.main", domain: "valve", service: "open_valve", state: "open" });
    expect(open.domain).toBe("valve");
    expect(open.labelKey).toBe("devpres.valve.open");
    expect(open.domainLabelKey).toBe("devpres.domain.valve");
    expect(open.actionLabelKey).toBe("devpres.action.close");
    expect(open.icon).toBe("gauge");
    expect(open.tone).toBe("success");
    expect(open.knownState).toBe(true);

    const closed = presentDevice({ entity_id: "valve.main", domain: "valve", service: "open_valve", state: "closed" });
    expect(closed.domain).toBe("valve");
    expect(closed.labelKey).toBe("devpres.valve.closed");
    expect(closed.actionLabelKey).toBe("devpres.action.open");
    expect(closed.icon).toBe("gauge");
    expect(closed.tone).toBe("primary");
    expect(closed.knownState).toBe(true);
  });

  it("input_button: timestamp state is always ready, own press verb and icon", () => {
    const ready = presentDevice({
      entity_id: "input_button.reset",
      domain: "input_button",
      service: "press",
      state: "2026-12-25T10:00:00+00:00",
    });
    expect(ready.domain).toBe("input_button");
    expect(ready.labelKey).toBe("devpres.inputButton.ready");
    expect(ready.domainLabelKey).toBe("devpres.domain.input_button");
    expect(ready.actionLabelKey).toBe("devpres.action.press");
    expect(ready.icon).toBe("mouse-pointer-click");
    expect(ready.tone).toBe("info");
    expect(ready.knownState).toBe(true);
  });

  it("dedicated icons exist in the closed Icon.vue map (not misleading reuse)", () => {
    // Source-map keys: quoted for dashed names, shorthand for `gauge`.
    expect(iconVue).toContain('"scroll-text": scrollText');
    expect(iconVue).toContain("  gauge,");
    expect(iconVue).toContain('"mouse-pointer-click": mousePointerClick');
    expect(iconVue).toContain("lucide-static/icons/scroll-text.svg?raw");
    expect(iconVue).toContain("lucide-static/icons/gauge.svg?raw");
    expect(iconVue).toContain("lucide-static/icons/mouse-pointer-click.svg?raw");
  });

  it("every B10 label/domain/action key exists in es and en (non-generic)", () => {
    const keys = [
      "devpres.script.on",
      "devpres.script.off",
      "devpres.valve.open",
      "devpres.valve.closed",
      "devpres.inputButton.ready",
      "devpres.domain.script",
      "devpres.domain.valve",
      "devpres.domain.input_button",
      "devpres.action.run",
      "devpres.action.stop",
      "devpres.action.close",
    ];
    for (const key of keys) {
      expect(es[key], `es ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(es[key]).not.toBe(key);
      expect(en[key]).not.toBe(key);
    }
    // Dedicated labels, not the pre-existing generic/button entries.
    expect(es["devpres.valve.open"]).toBe("Abierta");
    expect(en["devpres.script.on"]).toBe("Running");
    expect(es["devpres.inputButton.ready"]).not.toBe(es["devpres.button.ready"]);
  });

  it("unknown state for a B10 domain still presents as unknown (never ready)", () => {
    const pres = presentDevice({ entity_id: "valve.main", domain: "valve", state: "unknown" });
    expect(pres.domain).toBe("valve");
    expect(pres.labelKey).toBe("devpres.unknown");
    expect(pres.knownState).toBe(false);
    expect(pres.icon).toBe("circle-help");
  });

  it("does not derive the domain from the entity_id", () => {
    // Without the contract `domain`, valve.open must NOT be inferred from
    // "valve.main": presentation stays generic/unknown (on is the generic
    // on-state; open has no generic mapping and falls back to unknown).
    const pres = presentDevice({ entity_id: "valve.main", state: "open" });
    expect(pres.domain).toBe("");
    expect(pres.labelKey).toBe("devpres.unknown");
    expect(pres.domainLabelKey).toBeNull();
    const genericOn = presentDevice({ entity_id: "valve.main", state: "on" });
    expect(genericOn.labelKey).toBe("devpres.generic.on");
    expect(genericOn.domain).toBe("");
  });
});
