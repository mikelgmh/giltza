import { describe, it, expect } from "bun:test";
import {
  PAYLOAD_MAX_BYTES,
  prettyDevicePayload,
  validateDevicePayloadText,
} from "@/web/lib/device-payload";

// B10 client mirror of Backend validateEntityPayload (c1a70ee):
// JSON object (text or direct) with normalized serialization <= 2048 bytes;
// empty/null clears; anything else rejected at save without persisting.

describe("validateDevicePayloadText (B10 mirror)", () => {
  it("empty/whitespace clears the payload (null)", () => {
    expect(validateDevicePayloadText("")).toEqual({ ok: true, value: null });
    expect(validateDevicePayloadText("   ")).toEqual({ ok: true, value: null });
  });

  it("valid object normalizes to its serialization", () => {
    expect(validateDevicePayloadText('{ "brightness": 80 }')).toEqual({
      ok: true,
      value: '{"brightness":80}',
    });
    expect(validateDevicePayloadText("{}")).toEqual({ ok: true, value: "{}" });
  });

  it("invalid JSON is not_json; arrays/primitives are not_object", () => {
    expect(validateDevicePayloadText("{nope")).toEqual({ ok: false, reason: "not_json" });
    expect(validateDevicePayloadText("[1,2]")).toEqual({ ok: false, reason: "not_object" });
    expect(validateDevicePayloadText("42")).toEqual({ ok: false, reason: "not_object" });
    expect(validateDevicePayloadText('"text"')).toEqual({ ok: false, reason: "not_object" });
    expect(validateDevicePayloadText("null")).toEqual({ ok: false, reason: "not_object" });
  });

  it("oversized serialization is too_large, counting UTF-8 bytes", () => {
    const big = JSON.stringify({ data: "x".repeat(PAYLOAD_MAX_BYTES) });
    expect(validateDevicePayloadText(big)).toEqual({ ok: false, reason: "too_large" });
    // 1100 two-byte chars: <2048 chars but >2048 UTF-8 bytes after framing.
    const multi = JSON.stringify({ data: "é".repeat(1100) });
    expect(multi.length).toBeLessThan(PAYLOAD_MAX_BYTES);
    expect(validateDevicePayloadText(multi)).toEqual({ ok: false, reason: "too_large" });
  });

  it("prettyDevicePayload renders stored JSON readably and passes garbage through", () => {
    expect(prettyDevicePayload('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyDevicePayload(null)).toBe("");
    expect(prettyDevicePayload(undefined)).toBe("");
    expect(prettyDevicePayload("{broken")).toBe("{broken");
  });
});
