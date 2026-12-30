import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Resolved-history pagination acceptance for GET /api/giltza/open-requests:
//  - paginated mode (any of limit/offset/status): one decided page
//    (most recently resolved first, id tiebreak) + filtered total in the
//    X-Total-Count header and `historyTotal` body field; status accepts
//    only decided statuses; limit caps at 100.
//  - legacy mode (no params): the previous shape is unchanged — pending
//    `requests` plus the fixed last-20 `history`, no total anywhere.
// Same DB-file pattern as tests/giltza/activity-total.test.ts. Totals are
// asserted as deltas over baselines captured before seeding, and full
// walks are filtered to the seeded ids, so rows other suites left in the
// shared test DB cannot skew the expectations.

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
    await db.deleteGuest(guest.slug);
    await db.deleteEntity(entity.id);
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
let guest: any, entity: any;
/** Seeded decided ids per status, in creation order. */
let seeded: Record<string, number[]> = { approved: [], denied: [], expired: [] };
let pendingIds: number[] = [];
/** Decided totals (all + per status) before seeding. */
let base: Record<string, number> = {};

beforeAll(async () => {
  const db = await import("@/db");
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  cookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };

  entity = await db.createEntity("Resolved front door", uniq("lock.resolved"), "lock", "unlock");
  guest = await db.createGuest({ name: "Resolved Guest", expiryPreset: "permanent", active: 1, requireApproval: true });
  await db.grantGuestEntity(guest.slug, entity.id);

  base = {
    all: await db.countDecidedOpenRequests(),
    approved: await db.countDecidedOpenRequests({ status: "approved" }),
    denied: await db.countDecidedOpenRequests({ status: "denied" }),
    expired: await db.countDecidedOpenRequests({ status: "expired" }),
  };

  // 23 decided (10 approved / 8 denied / 5 expired), interleaved so the
  // global ordering mixes statuses; 2 stay pending.
  const plan: Array<keyof typeof seeded> = [
    "approved", "denied", "expired", "approved", "denied",
    "approved", "expired", "denied", "approved", "denied",
    "expired", "approved", "denied", "approved", "expired",
    "denied", "approved", "denied", "expired", "approved",
    "denied", "approved", "approved",
  ];
  for (const status of plan) {
    const req = await db.createOpenRequest({
      guestSlug: guest.slug,
      entityId: entity.entity_id,
      pollTokenHash: db.hashPollToken(db.generatePollToken()),
      deviceLabel: "Resolved phone",
      ip: "203.0.113.99",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
    });
    if (status === "approved") await db.claimOpenRequestApproval(req.id, "console");
    else if (status === "denied") await db.denyOpenRequest(req.id, "console");
    else await db.expireOpenRequest(req.id);
    seeded[status].push(req.id);
  }
  for (let i = 0; i < 2; i++) {
    const req = await db.createOpenRequest({
      guestSlug: guest.slug,
      entityId: entity.entity_id,
      pollTokenHash: db.hashPollToken(db.generatePollToken()),
      ip: "203.0.113.100",
    });
    pendingIds.push(req.id);
  }
});

async function callOpenRequests(qs = "") {
  const { GET } = await import("@/web/pages/api/giltza/open-requests");
  const req = new Request(`http://localhost/api/giltza/open-requests${qs}`);
  const res = (await GET({ request: req, cookies, clientAddress: "127.0.0.1" } as any)) as Response;
  const text = await res.text();
  let bodyBody: any = null;
  try { bodyBody = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, body: bodyBody };
}

const expectedTotal = () => base.all + 10 + 8 + 5;

/** Walk every page (limit=100) of the unfiltered resolved set. */
async function walkAll() {
  const rows: any[] = [];
  let total = Number.POSITIVE_INFINITY;
  for (let offset = 0; offset < total; offset += 100) {
    const { status, headers, body } = await callOpenRequests(`?limit=100&offset=${offset}`);
    expect(status).toBe(200);
    total = Number(headers.get("x-total-count"));
    expect(body.historyTotal).toBe(total);
    rows.push(...body.history);
  }
  return rows;
}

