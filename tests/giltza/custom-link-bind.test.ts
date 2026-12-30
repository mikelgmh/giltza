import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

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
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

async function postCustomLink(slug: string, body: unknown, cookies: Cookies) {
  const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/custom-link");
  const request = new Request(`http://localhost/api/giltza/guests/${slug}/custom-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return jsonOf((await POST({ request, cookies, params: { slug } } as any)) as Response);
}

async function bindDevice(slug: string, deviceKey: string, opts?: { ip?: string; password?: string }) {
  const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
  const request = new Request(`http://localhost/api/giltza/guests/${slug}/devices`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "bun-test" },
    body: JSON.stringify({ deviceKey, ...(opts?.password ? { password: opts.password } : {}) }),
  });
  return jsonOf((await POST({ params: { slug }, request, clientAddress: opts?.ip ?? "127.0.0.1" } as any)) as Response);
}

async function getAccess(slug: string, deviceKey = "") {
  const { GET } = await import("@/web/pages/api/giltza/guests/[slug]/access");
  const request = new Request(`http://localhost/api/giltza/guests/${slug}/access`, {
    headers: deviceKey ? { "X-Device-Key": deviceKey } : {},
  });
  return jsonOf((await GET({ params: { slug }, request, clientAddress: "127.0.0.1" } as any)) as Response);
}

/** Force the issued-at timestamp into the past (window expired). */
async function backdate(slug: string): Promise<void> {
  const { getDb, guestsTable } = await import("@/db/connection");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  await db.update(guestsTable).set({ linkIssuedAt: "2020-01-01 00:00:00" }).where(eq(guestsTable.slug, slug));
}

