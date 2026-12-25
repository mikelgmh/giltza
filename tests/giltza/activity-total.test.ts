import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Activity total (X-Total-Count) acceptance: with >100 seeded rows and
// combined filters, (a) pages are disjoint/stable (no dups/gaps when
// concatenated, newest-first), (b) X-Total-Count matches the literally
// seeded filtered counts per filter and combined, (c) a request without
// new params returns exactly the previous array body/caps, and
// (d) format=csv still exports exactly the filtered rows.
//
// Same DB-file pattern as tests/db/guests.test.ts: env is set before the
// dynamic @/db import, and afterAll closes/unlinks so later files reopen.

// Set at top level so @/env gets correct values regardless of file order
const TEST_DB = "test.sqlite";
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterAll(async () => {
  try {
    const db = await import("@/db");
    await db.deleteGuest(guestA.slug);
    await db.deleteGuest(guestB.slug);
    await db.deleteEntity(lockFront.id);
    await db.deleteEntity(lockBack.id);
  } catch {}
  try {
    const { closeDb } = await import("@/db/connection");
    await closeDb();
  } catch {}
  try {
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
  } catch {}
});

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

let cookies: { get: (name: string) => { value: string } | undefined };
let guestA: any, guestB: any, lockFront: any, lockBack: any;
// Full filtered order (newest first) for guest A / guest A success=true,
// captured straight from the DB layer after seeding.
let expectedA: number[] = [];
let expectedASuccess: number[] = [];

beforeAll(async () => {
  const db = await import("@/db");
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  cookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };

  lockFront = await db.createEntity("Total front", uniq("lock.total-front"), "lock", "unlock");
  lockBack = await db.createEntity("Total back", uniq("lock.total-back"), "lock", "unlock");
  guestA = await db.createGuest({ name: "Total A" });
  guestB = await db.createGuest({ name: "Total B" });

  // Seed matrix for guest A (130 rows):
  //   70x front+success, 30x front+fail, 30x back+success
  //   => A=130, success=true=100, success=false=30, front=100, back=30,
  //      front+success=70, front+fail=30, back+success=30, back+fail=0
  // Guest B (10 rows): 10x back+fail.
  const seed = async (count: number, entityId: string, guestSlug: string, success: boolean) => {
    for (let i = 0; i < count; i++) {
      await db.logAccess({ guestSlug, entityId, success, ip: "10.9.9.9", errorCode: success ? "ok_verified" : "outside_area" });
    }
  };
  await seed(70, lockFront.entity_id, guestA.slug, true);
  await seed(30, lockFront.entity_id, guestA.slug, false);
  await seed(30, lockBack.entity_id, guestA.slug, true);
  await seed(10, lockBack.entity_id, guestB.slug, false);

  expectedA = (await db.getActivityLogs({ guestSlug: guestA.slug }, 500, 0)).map((r) => r.id);
  expectedASuccess = (await db.getActivityLogs({ guestSlug: guestA.slug, success: true }, 500, 0)).map((r) => r.id);
  expect(expectedA).toHaveLength(130);
  expect(expectedASuccess).toHaveLength(100);
});

async function callActivity(qs: string) {
  const { GET } = await import("@/web/pages/api/giltza/activity");
  const req = new Request(`http://localhost/api/giltza/activity${qs}`);
  const res = (await GET({
    request: req,
    cookies,
    clientAddress: "127.0.0.1",
  } as any)) as Response;
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: safeJson(text) };
}

function safeJson(text: string) {
  try { return JSON.parse(text); } catch { return null; }
}

const enc = encodeURIComponent;

