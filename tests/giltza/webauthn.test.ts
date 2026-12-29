import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";
// App modules are imported dynamically (below) so DATABASE_URL above is set
// before `@/env` first evaluates — same pattern as tests/db/guests.test.ts.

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

const realFetch = globalThis.fetch;
const OPEN_IP = "203.0.113.77";

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

describe("WebAuthn RP derivation (pure)", () => {
  it("accepts https domains and loopback, rejects http/IPs/garbage", async () => {
    const { deriveWebAuthnOrigin } = await import("@/shared/webauthn");
    expect(deriveWebAuthnOrigin("https://puertas.example.com")).toEqual({
      origin: "https://puertas.example.com",
      rpID: "puertas.example.com",
    });
    expect(deriveWebAuthnOrigin("https://puertas.example.com:8443/app/")).toEqual({
      origin: "https://puertas.example.com:8443",
      rpID: "puertas.example.com",
    });
    expect(deriveWebAuthnOrigin("http://localhost:8099")).toEqual({
      origin: "http://localhost:8099",
      rpID: "localhost",
    });
    expect(deriveWebAuthnOrigin("http://puertas.example.com")).toBeNull();
    expect(deriveWebAuthnOrigin("https://192.168.1.10:8099")).toBeNull();
    expect(deriveWebAuthnOrigin("http://192.168.1.10:8099")).toBeNull();
    expect(deriveWebAuthnOrigin("not a url")).toBeNull();
    expect(deriveWebAuthnOrigin("")).toBeNull();
    expect(deriveWebAuthnOrigin(null)).toBeNull();
  });

  it("create gate: unusable configured URL blocks, empty stays permissive", async () => {
    const { isWebAuthnExternalUrlUsable } = await import("@/shared/webauthn");
    expect(isWebAuthnExternalUrlUsable("")).toBe(true);
    expect(isWebAuthnExternalUrlUsable("https://puertas.example.com")).toBe(true);
    expect(isWebAuthnExternalUrlUsable("http://192.168.1.10:8099")).toBe(false);
    expect(isWebAuthnExternalUrlUsable("http://puertas.example.com")).toBe(false);
  });

  it("validateOpenBody accepts a passkey assertion without deviceKey", async () => {
    const { validateOpenBody } = await import("@/shared/giltza");
    const withAssertion = validateOpenBody({
      slug: "ana-1",
      entity_id: "lock.x",
      webauthn: { id: "cred-1", type: "public-key" },
    });
    expect(withAssertion.ok).toBe(true);
    // Neither credential nor assertion still fails.
    expect(validateOpenBody({ slug: "a", entity_id: "lock.x" }).ok).toBe(false);
  });
});

