import { describe, expect, test, afterAll } from "bun:test";
import {
  createGuest,
  deleteGuest,
  deriveGuestAccessStatus,
  isGuestAccessValid,
  type GuestSchedule,
} from "@/db";

// A06: derived accessStatus (stable codes) mirroring existing validity
// rules. Precedence declared in deriveGuestAccessStatus:
//   caducado > revocado > programado > fuera_de_horario > vigente
// Key guarantee: something that merely EXPIRED (even if the cron already
// set active=0) reads "caducado", never "revocado". Derivation mutates
// nothing. Invariant: accessStatus === "vigente" <=> isGuestAccessValid.

const NOW = new Date(2026, 5, 15, 12, 0, 0); // local noon, fixed
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
const day = (offsetDays: number) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + offsetDays);
  return d;
};
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function guest(patch: Record<string, unknown> = {}) {
  return { active: 1, expiresAt: null, schedule: null, ...patch } as any;
}

describe("deriveGuestAccessStatus (A06)", () => {
  test("vigente: permanent active guest", () => {
    expect(deriveGuestAccessStatus(guest(), NOW)).toBe("vigente");
  });

  test("caducado: expires_at in the past (active or not)", () => {
    expect(deriveGuestAccessStatus(guest({ expiresAt: iso(day(-1)) }), NOW)).toBe("caducado");
    expect(deriveGuestAccessStatus(guest({ active: 0, expiresAt: iso(day(-1)) }), NOW)).toBe("caducado");
  });

  test("precedence: caducado wins over revocado (cron-deactivated expiry is not 'revoked')", () => {
    const g = guest({ active: 0, expiresAt: iso(day(-2)) });
    expect(deriveGuestAccessStatus(g, NOW)).toBe("caducado");
  });

  test("revocado: inactive and not expired", () => {
    expect(deriveGuestAccessStatus(guest({ active: 0 }), NOW)).toBe("revocado");
    expect(deriveGuestAccessStatus(guest({ active: 0, expiresAt: iso(day(30)) }), NOW)).toBe("revocado");
  });

  test("precedence: caducado wins over programado", () => {
    const schedule: GuestSchedule = { mode: "once", startDate: ymd(day(5)), startTime: "09:00", endDate: ymd(day(5)), endTime: "18:00" };
    expect(deriveGuestAccessStatus(guest({ expiresAt: iso(day(-1)), schedule }), NOW)).toBe("caducado");
  });

  test("programado: once-mode window starts in the future", () => {
    const schedule: GuestSchedule = { mode: "once", startDate: ymd(day(3)), startTime: "09:00", endDate: ymd(day(3)), endTime: "18:00" };
    expect(deriveGuestAccessStatus(guest({ schedule }), NOW)).toBe("programado");
  });

  test("fuera_de_horario: daily window missed today", () => {
    const schedule: GuestSchedule = { mode: "daily", startTime: "09:00", endTime: "10:00" };
    expect(deriveGuestAccessStatus(guest({ schedule }), NOW)).toBe("fuera_de_horario"); // NOW is noon
    const inside: GuestSchedule = { mode: "daily", startTime: "09:00", endTime: "18:00" };
    expect(deriveGuestAccessStatus(guest({ schedule: inside }), NOW)).toBe("vigente");
  });

  test("fuera_de_horario: once window already ended", () => {
    const schedule: GuestSchedule = { mode: "once", startDate: ymd(day(-3)), startTime: "09:00", endDate: ymd(day(-2)), endTime: "18:00" };
    expect(deriveGuestAccessStatus(guest({ schedule }), NOW)).toBe("fuera_de_horario");
  });

  test("fuera_de_horario: weekdays on a weekend day; custom on a non-listed day", () => {
    const saturday = new Date(2026, 5, 20, 12, 0, 0); // 2026-06-20 is a Saturday
    expect(saturday.getDay()).toBe(6);
    expect(deriveGuestAccessStatus(guest({ schedule: { mode: "weekdays", startTime: "00:00", endTime: "23:59" } }), saturday)).toBe(
      "fuera_de_horario",
    );
    const mondayBased = (NOW.getDay() + 6) % 7;
    const otherDay = (mondayBased + 1) % 7;
    const schedule: GuestSchedule = { mode: "custom", days: [otherDay], startTime: "00:00", endTime: "23:59" };
    expect(deriveGuestAccessStatus(guest({ schedule }), NOW)).toBe("fuera_de_horario");
  });

  test("fuera_de_horario (never vigente): invalid stored schedules fail closed (T10)", () => {
    const bad = [
      guest({ schedule: { mode: "sometimes", startTime: "00:00", endTime: "23:59" } }),
      guest({ schedule: { mode: "daily", startTime: "25:00", endTime: "18:00" } }),
      guest({ schedule: { mode: "daily", startTime: "09:00" } }),
      guest({ schedule: { mode: "once", startDate: "not-a-date", endTime: "18:00" } }),
      guest({ schedule: "{corrupt" }),
    ];
    for (const g of bad) {
      expect(deriveGuestAccessStatus(g, NOW)).toBe("fuera_de_horario");
      expect(isGuestAccessValid(g, NOW)).toBe(false);
    }
  });

  test("invariant: vigente <=> isGuestAccessValid across the matrix", () => {
    const cases = [
      guest(),
      guest({ active: 0 }),
      guest({ expiresAt: iso(day(-1)) }),
      guest({ expiresAt: iso(day(10)) }),
      guest({ schedule: { mode: "daily", startTime: "09:00", endTime: "18:00" } }),
      guest({ schedule: { mode: "daily", startTime: "13:00", endTime: "18:00" } }),
      guest({ schedule: { mode: "once", startDate: ymd(day(2)), startTime: "09:00", endDate: ymd(day(2)), endTime: "18:00" } }),
      guest({ schedule: { mode: "once", startDate: ymd(day(-2)), startTime: "09:00", endDate: ymd(day(2)), endTime: "18:00" } }),
      guest({ schedule: { mode: "once", startDate: ymd(day(-5)), startTime: "09:00", endDate: ymd(day(-4)), endTime: "18:00" } }),
      guest({ schedule: { mode: "sometimes", startTime: "00:00", endTime: "23:59" } }),
      guest({ schedule: { mode: "daily", startTime: "22:00", endTime: "06:00" } }),
      guest({ schedule: { mode: "custom", days: [7], startTime: "09:00", endTime: "18:00" } }),
    ];
    for (const g of cases) {
      expect(deriveGuestAccessStatus(g, NOW) === "vigente").toBe(isGuestAccessValid(g, NOW));
    }
  });
});