describe("GET /api/giltza/activity X-Total-Count", () => {
  test("total matches seeded counts: each filter alone and combined", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const cases: Array<[string, string]> = [
      [`?guest=${guestA.slug}&limit=1`, "130"],
      [`?guest=${guestB.slug}&limit=1`, "10"],
      [`?guest=${guestA.slug}&success=true&limit=1`, "100"],
      [`?guest=${guestA.slug}&success=false&limit=1`, "30"],
      [`?guest=${guestA.slug}&entity=${enc(lockFront.entity_id)}&limit=1`, "100"],
      [`?guest=${guestA.slug}&entity=${enc(lockBack.entity_id)}&limit=1`, "30"],
      [`?guest=${guestA.slug}&success=true&entity=${enc(lockFront.entity_id)}&limit=1`, "70"],
      [`?guest=${guestA.slug}&success=false&entity=${enc(lockFront.entity_id)}&limit=1`, "30"],
      [`?guest=${guestA.slug}&success=true&entity=${enc(lockBack.entity_id)}&limit=1`, "30"],
      [`?guest=${guestA.slug}&success=false&entity=${enc(lockBack.entity_id)}&limit=1`, "0"],
      [`?guest=${guestB.slug}&success=false&entity=${enc(lockBack.entity_id)}&limit=1`, "10"],
      [`?guest=${guestA.slug}&from=${today}&to=${today}&limit=1`, "130"],
      [`?guest=${guestA.slug}&from=${tomorrow}&limit=1`, "0"],
      [`?guest=${guestA.slug}&to=${yesterday}&limit=1`, "0"],
      // lang does not affect the total
      [`?guest=${guestA.slug}&lang=en&limit=1`, "130"],
    ];
    for (const [qs, total] of cases) {
      const { status, headers, body } = await callActivity(qs);
      expect(status).toBe(200);
      expect(Array.isArray(body)).toBe(true);
      expect(headers.get("x-total-count"), qs).toBe(total);
    }
  });

  test("countActivityLogs direct: same literals (SQL COUNT, shared WHERE)", async () => {
    const db = await import("@/db");
    expect(await db.countActivityLogs({ guestSlug: guestA.slug })).toBe(130);
    expect(await db.countActivityLogs({ guestSlug: guestA.slug, success: false })).toBe(30);
    expect(await db.countActivityLogs({ guestSlug: guestA.slug, entityId: lockBack.entity_id })).toBe(30);
    expect(await db.countActivityLogs({
      guestSlug: guestA.slug, success: true, entityId: lockFront.entity_id,
    })).toBe(70);
    expect((await db.getActivityLogs({ guestSlug: guestA.slug }, 500, 0)).length).toBe(130);
  });

  test("pages of 50 are disjoint and stable: concatenation has no dups/gaps", async () => {
    const pages: number[][] = [];
    const lengths: number[] = [];
    for (const offset of [0, 50, 100]) {
      const { headers, body } = await callActivity(`?guest=${guestA.slug}&limit=50&offset=${offset}`);
      expect(headers.get("x-total-count")).toBe("130");
      lengths.push(body.length);
      pages.push(body.map((r: any) => r.id));
    }
    expect(lengths).toEqual([50, 50, 30]);
    const concat = pages.flat();
    expect(new Set(concat).size).toBe(130); // disjoint, no duplicates
    // no gaps, declared order (newest first, id tie-break)
    expect(concat).toEqual(expectedA);
    expect(concat).toEqual([...concat].sort((a, b) => b - a));
  });

  test("filtered pages (success=true) of 30 concatenate to the full filtered set", async () => {
    const pages: number[][] = [];
    for (const offset of [0, 30, 60, 90]) {
      const { headers, body } = await callActivity(`?guest=${guestA.slug}&success=true&limit=30&offset=${offset}`);
      expect(headers.get("x-total-count")).toBe("100");
      expect(body.every((r: any) => r.success === 1 && r.guestSlug === guestA.slug)).toBe(true);
      pages.push(body.map((r: any) => r.id));
    }
    expect(pages.map((p) => p.length)).toEqual([30, 30, 30, 10]);
    const concat = pages.flat();
    expect(new Set(concat).size).toBe(100);
    expect(concat).toEqual(expectedASuccess);
  });

  test("default request (no new params) body unchanged: bare array, cap 100, same as explicit first page", async () => {
    const def = await callActivity(`?guest=${guestA.slug}`);
    const explicit = await callActivity(`?guest=${guestA.slug}&limit=100&offset=0`);
    expect(def.status).toBe(200);
    expect(def.headers.get("x-total-count")).toBe("130"); // additive header only
    expect(Array.isArray(def.body)).toBe(true);
    expect(def.body).toHaveLength(100); // previous default/cap, not all 130
    expect(def.text).toBe(explicit.text); // byte-identical body
    expect(def.body.map((r: any) => r.id)).toEqual(expectedA.slice(0, 100));
    const row = def.body[0];
    for (const field of ["id", "entityId", "success", "guestSlug", "createdAt", "guestName", "doorName", "label"]) {
      expect(row[field]).not.toBeUndefined();
    }
  });

  test("CSV: exports exactly the filtered rows; header is the full filtered total", async () => {
    const full = await callActivity(`?guest=${guestA.slug}&format=csv`);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toContain("text/csv");
    expect(full.headers.get("content-disposition")).toContain('attachment; filename="giltza-activity.csv"');
    expect(full.headers.get("x-total-count")).toBe("130");
    const lines = full.text.trim().split("\n");
    expect(lines).toHaveLength(131); // header + 130 exported (under the 1000 default)
    const csvIds = lines.slice(1).map((l) => Number(l.split(",")[0].replace(/"/g, "")));
    expect(new Set(csvIds).size).toBe(130);
    expect([...csvIds].sort((a, b) => a - b)).toEqual([...expectedA].sort((a, b) => a - b));

    // Export cap below the total: body has only the capped rows, header
    // still reports the full filtered total (declared semantics).
    const capped = await callActivity(`?guest=${guestA.slug}&format=csv&limit=10`);
    expect(capped.headers.get("x-total-count")).toBe("130");
    expect(capped.text.trim().split("\n")).toHaveLength(11);

    const fails = await callActivity(`?guest=${guestA.slug}&success=false&format=csv`);
    expect(fails.headers.get("x-total-count")).toBe("30");
    expect(fails.text.trim().split("\n")).toHaveLength(31);
    expect(fails.text).not.toContain("ok_verified");
  });
});
