import { describe, expect, test } from "bun:test";
import { haActionCode } from "@/shared/giltza";

describe("haActionCode (B06 fine codes)", () => {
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
  test("HTTP finos distinguibles (token / entidad / servicio)", () => {
    expect(haActionCode({ success: false, error: "HTTP 401: Unauthorized" })).toBe("ha_unauthorized");
    expect(haActionCode({ success: false, error: "HTTP 403: Forbidden" })).toBe("ha_forbidden");
    expect(haActionCode({ success: false, error: "HTTP 404: not found" })).toBe("ha_not_found");
    expect(haActionCode({ success: false, error: "HTTP 400: bad request" })).toBe("ha_bad_request");
  });
  test("otros HTTP quedan ha_error", () => {
    expect(haActionCode({ success: false, error: "HTTP 500: boom" })).toBe("ha_error");
    expect(haActionCode({ success: false, error: "HTTP 503: down" })).toBe("ha_error");
  });
});
