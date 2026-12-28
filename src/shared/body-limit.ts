// T6: cap on request-body size for /api/* JSON endpoints.
//
// 64 KiB is deliberately the generous end of the reviewed 16-64 KiB range:
// this app has no upload/multipart endpoints, its largest legitimate JSON
// bodies are WebAuthn assertions (a few KiB) and admin payloads already
// bounded field-by-field elsewhere (e.g. entity payloads <= 2048 bytes),
// so 64 KiB leaves ample headroom over every real client while keeping
// per-request parse memory trivially bounded (previously: unbounded).

export const MAX_API_BODY_BYTES = 64 * 1024;

export class PayloadTooLargeError extends Error {
  constructor(message = `Request body exceeds the ${MAX_API_BODY_BYTES}-byte limit`) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

/** True when the declared Content-Length alone exceeds the cap. */
export function isPayloadTooLarge(
  request: Pick<Request, "headers">,
  limit: number = MAX_API_BODY_BYTES,
): boolean {
  const raw = request.headers?.get?.("content-length");
  if (raw == null || raw.trim() === "") return false;
  const declared = Number(raw);
  return Number.isFinite(declared) && declared > limit;
}

export function payloadTooLargeResponse(): Response {
  return new Response(
    JSON.stringify({ error: "Payload too large", code: "payload_too_large" }),
    { status: 413, headers: { "Content-Type": "application/json" } },
  );
}

/**
 * Read and JSON-parse a request body, rejecting as soon as the received
 * bytes exceed the cap. Unlike a Content-Length check alone this also
 * bounds chunked bodies (no declared length) before they are fully
 * buffered/parsed. Throws PayloadTooLargeError over the cap; invalid JSON
 * surfaces as the usual SyntaxError from JSON.parse.
 */
export async function readJsonBodyLimited(
  request: Request,
  limit: number = MAX_API_BODY_BYTES,
): Promise<unknown> {
  if (isPayloadTooLarge(request, limit)) throw new PayloadTooLargeError();

  const body = (request as Request).body as ReadableStream<Uint8Array> | null;
  if (!body || typeof body.getReader !== "function") {
    if (typeof request.text === "function") {
      const text = await request.text();
      if (new TextEncoder().encode(text).length > limit) throw new PayloadTooLargeError();
      return JSON.parse(text);
    }
    // Last resort for minimal request doubles without a readable body.
    const value = await (request as Request).json();
    if (new TextEncoder().encode(JSON.stringify(value) ?? "").length > limit) {
      throw new PayloadTooLargeError();
    }
    return value;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError();
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* lock already released by cancel/completion */
    }
  }
  return JSON.parse(text);
}