describe("custom link + first-bind window", () => {
  it("parses DB timestamps as UTC for the bind deadline (TZ-independent)", async () => {
    const { linkBindDeadline } = await import("@/shared/guest-api");
    // 13:12:28 UTC wall + 5 min window — must equal the UTC epoch regardless
    // of the process timezone (a local parse shifts it by the TZ offset).
    expect(linkBindDeadline({ linkIssuedAt: "2026-12-28 13:12:28" })?.getTime()).toBe(Date.UTC(2026, 11, 28, 13, 17, 28));
  });

  it("T4 policy: compliant passphrases and generated-style slugs pass; short or digit-less fail", async () => {
    const { validateCustomSlug } = await import("@/shared/guest-api");
    expect(validateCustomSlug("familia-visita-2026")).toEqual({ ok: true, slug: "familia-visita-2026" });
    expect(validateCustomSlug("clave-2026-xxxx1").ok).toBe(true); // exactly 16 chars, letter+digit
    // A generated slug (name + 128-bit hex suffix) is unaffected by the policy.
    expect(validateCustomSlug("invitado-0123456789abcdef0123456789abcdef").ok).toBe(true);
    expect(validateCustomSlug("mikel").ok).toBe(false); // bare name
    expect(validateCustomSlug("mikel-custom").ok).toBe(false); // short, no digit
    expect(validateCustomSlug("abcdefghijklmnop").ok).toBe(false); // 16 chars but no digit
    expect(validateCustomSlug("clave-2026-xxxx").ok).toBe(false); // 15 chars with digit: still too short
  });

  let db: typeof import("@/db");
  let cookies: Cookies;

  beforeAll(async () => {
    db = await import("@/db");
    cookies = await adminCookies();
  });

  it("sets a personalised slug, moves grants, drops bindings and reissues", async () => {
    const guest = await db.createGuest({ name: "Custom Me", relation: "Visita" });
    const door = await db.createEntity("Door Custom", "lock.custom_door", "lock", "open");
    await db.grantGuestEntity(guest.slug, door.id);
    expect((await bindDevice(guest.slug, "device-key-alpha-1")).status).toBe(201);

    const res = await postCustomLink(guest.slug, { slug: "mikel-custom-77x" }, cookies);
    expect(res.status).toBe(200);
    expect(res.body.slug).toBe("mikel-custom-77x");
    expect(res.body.entities.map((e: any) => e.id)).toEqual([door.id]);
    expect(await db.getGuestBySlug(guest.slug)).toBeNull();
    // Bindings dropped (fresh first bind) and window restarted.
    expect(await db.countGuestDevices("mikel-custom-77x")).toBe(0);
    const stored = (await db.getGuestBySlug("mikel-custom-77x"))!;
    expect(stored.linkIssuedAt).toBeString();
    // linkIssuedAt is a DB UTC wall: parse as UTC (append Z) so the diff is
    // TZ-independent — a local parse shifts it by the process TZ offset.
    expect(Date.now() - Date.parse(stored.linkIssuedAt!.replace(" ", "T") + "Z")).toBeLessThan(60_000);
    // The new link binds immediately.
    expect((await bindDevice("mikel-custom-77x", "device-key-beta-22")).status).toBe(201);
  });

  it("validates custom slugs: format, reserved words, taken and unchanged", async () => {
    const guest = await db.createGuest({ name: "Validate Me" });

    expect((await postCustomLink(guest.slug, { slug: "BAD SLUG!" }, cookies)).status).toBe(400);
    expect((await postCustomLink(guest.slug, { slug: "ab" }, cookies)).body.code).toBe("invalid_slug");
    expect((await postCustomLink(guest.slug, { slug: "login" }, cookies)).body.code).toBe("invalid_slug");
    // T4: short / predictable custom slugs are rejected (the link is the
    // credential): a bare name, a short hyphenated name with no digit, and
    // a digits-only value all fail with the same invalid_slug code.
    expect((await postCustomLink(guest.slug, { slug: "mikel" }, cookies)).body.code).toBe("invalid_slug");
    expect((await postCustomLink(guest.slug, { slug: "mikel-custom" }, cookies)).body.code).toBe("invalid_slug");
    expect((await postCustomLink(guest.slug, { slug: "familia-visita" }, cookies)).body.code).toBe("invalid_slug");
    expect((await postCustomLink(guest.slug, { slug: "1234567890123456" }, cookies)).body.code).toBe("invalid_slug");
    expect((await postCustomLink(guest.slug, { slug: "mikel-custom-77x" }, cookies)).status).toBe(409);
    expect((await postCustomLink(guest.slug, { slug: "mikel-custom-77x" }, cookies)).body.code).toBe("slug_taken");
    expect((await postCustomLink(guest.slug, { slug: guest.slug }, cookies)).status).toBe(400);
    expect((await postCustomLink("no-existe-0000", { slug: "whatever-12-xyz9" }, cookies)).status).toBe(404);
  });

  it("blocks the first bind after the 5-minute window; bound devices unaffected", async () => {
    const fresh = await db.createGuest({ name: "Window Fresh" });
    expect((await bindDevice(fresh.slug, "device-key-fresh-1")).status).toBe(201);
    await backdate(fresh.slug);
    // Already bound: reposting the same key stays idempotent 200.
    const again = await bindDevice(fresh.slug, "device-key-fresh-1");
    expect(again.status).toBe(200);
    expect(again.body.already).toBe(true);

    const stale = await db.createGuest({ name: "Window Stale" });
    await backdate(stale.slug);
    const blocked = await bindDevice(stale.slug, "device-key-stale-1");
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("bind_window_expired");
    expect(await db.countGuestDevices(stale.slug)).toBe(0);

    const access = await getAccess(stale.slug);
    expect(access.status).toBe(200);
    expect(access.body.bindExpired).toBe(true);
    expect(access.body.linkable).toBe(false);
    // bindDeadlineAt is a UTC wall (backdated issued-at 2020-01-01 00:00:00 UTC
    // + 5 min) — must read 00:05:00 under any process TZ, not a local wall.
    expect(access.body.bindDeadlineAt).toBe("2020-01-01 00:05:00");
  });

  it("creating with a custom slug uses it from the start (and 409s when taken)", async () => {
    const { POST } = await import("@/web/pages/api/giltza/guests");
    const mk = async (body: unknown, cookies: Cookies) =>
      jsonOf(
        (await (POST as any)({
          request: new Request("http://localhost/api/giltza/guests", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
          cookies,
        })) as Response,
      );

    const created = await mk({ name: "Alta Custom", customSlug: "alta-custom-123x" }, cookies);
    expect(created.status).toBe(201);
    expect(created.body.slug).toBe("alta-custom-123x");
    expect(created.body.linkIssuedAt).toBeString();
    expect((await bindDevice("alta-custom-123x", "device-key-alta-1")).status).toBe(201);

    const taken = await mk({ name: "Alta Custom Dos", customSlug: "alta-custom-123x" }, cookies);
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("slug_taken");

    const invalid = await mk({ name: "Alta Mala", customSlug: "NO VALE!" }, cookies);
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("invalid_slug");
  });

  it("guest password budget is global per slug across distinct IPs", async () => {
    const { hashGuestPassword } = await import("@/db");
    const g = await db.createGuest({ name: "Multi Global", allowMultiDevice: true, passwordHash: hashGuestPassword("Str0ng!Pass") });
    expect((await bindDevice(g.slug, "device-key-multi-1")).status).toBe(201);
    let last: Awaited<ReturnType<typeof bindDevice>> | null = null;
    for (let i = 1; i <= 11; i++) {
      last = await bindDevice(g.slug, `device-key-multi-x${i}`, { ip: `203.0.113.${i}`, password: "WrongPass1!" });
      if (i < 11) expect(last.status).toBe(403); // fresh per-IP bucket each time
    }
    expect(last!.status).toBe(429); // global per-slug budget spent
    expect(last!.body.code).toBe("rate_limited");
  });

  it("guest list meta exposes deviceCount for the bind-state display", async () => {
    const { listGuestsWithMeta } = await import("@/shared/guest-api");
    const g = await db.createGuest({ name: "Count Me" });
    expect((await bindDevice(g.slug, "device-key-count-1")).status).toBe(201);
    const list = await listGuestsWithMeta();
    expect(list.find((x) => x?.slug === g.slug)?.deviceCount).toBe(1);
  });

  it("per-guest manifest pins start_url/scope to the invitation URL", async () => {
    const { GET } = await import("@/web/pages/guest/[slug]/manifest.webmanifest");
    const guest = await db.createGuest({ name: "Manifest Guest" });
    const res = (await GET({ params: { slug: guest.slug } } as any)) as Response;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe("Giltza");
    expect(body.start_url).toBe(`/guest/${guest.slug}`);
    expect(body.scope).toBe(`/guest/${guest.slug}`);
    const missing = (await GET({ params: { slug: "no-existe-0000" } } as any)) as Response;
    expect(missing.status).toBe(404);
  });

  it("regenerating or admin-unlinking reopens the bind window", async () => {
    const stale = await db.createGuest({ name: "Window Regen" });
    await backdate(stale.slug);
    expect((await bindDevice(stale.slug, "device-key-regen-1")).status).toBe(403);

    const rotated = await db.regenerateGuestSlug(stale.slug);
    expect(rotated).not.toBeNull();
    expect((await bindDevice(rotated!.slug, "device-key-regen-2")).status).toBe(201);

    const bound = await db.createGuest({ name: "Window Unlink" });
    expect((await bindDevice(bound.slug, "device-key-unlink-1")).status).toBe(201);
    await backdate(bound.slug);
    expect(await db.unlinkGuestDevices(bound.slug)).toBe(1);
    expect((await bindDevice(bound.slug, "device-key-unlink-2")).status).toBe(201);
  });
});
