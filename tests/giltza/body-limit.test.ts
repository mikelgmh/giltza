import { describe, it, expect, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";
// App modules are imported dynamically (below) so DATABASE_URL is set
// before `@/env` first evaluates — same pattern as the other suite files
// that drive route handlers. The oversize open request is rejected before
// any DB work, but ensureTrustedProxies runs first and needs a valid DB.

const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  try {
    unlinkSync(TEST_DB);
  } catch {}
}

afterAll(async () => {
  try {
    const { closeDb } = await import("@/db/connection");
    await closeDb();
  } catch {}
  for (const p of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
    try {
      if (existsSync(p)) unlinkSync(p);
    } catch {}
  }
});

describe("body size limit helpers (T6)", () => {
  it("caps /api/* bodies at 64 KiB", async () => {
    const { MAX_API_BODY_BYTES } = await import("@/shared/body-limit");
    expect(MAX_API_BODY_BYTES).toBe(64 * 1024);
  });

  it("isPayloadTooLarge reads Content-Length (the middleware gate)", async () => {
    const { isPayloadTooLarge, MAX_API_BODY_BYTES } = await import("@/shared/body-limit");
    const req = (cl?: string) =>
      new Request("http://localhost/api/giltza/open", {
        method: "POST",
        headers: cl === undefined ? {} : { "content-length": cl },
        body: "{}",
      });
    expect(isPayloadTooLarge(req(String(MAX_API_BODY_BYTES + 1)))).toBe(true);
    expect(isPayloadTooLarge(req(String(MAX_API_BODY_BYTES)))).toBe(false);
    expect(isPayloadTooLarge(req())).toBe(false);
    expect(isPayloadTooLarge(req("not-a-number"))).toBe(false);
  });

  it("readJsonBodyLimited parses a small body and honors an exact-limit body", async () => {
    const { readJsonBodyLimited } = await import("@/shared/body-limit");
    const small = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "a", deviceKey: "k", entity_id: "lock.x" }),
    });
    expect(await readJsonBodyLimited(small)).toMatchObject({ slug: "a" });

    // Exactly at a custom limit parses; one byte over does not.
    const payload = JSON.stringify({ a: "x".repeat(64) });
    const atLimit = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      body: payload,
    });
    expect(await readJsonBodyLimited(atLimit, payload.length)).toMatchObject({ a: expect.any(String) });
    const overLimit = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      body: payload,
    });
    await expect(readJsonBodyLimited(overLimit, payload.length - 1)).rejects.toThrow(
      "exceeds",
    );
  });

  it("rejects an oversize declared Content-Length before parsing", async () => {
    const { readJsonBodyLimited, PayloadTooLargeError } = await import("@/shared/body-limit");
    const req = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      headers: { "content-length": "70000" },
      body: JSON.stringify({ slug: "a" }),
    });
    await expect(readJsonBodyLimited(req)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it("rejects a chunked (no Content-Length) oversize stream while reading", async () => {
    const { readJsonBodyLimited, PayloadTooLargeError, MAX_API_BODY_BYTES } =
      await import("@/shared/body-limit");
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify({ a: "x".repeat(MAX_API_BODY_BYTES + 1) })),
        );
        controller.close();
      },
    });
    const req = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      body: stream,
    });
    expect(req.headers.get("content-length")).toBeNull();
    await expect(readJsonBodyLimited(req)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it("payloadTooLargeResponse is a 413 payload_too_large JSON", async () => {
    const { payloadTooLargeResponse } = await import("@/shared/body-limit");
    const res = payloadTooLargeResponse();
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toMatchObject({ code: "payload_too_large" });
  });
});

describe("validateOpenBody field maxima (T6)", () => {
  it("rejects over-long slug / entity_id / deviceKey, accepts the bounds", async () => {
    const {
      validateOpenBody,
      OPEN_SLUG_MAX_LENGTH,
      OPEN_ENTITY_ID_MAX_LENGTH,
      OPEN_DEVICE_KEY_MAX_LENGTH,
    } = await import("@/shared/giltza");
    const base = { slug: "ana", deviceKey: "k", entity_id: "lock.x" };
    expect(OPEN_DEVICE_KEY_MAX_LENGTH).toBe(512); // = devices endpoint bound
    expect(validateOpenBody({ ...base, slug: "s".repeat(OPEN_SLUG_MAX_LENGTH) }).ok).toBe(true);
    expect(validateOpenBody({ ...base, slug: "s".repeat(OPEN_SLUG_MAX_LENGTH + 1) })).toMatchObject({
      ok: false,
      error: "slug too long",
    });
    expect(
      validateOpenBody({ ...base, entity_id: "e".repeat(OPEN_ENTITY_ID_MAX_LENGTH) }).ok,
    ).toBe(true);
    expect(
      validateOpenBody({ ...base, entity_id: "e".repeat(OPEN_ENTITY_ID_MAX_LENGTH + 1) }),
    ).toMatchObject({ ok: false, error: "entity_id too long" });
    expect(
      validateOpenBody({ ...base, deviceKey: "d".repeat(OPEN_DEVICE_KEY_MAX_LENGTH) }).ok,
    ).toBe(true);
    expect(
      validateOpenBody({ ...base, deviceKey: "d".repeat(OPEN_DEVICE_KEY_MAX_LENGTH + 1) }),
    ).toMatchObject({ ok: false, error: "deviceKey too long" });
    // device_key snake_case alias is bounded too.
    expect(
      validateOpenBody({ slug: "a", device_key: "d".repeat(513), entity_id: "lock.x" }).ok,
    ).toBe(false);
  });
});

describe("POST /api/giltza/open oversize body (T6)", () => {
  it("returns 413 payload_too_large for a body over the cap", async () => {
    const { POST } = await import("@/web/pages/api/giltza/open");
    const { MAX_API_BODY_BYTES } = await import("@/shared/body-limit");
    const req = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "ana",
        deviceKey: "k",
        entity_id: "lock.x",
        padding: "x".repeat(MAX_API_BODY_BYTES),
      }),
    });
    const res = (await POST({ request: req, clientAddress: "203.0.113.201" } as any)) as Response;
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toMatchObject({ code: "payload_too_large" });
  });

  it("returns 400 for an over-long slug field (under the body cap)", async () => {
    const { POST } = await import("@/web/pages/api/giltza/open");
    const req = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "s".repeat(257),
        deviceKey: "some-device-key",
        entity_id: "lock.x",
      }),
    });
    const res = (await POST({ request: req, clientAddress: "203.0.113.202" } as any)) as Response;
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "invalid_body", error: "slug too long" });
  });
});
