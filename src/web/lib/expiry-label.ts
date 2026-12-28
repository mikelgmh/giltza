/**
 * Localized expiry labels for guest passes.
 *
 * DECISION — hardcoded literals (not i18n JSON keys):
 * this module is pure TypeScript with zero Vue/Astro dependencies so it can
 * be unit-tested with bun and imported from both `.vue` components and any
 * future server code. Keeping the literals here avoids duplicating ~10 extra
 * keys across every i18n JSON for strings that are only ever rendered through
 * this single function. The `expires_label` column + `fallbackLabel` param
 * remain the safety net for legacy rows without a stored preset.
 * The es/en strings are byte-identical to the originals (unit-tested).
 */

export type ExpiryPresetInput = "24h" | "today22" | "7d" | "permanent" | "custom";
export type ExpiryLang = "es" | "en" | "pt" | "it" | "fr" | "de" | "eu" | "zh" | "ja";

export interface ExpiryScheduleInput {
  mode?: string | null;
  startDate?: string | null;
  startTime?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  days?: number[] | null;
}

interface ExpiryStrings {
  months: string[];
  days: string[];
  /** Short date-time pattern: {d} day, {mon} month abbrev, {time} HH:MM. */
  datePattern: string;
  in24h: string;
  /** Fallback when today22 has no parseable expiry: "{time}" is 22:00. */
  todayAt: string;
  today: string;
  tomorrow: string;
  until: string;
  in7d: string;
  permanent: string;
  everyDay: string;
  weekdays: string;
}

const STRINGS: Record<ExpiryLang, ExpiryStrings> = {
  es: {
    months: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
    days: ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"],
    datePattern: "{d} {mon}, {time}",
    in24h: "En 24 horas",
    todayAt: "Hoy, 22:00",
    today: "Hoy",
    tomorrow: "Mañana",
    until: "Hasta",
    in7d: "En 7 días",
    permanent: "Permanente",
    everyDay: "Todos los días",
    weekdays: "Entre semana",
  },
  en: {
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    datePattern: "{mon} {d}, {time}",
    in24h: "In 24 hours",
    todayAt: "Today, 22:00",
    today: "Today",
    tomorrow: "Tomorrow",
    until: "Until",
    in7d: "In 7 days",
    permanent: "Permanent",
    everyDay: "Every day",
    weekdays: "Weekdays",
  },
  pt: {
    months: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"],
    days: ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"],
    datePattern: "{d} {mon}, {time}",
    in24h: "Em 24 horas",
    todayAt: "Hoje, 22:00",
    today: "Hoje",
    tomorrow: "Amanhã",
    until: "Até",
    in7d: "Em 7 dias",
    permanent: "Permanente",
    everyDay: "Todos os dias",
    weekdays: "Dias úteis",
  },
  it: {
    months: ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"],
    days: ["lun", "mar", "mer", "gio", "ven", "sab", "dom"],
    datePattern: "{d} {mon}, {time}",
    in24h: "Tra 24 ore",
    todayAt: "Oggi, 22:00",
    today: "Oggi",
    tomorrow: "Domani",
    until: "Fino al",
    in7d: "Tra 7 giorni",
    permanent: "Permanente",
    everyDay: "Ogni giorno",
    weekdays: "Giorni feriali",
  },
  fr: {
    months: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."],
    days: ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."],
    datePattern: "{d} {mon}, {time}",
    in24h: "Dans 24 heures",
    todayAt: "Aujourd'hui, 22:00",
    today: "Aujourd'hui",
    tomorrow: "Demain",
    until: "Jusqu'au",
    in7d: "Dans 7 jours",
    permanent: "Permanent",
    everyDay: "Tous les jours",
    weekdays: "En semaine",
  },
  de: {
    months: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
    days: ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
    datePattern: "{d}. {mon}, {time}",
    in24h: "In 24 Stunden",
    todayAt: "Heute, 22:00",
    today: "Heute",
    tomorrow: "Morgen",
    until: "Bis",
    in7d: "In 7 Tagen",
    permanent: "Dauerhaft",
    everyDay: "Jeden Tag",
    weekdays: "Wochentags",
  },
  eu: {
    months: ["urt", "ots", "mar", "api", "mai", "eka", "uzt", "abu", "ira", "urr", "aza", "abe"],
    days: ["al.", "ar.", "az.", "og.", "or.", "lr.", "ig."],
    datePattern: "{mon} {d}., {time}",
    in24h: "24 ordu barru",
    todayAt: "Gaur, 22:00",
    today: "Gaur",
    tomorrow: "Bihar",
    until: "Falta",
    in7d: "7 egun barru",
    permanent: "Betiko",
    everyDay: "Egunero",
    weekdays: "Astelehenetik ostiralera",
  },
  zh: {
    months: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
    days: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
    datePattern: "{mon}{d}日 {time}",
    in24h: "24小时内",
    todayAt: "今天 22:00",
    today: "今天",
    tomorrow: "明天",
    until: "有效期至",
    in7d: "7天内",
    permanent: "永久",
    everyDay: "每天",
    weekdays: "工作日",
  },
  ja: {
    months: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
    days: ["月", "火", "水", "木", "金", "土", "日"],
    datePattern: "{mon}{d}日 {time}",
    in24h: "24時間以内",
    todayAt: "今日 22:00",
    today: "今日",
    tomorrow: "明日",
    until: "まで",
    in7d: "7日以内",
    permanent: "無期限",
    everyDay: "毎日",
    weekdays: "平日",
  },
};

function stringsFor(lang: ExpiryLang): ExpiryStrings {
  return STRINGS[lang] ?? STRINGS.en;
}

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
  const s = stringsFor(lang);
  const mon = s.months[d.getMonth()] ?? "";
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return s.datePattern.replace("{d}", String(d.getDate())).replace("{mon}", mon).replace("{time}", time);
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
  const s = stringsFor(lang);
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
      return `${s.until} ${shown}`;
    }
    case "daily": {
      return range ? `${s.everyDay} · ${range}` : s.everyDay;
    }
    case "weekdays": {
      return range ? `${s.weekdays} · ${range}` : s.weekdays;
    }
    case "custom": {
      const days = Array.isArray(schedule.days) ? schedule.days.filter((d) => d >= 0 && d <= 6) : [];
      const dayPart = days.length ? days.map((d) => s.days[d]).join(", ") : null;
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
  const s = stringsFor(lang);
  switch (preset) {
    case "24h":
      return s.in24h;
    case "today22": {
      const d = parseDbDatetime(expiresAt);
      if (!d) return s.todayAt;
      const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const diff = dayDiff(now, d);
      if (diff === 0) return `${s.today}, ${time}`;
      const shown = formatShortDateTime(expiresAt, lang) ?? time;
      // Created after 22:00, the preset rolls the expiry to tomorrow: say
      // tomorrow (with its date), never "today".
      if (diff === 1) return `${s.tomorrow}, ${shown}`;
      return `${s.until} ${shown}`;
    }
    case "7d":
      return s.in7d;
    case "permanent":
      return s.permanent;
    case "custom": {
      const label = customScheduleLabel(normalizeSchedule(schedule) ?? {}, lang);
      if (label) return label;
      const shown = formatShortDateTime(expiresAt, lang);
      if (shown) return `${s.until} ${shown}`;
      return fallbackLabel;
    }
    default:
      return fallbackLabel;
  }
}