describe("passkey guest flows (routes + DB)", () => {
  let db: typeof import("@/db");
  let guest: Awaited<ReturnType<typeof import("@/db").createGuest>>;
  let entity: Awaited<ReturnType<typeof import("@/db").createEntity>>;

  beforeAll(async () => {
    db = await import("@/db");
    await db.setConfig("external_url", "");
    await db.setConfig("ha_url", "");
    await db.setConfig("ha_token", "");
    // No real HA: any accidental actuation attempt would throw here, and the
    // passkey gates under test all fail before the HA call anyway.
    globalThis.fetch = (async () => {
      throw new Error("stub: network disabled in webauthn test");
    }) as typeof fetch;
    entity = await db.createEntity("Puerta Passkey", `lock.pk-${Date.now()}`, "lock", "unlock");
    guest = await db.createGuest({ name: "Passkey Guest", requirePasskey: true });
    await db.grantGuestEntity(guest.slug, entity.id);
    (await import("@/shared/webauthn")).resetWebAuthnChallenges();
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    try {
      await db.setConfig("external_url", "");
      await db.deleteGuest(guest.slug);
      await db.deleteEntity(entity.id);
    } catch {}
  });

  async function callAccess() {
    const { GET } = await import("@/web/pages/api/giltza/guests/[slug]/access");
    const request = new Request(`http://localhost/api/giltza/guests/${guest.slug}/access`);
    return jsonOf((await GET({ params: { slug: guest.slug }, request, clientAddress: "127.0.0.1" } as any)) as Response);
  }

  async function postRoute(path: string, body: unknown, ip = "127.0.0.1") {
    const mod = await import(path);
    const request = new Request(`http://localhost${path.replace("@/web", "/api")}/${guest.slug}/x`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "bun-test" },
      body: JSON.stringify(body),
    });
    return jsonOf((await mod.POST({ params: { slug: guest.slug }, request, clientAddress: ip } as any)) as Response);
  }

  async function callOpen(body: Record<string, unknown>, ip = OPEN_IP) {
    const { POST } = await import("@/web/pages/api/giltza/open");
    const request = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return jsonOf((await POST({ request, clientAddress: ip } as any)) as Response);
  }

  it("access contract exposes passkey state (not enrolled yet)", async () => {
    const { status, body } = await callAccess();
    expect(status).toBe(200);
    expect(body.requirePasskey).toBe(true);
    expect(body.passkeyEnrolled).toBe(false);
    expect(body.passkeyCount).toBe(0);
    expect(body.passkeyCredentialIds).toEqual([]);
    expect(body.linkable).toBe(true);
    expect(body.needsPassword).toBe(false);
  });

  it("register-options issues a localhost-RP ceremony; bogus attestations fail and burn the challenge", async () => {
    const opts = await postRoute("@/web/pages/api/giltza/guests/[slug]/webauthn/register-options", {});
    expect(opts.status).toBe(200);
    expect(typeof opts.body.challenge).toBe("string");
    expect(opts.body.rp.id).toBe("localhost");

    const bogus = {
      id: "bogus-cred",
      type: "public-key",
      rawId: "bogus-cred",
      response: { clientDataJSON: "e30", attestationObject: "e30" },
    };
    const first = await postRoute("@/web/pages/api/giltza/guests/[slug]/webauthn/register", { response: bogus });
    expect(first.status).toBe(403);
    expect(first.body.code).toBe("passkey_invalid");
    // Challenge was consumed by the failed attempt: a replay also fails.
    const replay = await postRoute("@/web/pages/api/giltza/guests/[slug]/webauthn/register", { response: bogus });
    expect(replay.status).toBe(403);
    expect(replay.body.code).toBe("passkey_invalid");

    const missing = await postRoute("@/web/pages/api/giltza/guests/[slug]/webauthn/register", {});
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe("passkey_required");
  });

  it("legacy device bind is closed in passkey mode (no deviceKey bypass)", async () => {
    const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
    const request = new Request(`http://localhost/api/giltza/guests/${guest.slug}/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey: "device-key-passkey-bypass" }),
    });
    const res = await jsonOf((await POST({ params: { slug: guest.slug }, request, clientAddress: "127.0.0.1" } as any)) as Response);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("passkey_required");
    expect(await db.countGuestDevices(guest.slug)).toBe(0);
  });

  it("open without an assertion is passkey_required; with a bogus one, passkey_invalid", async () => {
    // Even presenting a deviceKey (as the guest page always sends one), a
    // passkey access ignores it: without an assertion there is no opening.
    const noAssertion = await callOpen({ slug: guest.slug, deviceKey: "some-device-key", entity_id: entity.entity_id });
    expect(noAssertion.status).toBe(403);
    expect(noAssertion.body.code).toBe("passkey_required");

    const cred = await db.createGuestCredential({
      guestSlug: guest.slug,
      credentialId: "dGVzdC1jcmVkZW50aWFsLWlk",
      publicKey: "dGVzdC1wdWJsaWMta2V5",
      counter: 0,
      transports: ["internal"],
      deviceType: "singleDevice",
      backedUp: false,
      label: "TestPC",
    });
    expect(cred.guestSlug).toBe(guest.slug);
    expect(await db.countGuestCredentials(guest.slug)).toBe(1);
    expect((await db.getGuestCredentialByCredentialId(cred.credentialId))?.publicKey).toBe("dGVzdC1wdWJsaWMta2V5");

    const access = await callAccess();
    expect(access.body.passkeyEnrolled).toBe(true);
    expect(access.body.passkeyCount).toBe(1);
    // Ids only: the public payload never carries public keys or counters.
    expect(access.body.passkeyCredentialIds).toEqual(["dGVzdC1jcmVkZW50aWFsLWlk"]);
    expect(JSON.stringify(access.body)).not.toContain("dGVzdC1wdWJsaWMta2V5");

    // No authentication challenge was issued (options endpoint not called),
    // so even a well-formed envelope fails closed.
    const bogus = await callOpen({
      slug: guest.slug,
      entity_id: entity.entity_id,
      webauthn: { id: cred.credentialId, type: "public-key", response: { clientDataJSON: "e30" } },
    });
    expect(bogus.status).toBe(403);
    expect(bogus.body.code).toBe("passkey_invalid");
  });

  it("additional passkey enrollment requires assertion from the already-linked passkey (link alone is not enough)", async () => {
    // A credential already exists (previous test). Link possession alone must
    // NEVER enroll another credential: no assertion -> refused up front,
    // and a bogus assertion fails verification without storing anything.
    // (This replaces the old multi-device password as enrollment proof.)
    const bogusAttestation = { id: "bogus-2", type: "public-key", rawId: "bogus-2", response: { clientDataJSON: "e30", attestationObject: "e30" } };
    const noAssertion = await postRoute("@/web/pages/api/giltza/guests/[slug]/webauthn/register", {
      response: bogusAttestation,
    });
    expect(noAssertion.status).toBe(403);
    expect(noAssertion.body.code).toBe("passkey_existing_required");
    expect(await db.countGuestCredentials(guest.slug)).toBe(1);

    const bogusAssertion = await postRoute("@/web/pages/api/giltza/guests/[slug]/webauthn/register", {
      response: bogusAttestation,
      assertion: { id: "dGVzdC1jcmVkZW50aWFsLWlk", type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "e30", signature: "e30" } },
      entity_id: entity.entity_id,
    });
    expect(bogusAssertion.status).toBe(403);
    expect(bogusAssertion.body.code).toBe("passkey_invalid");
    expect(await db.countGuestCredentials(guest.slug)).toBe(1);

    // The admin bind-wait modal polls GET devices `count`: it must count the
    // enrolled credential (there is no guest_devices row in passkey mode) or
    // the modal would wait forever.
    const { createAdminSession } = await import("@/shared/auth");
    const token = await createAdminSession();
    const cookies = { get: (n: string) => (n === "session" ? { value: token } : undefined) };
    const { GET } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
    const req = new Request(`http://localhost/api/giltza/guests/${guest.slug}/devices`);
    const res = await jsonOf((await GET({ params: { slug: guest.slug }, request: req, cookies, clientAddress: "127.0.0.1" } as any)) as Response);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.credentials).toHaveLength(1);
    expect(res.body.credentials[0].label).toBe("TestPC");
    expect(res.body.firstBoundAt).toBeString();

    const { listGuestsWithMeta } = await import("@/shared/guest-api");
    const meta = (await listGuestsWithMeta()).find((g) => g?.slug === guest.slug);
    expect(meta?.deviceCount).toBe(1);
  });

  it("revoking one credential (and admin unlink) removes passkey authorization", async () => {
    expect(await db.deleteGuestCredential(guest.slug, "dGVzdC1jcmVkZW50aWFsLWlk")).toBe(true);
    expect(await db.countGuestCredentials(guest.slug)).toBe(0);
    const afterRevoke = await callOpen({ slug: guest.slug, deviceKey: "some-device-key", entity_id: entity.entity_id });
    expect(afterRevoke.body.code).toBe("passkey_required");

    await db.createGuestCredential({
      guestSlug: guest.slug,
      credentialId: "dGVzdC1jcmVkZW50aWFsLTI",
      publicKey: "dGVzdC1wdWJsaWMta2V5LTI",
    });
    await db.registerDevice(guest.slug, "device-key-unlink-cred");
    await db.unlinkGuestDevices(guest.slug);
    expect(await db.countGuestCredentials(guest.slug)).toBe(0);
    expect(await db.countGuestDevices(guest.slug)).toBe(0);
  });

  it("creation gate: http/IP public URL rejects requirePasskey, https allows it", async () => {
    const { createGuestFromBody } = await import("@/shared/guest-api");
    await db.setConfig("external_url", "http://192.168.1.10:8099");
    const blocked = await createGuestFromBody({ name: "Blocked PK", requirePasskey: true, entityIds: [] });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe("passkey_not_configured");

    await db.setConfig("external_url", "https://puertas.example.com");
    const allowed = await createGuestFromBody({ name: "Allowed PK", requirePasskey: true, entityIds: [] });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.body.requirePasskey).toBe(true);
      // Per-open verification defaults ON with the master switch.
      expect(allowed.body.requirePasskeyToOpen).toBe(true);
      await db.deleteGuest(allowed.body.slug);
    }

    // Passkey forces the multi-device password OFF even when asked for both.
    const forced = await createGuestFromBody({
      name: "Forced PK",
      requirePasskey: true,
      requirePasskeyToOpen: false,
      allowMultiDevice: true,
      password: "Str0ng!Pass",
      entityIds: [],
    });
    expect(forced.ok).toBe(true);
    if (forced.ok) {
      expect(forced.body.requirePasskey).toBe(true);
      expect(forced.body.requirePasskeyToOpen).toBe(false);
      expect(forced.body.allowMultiDevice).toBeFalsy();
      expect(forced.body.hasPassword).toBe(false);
      await db.deleteGuest(forced.body.slug);
    }
    await db.setConfig("external_url", "");
  });

  it("linking-only tier: opens authorize with the bound deviceKey, no assertion asked", async () => {
    const tier3 = await db.createGuest({ name: "Linking Only PK", requirePasskey: true, requirePasskeyToOpen: false });
    const key = `tier3-device-${tier3.slug}`;
    const ip = "203.0.113.78";
    try {
      await db.grantGuestEntity(tier3.slug, entity.id);
      await db.registerDevice(tier3.slug, key);
      await db.createGuestCredential({
        guestSlug: tier3.slug,
        credentialId: "dGllcjMtY3JlZA",
        publicKey: "dGllcjMtcHVi",
      });

      // Access contract exposes the tier.
      const { GET } = await import("@/web/pages/api/giltza/guests/[slug]/access");
      const accessReq = new Request(`http://localhost/api/giltza/guests/${tier3.slug}/access`, {
        headers: { "X-Device-Key": key },
      });
      const access = await jsonOf((await GET({ params: { slug: tier3.slug }, request: accessReq, clientAddress: "127.0.0.1" } as any)) as Response);
      expect(access.body.requirePasskey).toBe(true);
      expect(access.body.requirePasskeyToOpen).toBe(false);
      expect(access.body.deviceRegistered).toBe(true);

      // Bound deviceKey, NO assertion: passes every auth gate and reaches
      // Home Assistant (a 500 from the HA layer — ha_token_missing locally
      // with an empty token, ha_error under CI's env token — either way
      // distinct from any 403 auth code, which is the point of this tier).
      const opened = await callOpen({ slug: tier3.slug, deviceKey: key, entity_id: entity.entity_id }, ip);
      expect(opened.status).toBe(500);
      expect(["ha_error", "ha_token_missing"]).toContain(opened.body.code);

      // Unbound deviceKey still rejected in this tier.
      const unbound = await callOpen({ slug: tier3.slug, deviceKey: "tier3-unbound-key", entity_id: entity.entity_id }, ip);
      expect(unbound.status).toBe(403);
      expect(unbound.body.code).toBe("device_not_registered");
    } finally {
      await db.deleteGuest(tier3.slug);
    }
  });

  it("PUT enabling passkey clears multi-device + password hash", async () => {
    const target = await db.createGuest({
      name: "Put PK",
      allowMultiDevice: true,
      passwordHash: db.hashGuestPassword("Str0ng!Pass"),
    });
    try {
      await db.setConfig("external_url", "https://puertas.example.com");
      const { createAdminSession } = await import("@/shared/auth");
      const token = await createAdminSession();
      const cookies = { get: (n: string) => (n === "session" ? { value: token } : undefined) };
      const { PUT } = await import("@/web/pages/api/giltza/guests/[slug]");
      const request = new Request(`http://localhost/api/giltza/guests/${target.slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requirePasskey: true, allowMultiDevice: true }),
      });
      const res = await jsonOf((await PUT({ request, cookies, params: { slug: target.slug }, clientAddress: "127.0.0.1" } as any)) as Response);
      expect(res.status).toBe(200);
      expect(res.body.requirePasskey).toBe(true);
      expect(res.body.allowMultiDevice).toBeFalsy();
      expect(res.body.hasPassword).toBe(false);

      // The per-open toggle flips independently of the master switch.
      const off = await jsonOf(
        (await PUT({
          request: new Request(`http://localhost/api/giltza/guests/${target.slug}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ requirePasskeyToOpen: false }),
          }),
          cookies,
          params: { slug: target.slug },
          clientAddress: "127.0.0.1",
        } as any)) as Response,
      );
      expect(off.status).toBe(200);
      expect(off.body.requirePasskey).toBe(true);
      expect(off.body.requirePasskeyToOpen).toBe(false);
    } finally {
      await db.setConfig("external_url", "");
      await db.deleteGuest(target.slug);
    }
  });
});
