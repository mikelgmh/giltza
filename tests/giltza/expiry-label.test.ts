import { describe, it, expect } from "bun:test";
import { formatExpiryLabel } from "@/web/lib/expiry-label";

describe("formatExpiryLabel", () => {
  it("24h in es and en", () => {
    expect(formatExpiryLabel("24h", "2026-06-16 12:00:00", null, "es")).toBe("En 24 horas");
    expect(formatExpiryLabel("24h", "2026-06-16 12:00:00", null, "en")).toBe("In 24 hours");
  });

  it("today22 extracts HH:MM from expires_at", () => {
    const now = new Date(2026, 5, 15, 10, 0, 0);
    expect(formatExpiryLabel("today22", "2026-06-15 22:00:00", null, "es", "", now)).toBe("Hoy, 22:00");
    expect(formatExpiryLabel("today22", "2026-06-15 22:00:00", null, "en", "", now)).toBe("Today, 22:00");
  });

  it("today22 falls back to 22:00 without expires_at", () => {
    expect(formatExpiryLabel("today22", null, null, "es")).toBe("Hoy, 22:00");
    expect(formatExpiryLabel("today22", null, null, "en")).toBe("Today, 22:00");
  });

  it("today22 rolled over to tomorrow says tomorrow with its date", () => {
    const now = new Date(2026, 5, 15, 23, 0, 0);
    expect(formatExpiryLabel("today22", "2026-06-16 22:00:00", null, "es", "", now)).toBe("Mañana, 16 jun, 22:00");
    expect(formatExpiryLabel("today22", "2026-06-16 22:00:00", null, "en", "", now)).toBe("Tomorrow, Jun 16, 22:00");
  });

  it("7d in es and en", () => {
    expect(formatExpiryLabel("7d", "2026-06-22 12:00:00", null, "es")).toBe("En 7 días");
    expect(formatExpiryLabel("7d", "2026-06-22 12:00:00", null, "en")).toBe("In 7 days");
  });

  it("permanent in es and en", () => {
    expect(formatExpiryLabel("permanent", null, null, "es")).toBe("Permanente");
    expect(formatExpiryLabel("permanent", null, null, "en")).toBe("Permanent");
  });

  it("custom once renders the end datetime", () => {
    const schedule = { mode: "once", endDate: "2026-12-24", endTime: "18:30" };
    expect(formatExpiryLabel("custom", "2026-12-24 18:30:00", schedule, "es")).toBe("Hasta 24 dic, 18:30");
    expect(formatExpiryLabel("custom", "2026-12-24 18:30:00", schedule, "en")).toBe("Until Dec 24, 18:30");
  });

  it("custom daily renders the time window", () => {
    const schedule = { mode: "daily", startTime: "09:00", endTime: "18:00" };
    expect(formatExpiryLabel("custom", null, schedule, "es")).toBe("Todos los días · 09:00–18:00");
    expect(formatExpiryLabel("custom", null, schedule, "en")).toBe("Every day · 09:00–18:00");
  });

  it("custom weekdays renders the time window", () => {
    const schedule = { mode: "weekdays", startTime: "09:00", endTime: "18:00" };
    expect(formatExpiryLabel("custom", null, schedule, "es")).toBe("Entre semana · 09:00–18:00");
    expect(formatExpiryLabel("custom", null, schedule, "en")).toBe("Weekdays · 09:00–18:00");
  });

  it("custom day list renders localized day names", () => {
    const schedule = { mode: "custom", days: [0, 2], startTime: "09:00", endTime: "18:00" };
    expect(formatExpiryLabel("custom", null, schedule, "es")).toBe("lun, mié · 09:00–18:00");
    expect(formatExpiryLabel("custom", null, schedule, "en")).toBe("Mon, Wed · 09:00–18:00");
  });

  it("custom without schedule falls back to expires_at", () => {
    expect(formatExpiryLabel("custom", "2026-12-24 18:30:00", null, "es")).toBe("Hasta 24 dic, 18:30");
    expect(formatExpiryLabel("custom", "2026-12-24 18:30:00", null, "en")).toBe("Until Dec 24, 18:30");
  });

  it("missing preset returns the stored label verbatim (legacy rows)", () => {
    expect(formatExpiryLabel(null, "2026-06-16 12:00:00", null, "es", "En 24 horas")).toBe("En 24 horas");
    expect(formatExpiryLabel(undefined, "2026-06-16 12:00:00", null, "en", "En 24 horas")).toBe("En 24 horas");
    expect(formatExpiryLabel("unknown-preset", null, null, "en", "Personalizado")).toBe("Personalizado");
  });

  it("missing preset without fallback returns empty string", () => {
    expect(formatExpiryLabel(null, null, null, "es")).toBe("");
    expect(formatExpiryLabel(null, null, null, "en")).toBe("");
  });
});
