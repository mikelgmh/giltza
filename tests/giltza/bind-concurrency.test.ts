import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";
import { createECDH } from "node:crypto";

// T3 acceptance, mirroring open-concurrency.test.ts: two SIMULTANEOUS first
// binds (Promise.all twins) against the same fresh link must produce
// exactly ONE winner. Covered on both public bind surfaces:
// - legacy deviceKey (POST .../devices): different keys -> one 201 + one
//   409 device_already_registered; same key -> 201 + idempotent 200.
// - passkey (POST .../webauthn/register): two different VALID
//   attestations raced -> one 201 + one 403 passkey_existing_required, and
//   exactly one credential row survives. The attestations are real
//   fmt-"none" WebAuthn responses built below (P-256 keypair + hand-rolled
//   CBOR authData), so the loser is refused by the re-read inside the lock,
//   not by crypto failure.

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

const b64url = (data: Uint8Array | string) =>
  Buffer.from(data as Uint8Array).toString("base64url");

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

let ipN = 0;
const freshIp = () => `198.51.100.${10 + ipN++}`;

async function bindDevice(slug: string, deviceKey: string, ip: string) {
  const { POST } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
  const request = new Request(`http://localhost/api/giltza/guests/${slug}/devices`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "bun-test" },
    body: JSON.stringify({ deviceKey }),
  });
  return jsonOf((await POST({ params: { slug }, request, clientAddress: ip } as any)) as Response);
}

// ── Minimal CBOR encoder (maps/text/bytes/ints) for a fmt-"none" attestation ──

function cborHead(major: number, v: number): number[] {
  if (v < 24) return [(major << 5) | v];
  if (v < 256) return [(major << 5) | 24, v];
  if (v < 65536) return [(major << 5) | 25, (v >> 8) & 255, v & 255];
  return [(major << 5) | 26, (v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function cborEncode(value: unknown): Uint8Array {
  if (typeof value === "number") {
    return new Uint8Array(value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value));
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return new Uint8Array([...cborHead(3, bytes.length), ...bytes]);
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array([...cborHead(2, value.length), ...value]);
  }
  if (Array.isArray(value)) {
    // Map entries encoded as [key, value] pairs.
    const out: number[] = [...cborHead(5, value.length)];
    for (const [k, v] of value as Array<[unknown, unknown]>) {
      out.push(...cborEncode(k), ...cborEncode(v));
    }
    return new Uint8Array(out);
  }
  throw new Error("cborEncode: unsupported value");
}

const concat = (parts: Uint8Array[]) => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
};

/** Build a genuine fmt-"none" registration response for `challenge`. */
async function makeAttestation(challenge: string, credSeed: string) {
  // P-256 keypair via node:crypto (Bun's WebCrypto generateKey/exportKey
  // pair does not round-trip in this runtime): uncompressed point 0x04||x||y.
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const raw = new Uint8Array(ecdh.getPublicKey());
  const x = raw.slice(1, 33);
  const y = raw.slice(33, 65);
  const credId = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credSeed)),
  );
  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode("localhost")),
  );
  const cose = cborEncode([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]);
  const credLen = new Uint8Array([(credId.length >> 8) & 255, credId.length & 255]);
  // flags 0x45 = UP | UV | AT; signCount 0; zero AAGUID.
  const authData = concat([
    rpIdHash,
    new Uint8Array([0x45, 0, 0, 0, 0]),
    new Uint8Array(16),
    credLen,
    credId,
    cose,
  ]);
  const clientDataJSON = JSON.stringify({
    type: "webauthn.create",
    challenge,
    origin: "http://localhost",
    crossOrigin: false,
  });
  const attestationObject = cborEncode([
    ["fmt", "none"],
    ["attStmt", []],
    ["authData", authData],
  ]);
  return {
    id: b64url(credId),
    rawId: b64url(credId),
    type: "public-key",
    response: {
      clientDataJSON: b64url(clientDataJSON),
      attestationObject: b64url(attestationObject),
    },
  };
}

