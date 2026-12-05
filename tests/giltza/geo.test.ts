import { describe, it, expect } from "bun:test";
import { isValidGeo, haversineM, isWithinGeo } from "@/shared/geo";

describe("geo helpers (geolib)", () => {
  it("validates lat/lng/radius ranges", () => {
    expect(isValidGeo(40.4, -3.7, 100)).toBe(true);
    expect(isValidGeo(-91, 0, 100)).toBe(false);
    expect(isValidGeo(0, 181, 100)).toBe(false);
    expect(isValidGeo(0, 0, 9)).toBe(false);
    expect(isValidGeo(0, 0, 5001)).toBe(false);
    expect(isValidGeo(NaN, 0, 100)).toBe(false);
    expect(isValidGeo("40", "-3", "100")).toBe(false);
  });

  it("measures ~111m per 0.001 deg latitude", () => {
    const d = haversineM({ lat: 40.4168, lng: -3.7038 }, { lat: 40.4178, lng: -3.7038 });
    expect(d).toBeGreaterThan(100);
    expect(d).toBeLessThan(125);
  });

  it("detects points inside/outside the radius", () => {
    const center = { lat: 40.4168, lng: -3.7038 };
    expect(isWithinGeo(center, { lat: 40.4168, lng: -3.7038 }, 100)).toBe(true);
    // ~111 m north with 100 m radius → outside
    expect(isWithinGeo(center, { lat: 40.4178, lng: -3.7038 }, 100)).toBe(false);
    // same point with 500 m radius → inside
    expect(isWithinGeo(center, { lat: 40.4178, lng: -3.7038 }, 500)).toBe(true);
  });
});
