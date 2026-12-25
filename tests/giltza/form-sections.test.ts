import { describe, it, expect } from "bun:test";
import { sectionForFieldId } from "@/web/lib/form-sections";

describe("sectionForFieldId (A11-B collapsed-section error routing)", () => {
  it("routes custom-schedule fields to the schedule section", () => {
    expect(sectionForFieldId("guest-sch-end-date")).toBe("schedule");
    expect(sectionForFieldId("guest-sch-start-date")).toBe("schedule");
    expect(sectionForFieldId("guest-sch-days")).toBe("schedule");
  });

  it("routes per-device limit fields to the limits section", () => {
    expect(sectionForFieldId("guest-limit-12")).toBe("limits");
    expect(sectionForFieldId("guest-limit-3")).toBe("limits");
  });

  it("routes multi-device password fields to the multi section", () => {
    expect(sectionForFieldId("guest-multi-password")).toBe("multi");
    expect(sectionForFieldId("guest-multi-password-confirm")).toBe("multi");
  });

  it("routes geofencing fields to the geo section", () => {
    expect(sectionForFieldId("guest-geo-lat")).toBe("geo");
    expect(sectionForFieldId("guest-geo-lng")).toBe("geo");
    expect(sectionForFieldId("guest-geo-radius")).toBe("geo");
  });

  it("leaves essential and foreign fields unmapped (never collapsed)", () => {
    expect(sectionForFieldId("guest-name-input")).toBeNull();
    expect(sectionForFieldId("guest-devices")).toBeNull();
    expect(sectionForFieldId("settings-ext-url")).toBeNull();
    expect(sectionForFieldId("settings-trusted-proxies")).toBeNull();
    expect(sectionForFieldId("")).toBeNull();
  });
});