describe("GET /api/giltza/open-requests resolved pagination", () => {
  test("legacy request without params is unchanged: {requests, history} only, last-20 cap, no total", async () => {
    const { status, headers, body } = await callOpenRequests();
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["history", "requests"]);
    expect(headers.get("x-total-count")).toBeNull();
    // Pending cards payload untouched: only pending rows, ours included.
    expect(body.requests.every((r: any) => r.status === "pending")).toBe(true);
    const pendingSeen = body.requests.map((r: any) => r.id).filter((id: number) => pendingIds.includes(id));
    expect(pendingSeen.sort((a: number, b: number) => a - b)).toEqual([...pendingIds].sort((a: number, b: number) => a - b));
    // Fixed recent decided set of the legacy contract.
    expect(body.history.length).toBe(Math.min(20, expectedTotal()));
    expect(body.history.every((r: any) => r.status !== "pending")).toBe(true);
    // Admin view still carries the gated context fields on history rows.
    const mine = body.history.find((r: any) => seeded.approved.includes(r.id));
    if (mine) {
      expect(mine.entityName).toBe("Resolved front door");
      expect(mine.guestName).toBe("Resolved Guest");
      expect(mine.ip).toBe("203.0.113.99");
      expect(mine.decidedAt).not.toBeNull();
    }
  });

  test("paginated mode: default limit 10, header + body total match the seeded delta", async () => {
    const { status, headers, body } = await callOpenRequests("?offset=0");
    expect(status).toBe(200);
    expect(body.historyLimit).toBe(10);
    expect(body.historyOffset).toBe(0);
    expect(body.history).toHaveLength(10);
    expect(headers.get("x-total-count")).toBe(String(expectedTotal()));
    expect(body.historyTotal).toBe(expectedTotal());
    // Pending payload rides along unchanged in paginated mode too.
    expect(body.requests.every((r: any) => r.status === "pending")).toBe(true);
  });

  test("pages are disjoint and stable: full walk has no dups/gaps, newest resolved first", async () => {
    const rows = await walkAll();
    expect(rows).toHaveLength(expectedTotal());
    const ids = rows.map((r: any) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Ordering: (decidedAt ?? createdAt) desc, id desc tiebreak.
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i];
      const prevKey = prev.decidedAt ?? prev.createdAt;
      const curKey = cur.decidedAt ?? cur.createdAt;
      expect(prevKey >= curKey).toBe(true);
      if (prevKey === curKey) expect(prev.id).toBeGreaterThan(cur.id);
    }
    // The seeded slice of the walk is exactly the seeded ids, newest first.
    const mine = ids.filter((id: number) => Object.values(seeded).flat().includes(id));
    const mineDesc = Object.values(seeded).flat().sort((a, b) => b - a);
    expect(mine).toEqual(mineDesc);
  });

  test("status filter returns only that decided status with its own total; pending/invalid rejected", async () => {
    for (const [statusName, count] of [["approved", 10], ["denied", 8], ["expired", 5]] as const) {
      const { status, headers, body } = await callOpenRequests(`?status=${statusName}&limit=100&offset=0`);
      expect(status).toBe(200);
      expect(body.history.every((r: any) => r.status === statusName)).toBe(true);
      expect(headers.get("x-total-count")).toBe(String(base[statusName] + count));
      expect(body.historyTotal).toBe(base[statusName] + count);
      const mine = body.history.map((r: any) => r.id).filter((id: number) => seeded[statusName].includes(id));
      expect(mine).toEqual([...seeded[statusName]].sort((a: number, b: number) => b - a));
    }
    for (const bad of ["pending", "bogus", "APPROVED"]) {
      const { status, body } = await callOpenRequests(`?status=${bad}`);
      expect(status, bad).toBe(400);
      expect(body.code).toBe("invalid_body");
    }
    // Empty status param means "all decided" (no filter), like /activity.
    const empty = await callOpenRequests("?status=&limit=1");
    expect(empty.status).toBe(200);
    expect(empty.headers.get("x-total-count")).toBe(String(expectedTotal()));
  });

  test("caps: limit clamps to [1, 100], offset clamps at 0 and past the end returns an empty page with the total", async () => {
    const tiny = await callOpenRequests("?limit=0&offset=0");
    expect(tiny.body.historyLimit).toBe(1);
    expect(tiny.body.history).toHaveLength(1);

    const huge = await callOpenRequests("?limit=99999&offset=0");
    expect(huge.body.historyLimit).toBe(100);
    expect(huge.body.history.length).toBeLessThanOrEqual(100);

    const negative = await callOpenRequests("?limit=5&offset=-40");
    expect(negative.body.historyOffset).toBe(0);
    expect(negative.body.history).toHaveLength(5);

    const past = await callOpenRequests(`?limit=10&offset=${expectedTotal() + 50}`);
    expect(past.status).toBe(200);
    expect(past.body.history).toEqual([]);
    expect(past.headers.get("x-total-count")).toBe(String(expectedTotal()));
    expect(past.body.historyTotal).toBe(expectedTotal());
  });

  test("direct DB layer: listDecidedOpenRequests + countDecidedOpenRequests agree with the endpoint", async () => {
    const db = await import("@/db");
    expect(await db.countDecidedOpenRequests()).toBe(expectedTotal());
    expect(await db.countDecidedOpenRequests({ status: "denied" })).toBe(base.denied + 8);

    const page = await db.listDecidedOpenRequests({ status: "denied", limit: 3, offset: 0 });
    expect(page).toHaveLength(3);
    expect(page.every((r) => r.status === "denied")).toBe(true);

    const rest = await db.listDecidedOpenRequests({ status: "denied", limit: 100, offset: 3 });
    const mine = [...page, ...rest]
      .map((r) => r.id)
      .filter((id: number) => seeded.denied.includes(id));
    expect(mine).toEqual([...seeded.denied].sort((a, b) => b - a));
  });
});
