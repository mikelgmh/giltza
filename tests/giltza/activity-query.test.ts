import { describe, it, expect } from "bun:test";
import {
  activityOffsetForPage,
  buildActivityQuery,
  clampActivityPage,
  computeActivityPagination,
  extractActivityRows,
  extractActivityTotal,
  resolveActivitySearch,
} from "@/web/lib/activity-query";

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

describe("computeActivityPagination (237 rows at 100/page = 3 pages)", () => {
  it("page 1/2/3 offsets are exactly 0/100/200 and the last page holds 37", () => {
    expect(computeActivityPagination({ total: 237, limit: 100, page: 1 })).toEqual({
      total: 237, limit: 100, page: 1, pageCount: 3, offset: 0, hasPrev: false, hasNext: true,
    });
    expect(computeActivityPagination({ total: 237, limit: 100, page: 2 })).toEqual({
      total: 237, limit: 100, page: 2, pageCount: 3, offset: 100, hasPrev: true, hasNext: true,
    });
    expect(computeActivityPagination({ total: 237, limit: 100, page: 3 })).toEqual({
      total: 237, limit: 100, page: 3, pageCount: 3, offset: 200, hasPrev: true, hasNext: false,
    });
    expect(activityOffsetForPage(1, 100)).toBe(0);
    expect(activityOffsetForPage(2, 100)).toBe(100);
    expect(activityOffsetForPage(3, 100)).toBe(200);
    // Last page row count: total - offset of page 3.
    expect(237 - activityOffsetForPage(3, 100)).toBe(37);
  });

  it("clamps page beyond the end, and below 1, when total is known", () => {
    expect(computeActivityPagination({ total: 237, limit: 100, page: 99 }).page).toBe(3);
    expect(computeActivityPagination({ total: 237, limit: 100, page: 99 }).offset).toBe(200);
    expect(computeActivityPagination({ total: 237, limit: 100, page: 0 }).page).toBe(1);
    expect(computeActivityPagination({ total: 237, limit: 100, page: -4 }).page).toBe(1);
    expect(clampActivityPage(99, 237, 100)).toBe(3);
    // Filtering down to fewer results shrinks pageCount and clamps with it.
    expect(clampActivityPage(3, 79, 100)).toBe(1);
    expect(computeActivityPagination({ total: 79, limit: 100, page: 3 })).toEqual({
      total: 79, limit: 100, page: 1, pageCount: 1, offset: 0, hasPrev: false, hasNext: false,
    });
  });

  it("total 0: page 1, pageCount 0, offset 0, neither direction", () => {
    expect(computeActivityPagination({ total: 0, limit: 100, page: 5 })).toEqual({
      total: 0, limit: 100, page: 1, pageCount: 0, offset: 0, hasPrev: false, hasNext: false,
    });
    expect(clampActivityPage(5, 0, 100)).toBe(1);
  });

  it("exact multiples and smaller page sizes stay exact", () => {
    expect(computeActivityPagination({ total: 200, limit: 100, page: 2 }).hasNext).toBe(false);
    expect(computeActivityPagination({ total: 200, limit: 100, page: 2 }).pageCount).toBe(2);
    expect(computeActivityPagination({ total: 237, limit: 25, page: 10 })).toEqual({
      total: 237, limit: 25, page: 10, pageCount: 10, offset: 225, hasPrev: true, hasNext: false,
    });
    expect(computeActivityPagination({ total: 237, limit: 50, page: 2 }).offset).toBe(50);
  });

  it("derives the page from offset when page is not given", () => {
    expect(computeActivityPagination({ total: 237, limit: 100, offset: 200 }).page).toBe(3);
    expect(computeActivityPagination({ total: 237, limit: 100, offset: 0 }).page).toBe(1);
  });

  it("unknown total (null): pageCount null, hasNext inferred only from a full last page", () => {
    expect(computeActivityPagination({ total: null, limit: 100, page: 1, lastPageRowCount: 100 })).toEqual({
      total: null, limit: 100, page: 1, pageCount: null, offset: 0, hasPrev: false, hasNext: true,
    });
    expect(computeActivityPagination({ total: null, limit: 100, page: 3, lastPageRowCount: 37 }).hasNext).toBe(false);
    expect(computeActivityPagination({ total: null, limit: 100, page: 2, lastPageRowCount: 100 }).hasPrev).toBe(true);
    expect(computeActivityPagination({ total: null, limit: 100, page: 1 }).hasNext).toBe(false);
  });
});

describe("extractActivityTotal / extractActivityRows (defensive total contract)", () => {
  it("reads the total from object fields and from a header string", () => {
    expect(extractActivityTotal({ total: 237 })).toBe(237);
    expect(extractActivityTotal({ totalCount: 12 })).toBe(12);
    expect(extractActivityTotal({ rows: [], count: 3 })).toBe(3);
    expect(extractActivityTotal([], "237")).toBe(237);
    expect(extractActivityTotal({ total: 5 }, "9")).toBe(9); // header wins (documented precedence)
  });

  it("bare array without a total header yields null (degraded mode, never invented)", () => {
    expect(extractActivityTotal([1, 2, 3])).toBeNull();
    expect(extractActivityTotal({ rows: [1] })).toBeNull();
    expect(extractActivityTotal({ total: -1 })).toBeNull();
    expect(extractActivityTotal(null)).toBeNull();
    expect(extractActivityTotal({ total: "abc" })).toBeNull();
  });

  it("rows come from a bare array or an object-wrapped payload", () => {
    expect(extractActivityRows([1, 2])).toEqual([1, 2]);
    expect(extractActivityRows({ rows: [3] })).toEqual([3]);
    expect(extractActivityRows({ items: [4] })).toEqual([4]);
    expect(extractActivityRows({ nope: true })).toEqual([]);
    expect(extractActivityRows(null)).toEqual([]);
  });
});
