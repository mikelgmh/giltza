import { describe, it, expect } from "bun:test";
import {
  ACCESS_STATUS_META,
  isAccessTerminal,
  matchesAccessFilter,
  resolveAccessStatus,
} from "@/web/lib/access-status";

// A06 client layer: server accessStatus codes are never painted raw;
// missing/unknown falls back to the previous active&&valid derivation;
// filter mapping keeps programado out of Revocados.

describe("resolveAccessStatus (A06)", () => {
  it("known server codes win over active/valid", () => {
    expect(resolveAccessStatus({ accessStatus: "programado", active: 1, valid: false })).toBe("programado");
    expect(resolveAccessStatus({ accessStatus: "caducado", active: 0, valid: false })).toBe("caducado");
    expect(resolveAccessStatus({ accessStatus: "fuera_de_horario", active: 1, valid: false })).toBe(
      "fuera_de_horario",
    );
    expect(resolveAccessStatus({ accessStatus: "vigente", active: 1, valid: true })).toBe("vigente");
    expect(resolveAccessStatus({ accessStatus: "revocado", active: 0, valid: false })).toBe("revocado");
  });

  it("missing field falls back to previous behavior (old payloads unchanged)", () => {
    expect(resolveAccessStatus({ active: 1, valid: true })).toBe("vigente");
    expect(resolveAccessStatus({ active: true, valid: true })).toBe("vigente");
    expect(resolveAccessStatus({ active: 1, valid: false })).toBe("revocado");
    expect(resolveAccessStatus({ active: 0, valid: false })).toBe("revocado");
    expect(resolveAccessStatus({})).toBe("revocado");
  });

  it("unknown future codes are never passed through (never painted raw)", () => {
    expect(resolveAccessStatus({ accessStatus: "pausado", active: 1, valid: true })).toBe("vigente");
    expect(resolveAccessStatus({ accessStatus: "pausado", active: 0, valid: false })).toBe("revocado");
  });

  it("meta maps every status to a localized label key + existing pill class", () => {
    expect(ACCESS_STATUS_META.vigente).toEqual({ labelKey: "c.status.vigente", pillClass: "status-pill" });
    expect(ACCESS_STATUS_META.revocado.pillClass).toBe("status-pill revoked");
    expect(ACCESS_STATUS_META.programado.pillClass).toBe("status-pill pending");
    expect(ACCESS_STATUS_META.caducado.pillClass).toBe("status-pill pending");
    expect(ACCESS_STATUS_META.fuera_de_horario.pillClass).toBe("status-pill pending");
    for (const meta of Object.values(ACCESS_STATUS_META)) {
      // Label keys are i18n keys, never the raw server code itself.
      expect(meta.labelKey.startsWith("c.status.")).toBe(true);
    }
  });
});

describe("matchesAccessFilter (Todos/Activos/Revocados)", () => {
  it("Activos = only vigente; Revocados = revocado + caducado", () => {
    expect(matchesAccessFilter("vigente", "active")).toBe(true);
    expect(matchesAccessFilter("programado", "active")).toBe(false);
    expect(matchesAccessFilter("revocado", "revoked")).toBe(true);
    expect(matchesAccessFilter("caducado", "revoked")).toBe(true);
    expect(matchesAccessFilter("caducado", "active")).toBe(false);
  });

  it("programado and fuera_de_horario never fall into Revocados", () => {
    expect(matchesAccessFilter("programado", "revoked")).toBe(false);
    expect(matchesAccessFilter("fuera_de_horario", "revoked")).toBe(false);
    expect(matchesAccessFilter("programado", "all")).toBe(true);
    expect(matchesAccessFilter("fuera_de_horario", "all")).toBe(true);
  });

  it("terminal dimming only for revocado/caducado", () => {
    expect(isAccessTerminal("revocado")).toBe(true);
    expect(isAccessTerminal("caducado")).toBe(true);
    expect(isAccessTerminal("programado")).toBe(false);
    expect(isAccessTerminal("fuera_de_horario")).toBe(false);
    expect(isAccessTerminal("vigente")).toBe(false);
  });
});