describe("accessStatus exposed on public + admin surfaces (A06)", () => {
  const created: string[] = [];
  afterAll(async () => {
    for (const slug of created) {
      try {
        await deleteGuest(slug);
      } catch {}
    }
  });

  test("public access response carries accessStatus=caducado for an expired link (valid stays false)", async () => {
    const past = new Date(Date.now() - 3600_000);
    const g = await createGuest({
      name: "A06 expired",
      relation: "Visita",
      expiryPreset: "custom",
      expiresAt: iso(past),
      expiresLabel: "Custom",
      schedule: null,
      active: 1,
    });
    created.push(g.slug);
    const { GET } = await import("@/web/pages/api/giltza/guests/[slug]/access");
    const req = new Request(`http://localhost/api/giltza/guests/${g.slug}/access`);
    const res = (await GET({ params: { slug: g.slug }, request: req, clientAddress: "127.0.0.1" } as any)) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.valid).toBe(false);
    expect(body.accessStatus).toBe("caducado");
  });

  test("admin guest list carries accessStatus per guest", async () => {
    const future = new Date(Date.now() + 2 * 86400_000);
    const sched: GuestSchedule = {
      mode: "once",
      startDate: ymd(future),
      startTime: "09:00",
      endDate: ymd(future),
      endTime: "18:00",
    };
    const g = await createGuest({
      name: "A06 scheduled",
      relation: "Visita",
      expiryPreset: "permanent",
      expiresAt: null,
      expiresLabel: "Permanente",
      schedule: sched,
      active: 1,
    });
    created.push(g.slug);
    const { createAdminSession } = await import("@/shared/auth");
    const token = await createAdminSession();
    const { GET } = await import("@/web/pages/api/giltza/guests");
    const res = (await GET({
      request: new Request("http://localhost/api/giltza/guests"),
      cookies: { get: (n: string) => (n === "session" ? { value: token } : undefined) },
      clientAddress: "127.0.0.1",
    } as any)) as Response;
    expect(res.status).toBe(200);
    const list = (await res.json()) as any[];
    const row = list.find((x) => x.slug === g.slug);
    expect(row).toBeDefined();
    expect(row.accessStatus).toBe("programado");
    expect(row.valid).toBe(false);
  });
});
