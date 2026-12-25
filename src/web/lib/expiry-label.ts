/**
 * Localized expiry labels for guest passes.
 *
 * DECISION — hardcoded literals (not i18n JSON keys):
 * this module is pure TypeScript with zero Vue/Astro dependencies so it can
 * be unit-tested with bun and imported from both `.vue` components and any
 * future server code. Keeping the literals here avoids duplicating ~10 extra
 * keys across es.json/en.json for strings that are only ever rendered through
 * this single function. The `expires_label` column + `fallbackLabel` param
 * remain the safety net for legacy rows without a stored preset.
 */

export type ExpiryPresetInput = "24h" | "today22" | "7d" | "permanent" | "custom";
export type ExpiryLang = "es" | "en";

export interface ExpiryScheduleInput {
  mode?: string | null;
  startDate?: string | null;
  startTime?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  days?: number[] | null;
}

const MONTHS_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS_ES = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const DAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function parseDbDatetime(value: string | null | undefined): Date | null {
  if (!value || typeof value !== "string") return null;
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function hhmm(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  return `${pad(Number(m[1]))}:${m[2]}`;
}

/** "2026-12-24 18:30:00" → "24 dic, 18:30" (es) / "Dec 24, 18:30" (en). */
export function formatShortDateTime(value: string | null | undefined, lang: ExpiryLang): string | null {
  const d = parseDbDatetime(value);
  if (!d) return null;
  const months = lang === "es" ? MONTHS_ES : MONTHS_EN;
  const mon = months[d.getMonth()] ?? "";
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return lang === "es" ? `${d.getDate()} ${mon}, ${time}` : `${mon} ${d.getDate()}, ${time}`;
}

function normalizeSchedule(raw: ExpiryScheduleInput | string | null | undefined): ExpiryScheduleInput | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as ExpiryScheduleInput) : null;
    } catch {
      return null;
    }
  }
  return raw as ExpiryScheduleInput;
}

function timeRange(schedule: ExpiryScheduleInput): string | null {
  const from = hhmm(schedule.startTime);
  const until = hhmm(schedule.endTime);
  if (from && until) return `${from}–${until}`;
  return from ?? until;
}

function customScheduleLabel(schedule: ExpiryScheduleInput, lang: ExpiryLang): string | null {
  const range = timeRange(schedule);
  switch (schedule.mode) {
    case "once": {
      const endRaw =
        schedule.endDate && schedule.endTime
          ? `${schedule.endDate}T${schedule.endTime}`
          : schedule.endDate
            ? `${schedule.endDate}T23:59`
            : null;
      const shown = formatShortDateTime(endRaw, lang);
      if (!shown) return null;
      return lang === "es" ? `Hasta ${shown}` : `Until ${shown}`;
    }
    case "daily": {
      const base = lang === "es" ? "Todos los días" : "Every day";
      return range ? `${base} · ${range}` : base;
    }
    case "weekdays": {
      const base = lang === "es" ? "Entre semana" : "Weekdays";
      return range ? `${base} · ${range}` : base;
    }
    case "custom": {
      const names = lang === "es" ? DAYS_ES : DAYS_EN;
      const days = Array.isArray(schedule.days) ? schedule.days.filter((d) => d >= 0 && d <= 6) : [];
      const dayPart = days.length ? days.map((d) => names[d]).join(", ") : null;
      if (dayPart && range) return `${dayPart} · ${range}`;
      if (dayPart) return dayPart;
      return range ?? null;
    }
    default:
      return null;
  }
}

/**
 * Localized expiry label.
 * - Known presets render in `lang` from `expiresAt`/`schedule` (never from the
 *   stored Spanish `expires_label`).
 * - Unknown/missing preset → `fallbackLabel` verbatim (legacy rows), or "".
 */
function dayDiff(from: Date, to: Date): number {
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const b = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime();
  return Math.round((b - a) / 86_400_000);
}

export function formatExpiryLabel(
  preset: ExpiryPresetInput | string | null | undefined,
  expiresAt: string | null | undefined,
  schedule: ExpiryScheduleInput | string | null | undefined,
  lang: ExpiryLang,
  fallbackLabel = "",
  now: Date = new Date(),
): string {
  switch (preset) {
    case "24h":
      return lang === "es" ? "En 24 horas" : "In 24 hours";
    case "today22": {
      const d = parseDbDatetime(expiresAt);
      if (!d) return lang === "es" ? "Hoy, 22:00" : "Today, 22:00";
      const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const diff = dayDiff(now, d);
      if (diff === 0) return lang === "es" ? `Hoy, ${time}` : `Today, ${time}`;
      const shown = formatShortDateTime(expiresAt, lang) ?? time;
      // Created after 22:00, the preset rolls the expiry to tomorrow: say
      // tomorrow (with its date), never "today".
      if (diff === 1) return lang === "es" ? `Mañana, ${shown}` : `Tomorrow, ${shown}`;
      return lang === "es" ? `Hasta ${shown}` : `Until ${shown}`;
    }
    case "7d":
      return lang === "es" ? "En 7 días" : "In 7 days";
    case "permanent":
      return lang === "es" ? "Permanente" : "Permanent";
    case "custom": {
      const label = customScheduleLabel(normalizeSchedule(schedule) ?? {}, lang);
      if (label) return label;
      const shown = formatShortDateTime(expiresAt, lang);
      if (shown) return lang === "es" ? `Hasta ${shown}` : `Until ${shown}`;
      return fallbackLabel;
    }
    default:
      return fallbackLabel;
  }
}
