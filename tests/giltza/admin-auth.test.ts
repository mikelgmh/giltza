import { describe, expect, test } from "bun:test";
import { isFromHa, isLoopbackPeer } from "@/shared/admin-auth";

function reqWithIngress(): Request {
  return new Request("http://localhost/api/giltza/status", {
    headers: { "X-Ingress-Path": "/api/hassio_ingress/abc" },
  });
}

describe("admin-auth", () => {
  test("sin cabecera de ingress nunca es admin", async () => {
    const plain = new Request("http://localhost/api/giltza/status");
    expect(await isFromHa(plain, "127.0.0.1")).toBe(false);
    expect(await isFromHa(plain, "192.168.1.50")).toBe(false);
    expect(await isFromHa(plain)).toBe(false);
  });

  test("isLoopbackPeer cubre 127.0.0.1, ::1 y mapeadas IPv6", () => {
    expect(isLoopbackPeer("127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("::1")).toBe(true);
    expect(isLoopbackPeer("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("192.168.1.50")).toBe(false);
    expect(isLoopbackPeer(undefined)).toBe(false);
  });

  test("modo no-addon: la cabecera sola no autentica", async () => {
    // En tests no hay SUPERVISOR_TOKEN → IS_ADDON es false.
    expect(await isFromHa(reqWithIngress(), "127.0.0.1")).toBe(false);
  });
});
