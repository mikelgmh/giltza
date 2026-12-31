import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

// Item 69: an access that expired by time (the expiry cron deactivated it,
// active=0, derived status "caducado") must reactivate when an edit extends
// its duration into the future — the console edit payload sends no `active`
// field. A manually revoked access (not expired) must NOT silently
// reactivate from a duration-only edit.

afterAll(async () => {
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
  } catch {}
});

type Cookies = { get: (name: string) => { value: string } | undefined };

async function adminCookies(): Promise<Cookies> {
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

async function jsonOf(res: Response) {
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {}
  return { status: res.status, body: parsed };
}

const fmtDb = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

describe("editing an expired access reactivates it (Item 69)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let writeToken: string;

  async function consolePut(slug: string, body: unknown) {
    const { PUT } = await import("@/web/pages/api/giltza/guests/[slug]");
    return jsonOf((await PUT({
      request: new Request(`http://localhost/api/giltza/guests/${slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      cookies,
      params: { slug },
    } as any)) as Response);
  }

  async function v1Put(slug: string, body: unknown) {
    const { PUT } = await import("@/web/pages/api/v1/guests/[slug]");
    return jsonOf((await PUT({
      request: new Request(`http://x/api/v1/guests/${slug}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${writeToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      params: { slug },
    } as any)) as Response);
  }

  /** Create a guest already past its expiresAt and run the real expiry cron
   *  pass over it, exactly as production does every 60s (active=0). */
  async function makeCronExpired(name: string) {
    const past = new Date(Date.now() - 2 * 86400_000);
    const guest = await db.createGuest({
      name,
      expiresAt: fmtDb(past),
      expiresLabel: "En 24 horas",
      expiryPreset: "24h",
      active: 1,
    });
    const { expireExpiredGuests } = await import("@/shared/giltza");
    const deactivated = await expireExpiredGuests(new Date());
    expect(deactivated).toContain(guest.slug);
    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(0);
    expect(db.deriveGuestAccessStatus(stored)).toBe("caducado");
    expect(db.isGuestAccessValid(stored)).toBe(false);
    return guest;
  }

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try {
        if (existsSync(f)) unlinkSync(f);
      } catch {}
    }
    db = await import("@/db");
    cookies = await adminCookies();
    writeToken = (await db.createApiToken("Expiry reactivation write", "write")).token;
  });

  it("console PUT extending duration to 24h reactivates a cron-expired access", async () => {
    const guest = await makeCronExpired("Expired Console");

    // The console edit payload shape (AccessConsole.updatePerson): preset +
    // schedule, no `active` field.
    const res = await consolePut(guest.slug, { expiryPreset: "24h", schedule: null });
    expect(res.status).toBe(200);
    expect(res.body.active).toBeTruthy();
    expect(res.body.valid).toBe(true);

    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(1);
    expect(db.isGuestAccessValid(stored)).toBe(true);
    expect(db.deriveGuestAccessStatus(stored)).toBe("vigente");
    // ~24h from edit time.
    const exp = new Date(stored.expiresAt!.replace(" ", "T")).getTime();
    expect(exp).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(exp).toBeLessThan(Date.now() + 25 * 3600_000);
  });

  it("v1 PUT extending duration to 24h reactivates a cron-expired access (parity)", async () => {
    const guest = await makeCronExpired("Expired V1");

    const res = await v1Put(guest.slug, { expiryPreset: "24h", schedule: null });
    expect(res.status).toBe(200);
    expect(res.body.active).toBeTruthy();
    expect(res.body.valid).toBe(true);

    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(1);
    expect(db.isGuestAccessValid(stored)).toBe(true);
    expect(db.deriveGuestAccessStatus(stored)).toBe("vigente");
  });

  it("extending an expired access into a future schedule reactivates it as programado", async () => {
    const guest = await makeCronExpired("Expired Scheduled");
    const tomorrow = new Date(Date.now() + 86400_000);

    const res = await consolePut(guest.slug, {
      expiryPreset: "custom",
      expiresAt: `${ymd(tomorrow)} 18:00:00`,
      schedule: { mode: "once", startDate: ymd(tomorrow), startTime: "09:00", endDate: ymd(tomorrow), endTime: "18:00" },
    });
    expect(res.status).toBe(200);
    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(1);
    expect(db.deriveGuestAccessStatus(stored)).toBe("programado");
    expect(db.isGuestAccessValid(stored)).toBe(false); // not started yet
  });

  it("a manually revoked (not expired) access does NOT reactivate from a duration-only edit", async () => {
    const future = new Date(Date.now() + 7 * 86400_000);
    const guest = await db.createGuest({
      name: "Manually Revoked",
      expiresAt: fmtDb(future),
      expiresLabel: "En 7 días",
      expiryPreset: "7d",
      active: 1,
    });
    await db.setGuestActive(guest.slug, false);
    expect(db.deriveGuestAccessStatus((await db.getGuestBySlug(guest.slug))!)).toBe("revocado");

    const res = await consolePut(guest.slug, { expiryPreset: "24h", schedule: null });
    expect(res.status).toBe(200);
    expect(res.body.active).toBeFalsy();
    expect(res.body.valid).toBe(false);

    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(0);
    expect(db.deriveGuestAccessStatus(stored)).toBe("revocado");
  });

  it("an explicit active:false in the same edit still wins over reactivation", async () => {
    const guest = await makeCronExpired("Expired Explicit Off");

    const res = await consolePut(guest.slug, { expiryPreset: "24h", active: false });
    expect(res.status).toBe(200);
    expect(res.body.active).toBeFalsy();

    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(0);
    expect(db.deriveGuestAccessStatus(stored)).toBe("revocado");
    expect(db.isGuestAccessValid(stored)).toBe(false);
  });

  it("extending to a still-past expiry does not reactivate", async () => {
    const guest = await makeCronExpired("Expired Still Past");
    const past = fmtDb(new Date(Date.now() - 86400_000));

    const res = await consolePut(guest.slug, { expiryPreset: "custom", expiresAt: past });
    expect(res.status).toBe(200);

    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.active).toBe(0);
    expect(db.deriveGuestAccessStatus(stored)).toBe("caducado");
  });
});
