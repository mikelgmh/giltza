import { describe, expect, test } from "bun:test";
import { shouldServeConsole } from "@/web/lib/landing";

describe("landing gating", () => {
  test("add-on tras ingress sirve la consola", () => {
    expect(shouldServeConsole({ isAddon: true, ingressPath: "/api/hassio_ingress/abc" })).toBe(true);
  });

  test("add-on con acceso directo sirve el landing público", () => {
    expect(shouldServeConsole({ isAddon: true, ingressPath: "" })).toBe(false);
  });

  test("fuera del add-on siempre sirve la consola", () => {
    expect(shouldServeConsole({ isAddon: false, ingressPath: "" })).toBe(true);
    expect(shouldServeConsole({ isAddon: false, ingressPath: "/x" })).toBe(true);
  });
});
