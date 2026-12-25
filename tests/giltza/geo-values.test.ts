import { describe, expect, test } from "bun:test";
import { firstEmptyGeoField, parseGeoValues } from "../../src/web/lib/geo-values";

describe("geo-values (T1/T4)", () => {
  test("vacío no es 0: lat/lng/radio vacíos o con espacios se rechazan", () => {
    expect(parseGeoValues("", "", "100")).toBeNull();
    expect(parseGeoValues("  ", "-3.7", "100")).toBeNull();
    expect(parseGeoValues("40.4", "", "100")).toBeNull();
    expect(parseGeoValues("40.4", "-3.7", "")).toBeNull();
    expect(parseGeoValues(null, undefined, null)).toBeNull();
  });

  test("0 explícito sí es válido (string o number)", () => {
    expect(parseGeoValues("0", "0", "100")).toEqual({ lat: 0, lng: 0, r: 100 });
    expect(parseGeoValues(0, 0, 100)).toEqual({ lat: 0, lng: 0, r: 100 });
  });

  test("coerción number|string sin trim is not a function (T4)", () => {
    expect(parseGeoValues(40.4168, -3.7038, 250)).toEqual({ lat: 40.4168, lng: -3.7038, r: 250 });
    expect(parseGeoValues("40.4168", "-3.7038", "250")).toEqual({ lat: 40.4168, lng: -3.7038, r: 250 });
  });

  test("rangos: lat ±90, lng ±180, radio 10–5000", () => {
    expect(parseGeoValues("90", "180", "10")).toEqual({ lat: 90, lng: 180, r: 10 });
    expect(parseGeoValues("-90", "-180", "5000")).toEqual({ lat: -90, lng: -180, r: 5000 });
    expect(parseGeoValues("90.1", "0", "100")).toBeNull();
    expect(parseGeoValues("0", "180.1", "100")).toBeNull();
    expect(parseGeoValues("0", "0", "9")).toBeNull();
    expect(parseGeoValues("0", "0", "5001")).toBeNull();
    expect(parseGeoValues("abc", "0", "100")).toBeNull();
  });

  test("firstEmptyGeoField asocia el error al campo vacío", () => {
    expect(firstEmptyGeoField("", "")).toBe("lat");
    expect(firstEmptyGeoField("40.4", " ")).toBe("lng");
    expect(firstEmptyGeoField("0", "0")).toBeNull();
    expect(firstEmptyGeoField(0, 0)).toBeNull();
  });
});
