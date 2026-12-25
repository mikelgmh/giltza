import { describe, it, expect } from "bun:test";
import { buildActivityQuery, resolveActivitySearch } from "@/web/lib/activity-query";

// B03 client contract helpers: query building + search resolution must map
// the console filters to the exact endpoint params (guest slug / entity_id /
// success / inclusive from-to / lang / csv export).

describe("buildActivityQuery (B03 contract)", () => {
  it("sends only lang when unfiltered (server defaults to es labels, so en is explicit)", () => {
    expect(buildActivityQuery({ lang: "es" })).toBe("lang=es");
    expect(buildActivityQuery({ lang: "en" })).toBe("lang=en");
  });

  it("keeps success=false (a real filter, distinct from all)", () => {
    const qs = new URLSearchParams(buildActivityQuery({ lang: "es", success: false }));
    expect(qs.get("success")).toBe("false");
    expect(new URLSearchParams(buildActivityQuery({ lang: "es", success: true })).get("success")).toBe("true");
    expect(new URLSearchParams(buildActivityQuery({ lang: "es", success: null })).has("success")).toBe(false);
  });

  it("maps guest/entity/from/to/limit/offset exactly", () => {
    const qs = new URLSearchParams(
      buildActivityQuery({
        lang: "en",
        guestSlug: "ana-abc123",
        entityId: "lock.front_door",
        from: "2026-01-01",
        to: "2026-01-31",
        limit: 100,
        offset: 100,
      }),
    );
    expect(qs.get("guest")).toBe("ana-abc123");
    expect(qs.get("entity")).toBe("lock.front_door");
    expect(qs.get("from")).toBe("2026-01-01");
    expect(qs.get("to")).toBe("2026-01-31");
    expect(qs.get("limit")).toBe("100");
    expect(qs.get("offset")).toBe("100");
    expect(qs.get("lang")).toBe("en");
  });

  it("export adds format=csv and lets the server apply its own limit default", () => {
    const qs = new URLSearchParams(buildActivityQuery({ lang: "es", success: false, format: "csv" }));
    expect(qs.get("format")).toBe("csv");
    expect(qs.has("limit")).toBe(false);
    expect(qs.has("offset")).toBe(false);
  });
});

describe("resolveActivitySearch (persona/puerta, criterio documentado)", () => {
  const guests = [
    { name: "Ana López", slug: "ana-lopez-1" },
    { name: "Ana María Ruiz", slug: "ana-ruiz-2" },
    { name: "Carlos Servicio", slug: "carlos-3" },
  ];
  const devices = [
    { name: "Puerta principal", entity_id: "lock.front_door" },
    { name: "Puerta trasera", entity_id: "lock.back_door" },
    { name: "Garaje", entity_id: "cover.garage" },
  ];

  it("empty text = no server filter", () => {
    expect(resolveActivitySearch("  ", guests, devices).status).toBe("empty");
  });

  it("exact entity_id wins (case-insensitive)", () => {
    const r = resolveActivitySearch("LOCK.FRONT_DOOR", guests, devices);
    expect(r).toEqual({ status: "entity", guestSlug: null, entityId: "lock.front_door" });
  });

  it("exact guest name resolves to its slug", () => {
    const r = resolveActivitySearch("ana lópez", guests, devices);
    expect(r).toEqual({ status: "guest", guestSlug: "ana-lopez-1", entityId: null });
  });

  it("unique guest substring resolves; ambiguous substring does not invent a guest", () => {
    expect(resolveActivitySearch("carlos", guests, devices)).toEqual({
      status: "guest",
      guestSlug: "carlos-3",
      entityId: null,
    });
    // "ana" matches two people and no door -> unmatched (UI must say so).
    expect(resolveActivitySearch("ana", guests, devices).status).toBe("unmatched");
  });

  it("unique door name/entity substring resolves to that entity", () => {
    expect(resolveActivitySearch("garaje", guests, devices)).toEqual({
      status: "entity",
      guestSlug: null,
      entityId: "cover.garage",
    });
    expect(resolveActivitySearch("back_door", guests, devices)).toEqual({
      status: "entity",
      guestSlug: null,
      entityId: "lock.back_door",
    });
    // "puerta" matches two doors and no person -> unmatched.
    expect(resolveActivitySearch("puerta", guests, devices).status).toBe("unmatched");
  });
});
