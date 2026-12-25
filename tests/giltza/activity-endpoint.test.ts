import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  createEntity,
  deleteGuest,
  deleteEntity,
  logAccess,
} from "@/db";

// B03 acceptance (T3): endpoint filters return ONLY matches (each filter and
// combined), CSV export contains exactly the filtered rows, and the default
// request keeps the previous bounded shape (array, limit default 100).

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

let cookies: { get: (name: string) => { value: string } | undefined };
let guestA: any, guestB: any, lockFront: any, lockBack: any;
let ids: Record<string, number> = {};

beforeAll(async () => {
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  cookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };

  lockFront = await createEntity("Puerta principal", uniq("lock.front"), "lock", "unlock");
  lockBack = await createEntity("Puerta trasera", uniq("lock.back"), "lock", "unlock");
  guestA = await createGuest({
    name: "Actividad A",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  guestB = await createGuest({
    name: "Actividad B",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });

  const { getRecentLogs } = await import("@/db");
  const maxId = async () => Math.max(0, ...(await getRecentLogs(100)).map((r) => r.id));

  await logAccess({ guestSlug: guestA.slug, entityId: lockFront.entity_id, success: true, ip: "10.0.0.1", errorCode: "ok_verified", deviceLabel: "Móvil A" });
  ids.aFrontOk = (await maxId()) as number;
  await logAccess({ guestSlug: guestA.slug, entityId: lockFront.entity_id, success: false, ip: "10.0.0.1", errorCode: "outside_area", deviceLabel: "Móvil A" });
  ids.aFrontFail = (await maxId()) as number;
  await logAccess({ guestSlug: guestB.slug, entityId: lockBack.entity_id, success: true, ip: "10.0.0.2", errorCode: "ok_unverified", deviceLabel: null });
  ids.bBackOk = (await maxId()) as number;
  await logAccess({ guestSlug: guestB.slug, entityId: lockFront.entity_id, success: false, ip: "10.0.0.2", errorCode: "ha_error", deviceLabel: null });
  ids.bFrontFail = (await maxId()) as number;
  await logAccess({ guestSlug: null, entityId: "ghost.fake", success: false, ip: "10.0.0.3", errorCode: "ha_timeout", deviceLabel: null });
  ids.ghost = (await maxId()) as number;
});

afterAll(async () => {
  await deleteGuest(guestA.slug);
  await deleteGuest(guestB.slug);
  await deleteEntity(lockFront.id);
  await deleteEntity(lockBack.id);
});

async function callActivity(qs: string, withAuth = true) {
  const { GET } = await import("@/web/pages/api/giltza/activity");
  const req = new Request(`http://localhost/api/giltza/activity${qs}`);
  const res = (await GET({
    request: req,
    cookies: withAuth ? cookies : { get: () => undefined },
    clientAddress: "127.0.0.1",
  } as any)) as Response;
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: safeJson(text) };
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const mine = (...idList: number[]) => (b: any[]) => b.filter((r) => idList.includes(r.id));

describe("GET /api/giltza/activity (B03)", () => {
  test("unauthenticated -> 403", async () => {
    const { status } = await callActivity("", false);
    expect(status).toBe(403);
  });

  test("default request: array shape preserved, my rows present newest-first, doorName resolved", async () => {
    const { status, body } = await callActivity("?limit=100");
    expect(status).toBe(200);
    expect(Array.isArray(body)).toBe(true);
    const rows = mine(ids.aFrontOk, ids.aFrontFail, ids.bBackOk, ids.bFrontFail, ids.ghost)(body);
    expect(rows).toHaveLength(5);
    // newest first (same-second ties broken by id desc)
    const rowIds = rows.map((r) => r.id);
    expect(rowIds).toEqual([...rowIds].sort((a, b) => b - a));
    const aOk = rows.find((r) => r.id === ids.aFrontOk);
    expect(aOk.guestName).toBe("Actividad A");
    expect(aOk.doorName).toBe("Puerta principal");
    expect(aOk.errorCode).toBe("ok_verified");
    expect(aOk.deviceLabel).toBe("Móvil A");
    expect(aOk.label).toContain("Apertura correcta");
    expect(aOk.label).toContain("Puerta principal");
    const ghost = rows.find((r) => r.id === ids.ghost);
    expect(ghost.doorName).toBe("ghost.fake"); // no entity row -> entity_id fallback
    expect(ghost.label).toContain("Intento fallido");
  });

  test("guest filter returns only that guest", async () => {
    const { body } = await callActivity(`?guest=${guestA.slug}`);
    expect(Array.isArray(body)).toBe(true);
    const rows = mine(ids.aFrontOk, ids.aFrontFail, ids.bBackOk, ids.bFrontFail)(body);
    expect(rows.map((r) => r.id).sort()).toEqual([ids.aFrontOk, ids.aFrontFail].sort());
    expect(body.every((r: any) => r.guestSlug === guestA.slug)).toBe(true);
  });

  test("success filter true/false (+1/0 aliases)", async () => {
    const ok = (await callActivity("?success=true")).body;
    expect(mine(ids.aFrontOk, ids.aFrontFail, ids.bBackOk, ids.bFrontFail)(ok).map((r: any) => r.id).sort()).toEqual(
      [ids.aFrontOk, ids.bBackOk].sort(),
    );
    const ko = (await callActivity("?success=0")).body;
    expect(mine(ids.aFrontOk, ids.aFrontFail, ids.bBackOk, ids.bFrontFail)(ko).map((r: any) => r.id).sort()).toEqual(
      [ids.aFrontFail, ids.bFrontFail].sort(),
    );
  });

  test("entity filter returns only that entity", async () => {
    const { body } = await callActivity(`?entity=${encodeURIComponent(lockBack.entity_id)}`);
    expect(body.every((r: any) => r.entityId === lockBack.entity_id)).toBe(true);
    expect(mine(ids.bBackOk)(body)).toHaveLength(1);
  });

  test("combined guest + success + entity", async () => {
    const { body } = await callActivity(
      `?guest=${guestA.slug}&success=false&entity=${encodeURIComponent(lockFront.entity_id)}`,
    );
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe(ids.aFrontFail);
  });

  test("date range: today includes, tomorrow-from excludes, yesterday-to excludes", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const incl = (await callActivity(`?guest=${guestA.slug}&from=${today}&to=${today}`)).body;
    expect(incl).toHaveLength(2);
    const future = (await callActivity(`?guest=${guestA.slug}&from=${tomorrow}`)).body;
    expect(future).toHaveLength(0);
    const past = (await callActivity(`?guest=${guestA.slug}&to=${yesterday}`)).body;
    expect(past).toHaveLength(0);
  });

  test("pagination: limit/offset walk the filtered set without overlap", async () => {
    const p1 = (await callActivity(`?guest=${guestA.slug}&limit=1&offset=0`)).body;
    const p2 = (await callActivity(`?guest=${guestA.slug}&limit=1&offset=1`)).body;
    expect(p1).toHaveLength(1);
    expect(p2).toHaveLength(1);
    expect(p1[0].id).not.toBe(p2[0].id);
    expect([p1[0].id, p2[0].id].sort()).toEqual([ids.aFrontOk, ids.aFrontFail].sort());
    // newest first: page 1 is the later insert
    expect(p1[0].id).toBe(ids.aFrontFail);
  });

  test("lang=en localizes the label; default stays Spanish", async () => {
    const en = (await callActivity(`?guest=${guestA.slug}&success=true&lang=en`)).body;
    expect(en[0].label).toContain("Successful opening");
    const es = (await callActivity(`?guest=${guestA.slug}&success=true`)).body;
    expect(es[0].label).toContain("Apertura correcta");
  });

  test("CSV export contains exactly the filtered rows with download headers", async () => {
    const { status, headers, text } = await callActivity(`?guest=${guestA.slug}&format=csv`);
    expect(status).toBe(200);
    expect(headers.get("content-type")).toContain("text/csv");
    expect(headers.get("content-disposition")).toContain('attachment; filename="giltza-activity.csv"');
    const lines = text.trim().split("\n");
    expect(lines[0]).toBe("id,created_at,guest_name,guest_slug,entity_id,door_name,success,error_code,device_label,ip,label");
    expect(lines).toHaveLength(3); // header + exactly guest A's 2 rows
    expect(text).toContain(guestA.slug);
    expect(text).not.toContain(guestB.slug);
    expect(text).toContain("Puerta principal");
    expect(text).toContain("ok_verified");
    expect(text).toContain("outside_area");
  });

  test("CSV export respects success filter exactly", async () => {
    const { text } = await callActivity(`?guest=${guestA.slug}&success=false&format=csv`);
    const lines = text.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("outside_area");
    expect(lines[1]).not.toContain("ok_verified");
  });

  test("invalid params -> 400 invalid_body", async () => {
    expect((await callActivity("?success=banana")).status).toBe(400);
    expect((await callActivity("?from=banana")).status).toBe(400);
    expect((await callActivity("?to=2026-99-99")).status).toBe(400);
    const fmt = await callActivity("?format=xml");
    expect(fmt.status).toBe(400);
    expect(fmt.body.code).toBe("invalid_body");
  });
});