describe("concurrent first binds (T3)", () => {
  let db: typeof import("@/db");

  beforeAll(async () => {
    db = await import("@/db");
    await db.setConfig("external_url", "");
    await db.setConfig("ha_url", "");
    await db.setConfig("ha_token", "");
  });

  it("deviceKey: Promise.all twins with different keys — exactly one 201, one 409, one row", async () => {
    const guest = await db.createGuest({ name: "Bind Race A" });
    try {
      const [a, b] = await Promise.all([
        bindDevice(guest.slug, `race-a-key-${guest.slug}`, freshIp()),
        bindDevice(guest.slug, `race-b-key-${guest.slug}`, freshIp()),
      ]);
      const results = [a, b];
      const winner = results.find((r) => r.status === 201);
      const loser = results.find((r) => r.status === 409);
      expect(winner).toBeDefined();
      expect(loser).toBeDefined();
      expect(loser!.body.code).toBe("device_already_registered");
      expect(await db.countGuestDevices(guest.slug)).toBe(1);
    } finally {
      await db.deleteGuest(guest.slug);
    }
  });

  it("deviceKey: Promise.all twins with the SAME key — 201 then idempotent 200, never 500", async () => {
    const guest = await db.createGuest({ name: "Bind Race B" });
    try {
      const key = `race-same-key-${guest.slug}`;
      const [a, b] = await Promise.all([
        bindDevice(guest.slug, key, freshIp()),
        bindDevice(guest.slug, key, freshIp()),
      ]);
      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 201]);
      const already = [a, b].find((r) => r.status === 200)!;
      expect(already.body.success).toBe(true);
      expect(already.body.already).toBe(true);
      expect(await db.countGuestDevices(guest.slug)).toBe(1);
      // Sequential re-post of the same key stays idempotent too.
      const again = await bindDevice(guest.slug, key, freshIp());
      expect(again.status).toBe(200);
      expect(again.body.already).toBe(true);
      expect(await db.countGuestDevices(guest.slug)).toBe(1);
    } finally {
      await db.deleteGuest(guest.slug);
    }
  });

  it("passkey: Promise.all twins with two valid attestations — exactly one enrolled", async () => {
    const guest = await db.createGuest({ name: "Bind Race PK", requirePasskey: true });
    try {
      // One ceremony challenge for the slug (the store is single-slot per
      // slug): both attestations answer it, each with its own credential.
      // Under the per-slug lock the loser re-reads enrolled>0 and is refused
      // as passkey_existing_required before its attestation is even verified.
      const { POST: optPOST } = await import("@/web/pages/api/giltza/guests/[slug]/webauthn/register-options");
      const optReq = new Request(`http://localhost/api/giltza/guests/${guest.slug}/webauthn/register-options`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const opts = await jsonOf(
        (await optPOST({ params: { slug: guest.slug }, request: optReq, clientAddress: freshIp() } as any)) as Response,
      );
      expect(opts.status).toBe(200);
      expect(typeof opts.body.challenge).toBe("string");

      const attA = await makeAttestation(opts.body.challenge, `pk-race-a-${guest.slug}`);
      const attB = await makeAttestation(opts.body.challenge, `pk-race-b-${guest.slug}`);

      const { POST: regPOST } = await import("@/web/pages/api/giltza/guests/[slug]/webauthn/register");
      const call = async (response: unknown, ip: string) => {
        const req = new Request(`http://localhost/api/giltza/guests/${guest.slug}/webauthn/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "bun-test" },
          body: JSON.stringify({ response }),
        });
        const res = await regPOST({ params: { slug: guest.slug }, request: req, clientAddress: ip } as any);
        return jsonOf(res as Response);
      };

      const [a, b] = await Promise.all([call(attA, freshIp()), call(attB, freshIp())]);
      const results = [a, b];
      const winner = results.find((r) => r.status === 201);
      const loser = results.find((r) => r.status === 403);
      expect(winner).toBeDefined();
      expect(loser).toBeDefined();
      expect(loser!.body.code).toBe("passkey_existing_required");
      expect(winner!.body.success).toBe(true);
      expect(typeof winner!.body.credentialId).toBe("string");
      expect(await db.countGuestCredentials(guest.slug)).toBe(1);
    } finally {
      await db.deleteGuest(guest.slug);
    }
  });
});
