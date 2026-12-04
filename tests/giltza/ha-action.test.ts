import { describe, expect, test } from "bun:test";
import { haActionCode } from "@/shared/giltza";

describe("haActionCode", () => {
  test("ok", () => {
    expect(haActionCode({ success: true })).toBe("ok");
  });
  test("timeout explícito o en el mensaje", () => {
    expect(haActionCode({ success: false, error: "Fetch error: boom", timedOut: true })).toBe("ha_timeout");
    expect(haActionCode({ success: false, error: "Fetch error: The operation timed out." })).toBe("ha_timeout");
  });
  test("fallo de red genérico", () => {
    expect(haActionCode({ success: false, error: "Fetch error: connect ENOTFOUND x" })).toBe("ha_unreachable");
    expect(haActionCode({ success: false, error: "HA_URL is not set" })).toBe("ha_unreachable");
  });
  test("error HTTP de HA", () => {
    expect(haActionCode({ success: false, error: "HTTP 400: bad" })).toBe("ha_error");
  });
});
