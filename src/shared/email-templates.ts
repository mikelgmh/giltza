import type { EmailPalette } from "./email-theme";
import type { GuestSchedule } from "@/db/guests";
import {
  fillEmailTemplate,
  getEmailStrings,
  resolveEmailLocale,
  type EmailLocale,
} from "./email-i18n";

/**
 * Automatic access emails (create = invitation, edit = edited invitation).
 *
 * Ported into the repo from the owner-provided HTML previews
 * (giltza-invitation-preview.html / giltza-edited-invitation.html) so the
 * runtime never depends on ~/Downloads. The templates' original hardcoded
 * Material purple is GONE: every colour comes from the admin-selected
 * console theme via `getEmailPalette` (see email-theme.ts) and is baked in
 * as email-client-safe hex in the ported <style> block. The brand mark is
 * the project's own logo delivered as a CID inline attachment
 * (`cid:giltza-logo`, see email.ts) instead of the templates' ⌑ glyph.
 * The footer year is dynamic and the footer link is the very same
 * `accessUrl` as the CTA button.
 *
 * Localization: every user-visible string comes from the typed
 * per-locale table in email-i18n.ts (9 locales, Spanish fallback),
 * selected by `data.locale` — the sender's active UI locale — and
 * month/weekday names come from `Intl.DateTimeFormat`. Raw user data
 * (recipient/device names) is escaped and never translated.
 */

export interface EmailDeviceInfo {
  name: string;
  maxUses: number | null;
  resetPolicy?: "daily" | "weekly" | null;
}

export interface AccessEmailData {
  /** Recipient display name (the guest/access name). */
  recipientName: string;
  devices: EmailDeviceInfo[];
  expiresAt: string | null;
  expiresLabel: string;
  schedule: GuestSchedule | null;
  requireApproval: boolean;
  accessUrl: string;
  /** CID for the inline logo attachment, or null when the logo is unavailable. */
  logoCid: string | null;
  palette: EmailPalette;
  /** Current year at send time (footer). */
  year: number;
  /**
   * Locale of whoever sends this email now (the creator/editor's active
   * UI locale, threaded in as `emailLocale`). Absent/unsupported -> Spanish.
   */
  locale?: string | null;
}

export interface AccessEmailChange {
  mark: string;
  title: string;
  detail: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function monthName(locale: EmailLocale, year: number, month: number, day: number): string {
  return new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

/** Weekday name for schedule day index 0 = Monday … 6 = Sunday (Intl, locale-aware). */
function weekdayName(locale: EmailLocale, dayIndex: number): string {
  // 2024-01-01 was a Monday; adding the index lands on the wanted weekday.
  return new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 1 + dayIndex)),
  );
}

/** `YYYY-MM-DD` as a localized date; Spanish keeps the historical "15 de enero de 2027" shape. */
function formatEmailDateOnly(y: string, mo: string, d: string, locale: EmailLocale): string {
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (locale === "es") return `${Number(d)} de ${monthName(locale, Number(y), Number(mo), Number(d))} de ${y}`;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/** DB datetimes are UTC walls ("YYYY-MM-DD HH:MM:SS"): format as-is, no TZ shift. */
export function formatEmailExpiry(
  expiresAt: string | null,
  expiresLabel: string,
  locale?: string | null,
): string {
  const resolved = resolveEmailLocale(locale);
  const s = getEmailStrings(resolved);
  if (!expiresAt) {
    // Null expiry = the permanent preset; its stored label is Spanish, so
    // only Spanish keeps it verbatim — other locales get the localized word.
    return resolved === "es" ? expiresLabel || s.permanent : s.permanent;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(expiresAt.trim());
  if (!m) return expiresLabel || expiresAt;
  const [, y, mo, d, h, mi] = m;
  const monthNum = Number(mo);
  if (!monthNum || monthNum < 1 || monthNum > 12) return expiresLabel || expiresAt;
  if (resolved === "es") {
    return `${Number(d)} de ${monthName(resolved, Number(y), monthNum, Number(d))} de ${y} · ${h}:${mi}`;
  }
  return new Intl.DateTimeFormat(resolved, {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(Number(y), monthNum - 1, Number(d), Number(h), Number(mi))));
}

function timeLabel(t: string | null | undefined): string {
  return typeof t === "string" && t.trim() !== "" ? t.trim().slice(0, 5) : "";
}

/** Human schedule line for the invitation ("Todos los días, de 08:00 a 22:00", …), localized. */
export function formatScheduleLabel(schedule: GuestSchedule | null, locale?: string | null): string {
  const resolved = resolveEmailLocale(locale);
  const s = getEmailStrings(resolved);
  if (!schedule || typeof schedule !== "object") return s.noScheduleRestriction;
  const from = timeLabel(schedule.startTime);
  const to = timeLabel(schedule.endTime);
  const window = from && to ? fillEmailTemplate(s.timeWindow, { from, to }) : "";
  const withWindow = (label: string): string =>
    window ? fillEmailTemplate(s.scheduleWithWindow, { label, window }) : label;
  switch (schedule.mode) {
    case "daily":
      return withWindow(s.everyDay);
    case "weekdays":
      return withWindow(s.mondayToFriday);
    case "custom": {
      const days = Array.isArray(schedule.days) ? schedule.days : [];
      const names = days
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        .map((d) => weekdayName(resolved, d));
      const label = names.length > 0 ? names.join(", ") : s.selectedDays;
      return withWindow(label);
    }
    case "once": {
      const date = typeof schedule.startDate === "string" ? schedule.startDate.trim() : "";
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      const dateLabel = m ? formatEmailDateOnly(m[1], m[2], m[3], resolved) : date;
      return window && dateLabel ? withWindow(dateLabel) : dateLabel || s.noScheduleRestriction;
    }
    default:
      return s.noScheduleRestriction;
  }
}

/** Per-device opens line ("5 aperturas en total", "Aperturas ilimitadas · Se reinicia cada día"), localized. */
export function formatUsesLabel(device: EmailDeviceInfo, locale?: string | null): string {
  const s = getEmailStrings(resolveEmailLocale(locale));
  const reset =
    device.resetPolicy === "daily"
      ? `${s.usesSeparator}${s.resetDaily}`
      : device.resetPolicy === "weekly"
        ? `${s.usesSeparator}${s.resetWeekly}`
        : "";
  if (device.maxUses === null || device.maxUses === undefined) return `${s.unlimitedOpens}${reset}`;
  const template = device.maxUses === 1 ? s.opensTotalOne : s.opensTotalMany;
  return `${fillEmailTemplate(template, { n: device.maxUses })}${reset}`;
}

function brandHtml(data: AccessEmailData): string {
  const p = data.palette;
  if (data.logoCid) {
    return `<img src="cid:${escapeHtml(data.logoCid)}" width="36" height="36" alt="Giltza" style="width:36px;height:36px;border-radius:12px;display:block;">`;
  }
  return `<span style="display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:12px;background:${p.secondary};color:${p.primary};font-size:20px;">⌑</span>`;
}

function styleBlock(p: EmailPalette): string {
  return `<style>
  * { box-sizing: border-box; }
  body { margin:0; padding:36px 16px; background:${p.background}; color:${p.foreground}; font-family:Arial,Helvetica,sans-serif; }
  .email { width:100%; max-width:600px; margin:0 auto; }
  .card { overflow:hidden; background:${p.card}; border:1px solid ${p.border}; border-radius:28px; box-shadow:0 8px 32px rgba(45,35,55,.06); }
  .brand { display:flex; align-items:center; gap:11px; padding:30px 36px 12px; color:${p.primary}; font-size:23px; font-weight:750; letter-spacing:-1px; }
  .hero { padding:20px 36px 30px; }
  h1 { margin:0 0 14px; max-width:440px; font-size:34px; line-height:1.12; letter-spacing:-1.3px; font-weight:700; }
  .intro { margin:0; color:${p.mutedForeground}; font-size:15px; line-height:1.7; }
  .section { padding:0 36px 26px; }
  h2 { margin:0 0 13px; font-size:16px; letter-spacing:-.2px; }
  .device { display:flex; gap:14px; align-items:flex-start; margin:0 0 10px; padding:17px 18px; background:${p.muted}; border-radius:18px; }
  .device-icon { flex:0 0 36px; width:36px; height:36px; display:grid; place-items:center; border-radius:12px; background:${p.secondary}; color:${p.primary}; font-size:18px; }
  .device-name { margin:0 0 7px; font-size:14px; font-weight:700; }
  .device-meta { margin:0; color:${p.mutedForeground}; font-size:12px; line-height:1.55; }
  .dot { color:${p.primary}; font-weight:bold; }
  .conditions { overflow:hidden; background:${p.muted}; border-radius:18px; }
  .condition { padding:15px 18px; border-bottom:1px solid ${p.border}; }
  .condition:last-child { border-bottom:0; }
  .eyebrow { margin:0 0 5px; color:${p.mutedForeground}; font-size:10px; font-weight:700; letter-spacing:1px; }
  .value { margin:0; font-size:13px; line-height:1.5; font-weight:700; }
  .detail { margin:5px 0 0; color:${p.mutedForeground}; font-size:12px; line-height:1.55; }
  .approval { display:inline-block; margin-top:8px; padding:5px 9px; border-radius:99px; background:${p.sageDeep}; color:${p.foreground}; font-size:11px; font-weight:700; }
  .change-list { overflow:hidden; background:${p.muted}; border-radius:18px; }
  .change { display:flex; gap:12px; align-items:flex-start; padding:16px 18px; border-bottom:1px solid ${p.border}; }
  .change:last-child { border-bottom:0; }
  .change-mark { display:inline-flex; flex:0 0 27px; align-items:center; justify-content:center; width:27px; height:27px; border-radius:50%; background:${p.secondary}; color:${p.primary}; font-size:14px; font-weight:700; }
  .change-title { margin:1px 0 4px; font-size:13px; line-height:1.4; font-weight:700; }
  .change-detail { margin:0; color:${p.mutedForeground}; font-size:12px; line-height:1.55; }
  .current { overflow:hidden; background:${p.muted}; border-radius:18px; }
  .current-row { padding:14px 18px; border-bottom:1px solid ${p.border}; }
  .current-row:last-child { border-bottom:0; }
  .cta-wrap { padding:2px 36px 34px; text-align:center; }
  .cta { display:inline-block; min-width:190px; padding:16px 27px; border-radius:999px; background:${p.primary}; color:${p.onPrimary}; text-decoration:none; font-size:14px; font-weight:700; box-shadow:0 2px 5px rgba(50,35,80,.16); }
  .hint { margin:14px 0 0; color:${p.mutedForeground}; font-size:11px; line-height:1.6; }
  .footer { padding:24px 20px 0; text-align:center; color:${p.mutedForeground}; font-size:11px; line-height:1.7; }
  .footer strong { display:block; margin-bottom:7px; color:${p.primary}; font-size:13px; }
  .url { overflow-wrap:anywhere; color:${p.primary}; }
  @media(max-width:480px) {
    body { padding:16px 10px 28px; }
    .card { border-radius:23px; }
    .brand { padding:25px 24px 8px; }
    .hero { padding:20px 24px 27px; }
    .section { padding:0 24px 23px; }
    .cta-wrap { padding:0 24px 29px; }
    h1 { font-size:30px; }
  }
</style>`;
}

function footerHtml(data: AccessEmailData, reason: string): string {
  const s = getEmailStrings(resolveEmailLocale(data.locale));
  const url = escapeHtml(data.accessUrl);
  return `<footer class="footer">
      <strong>giltza.</strong>
      ${s.footerTagline}<br><br>
      ${reason}
      <br><br>
      ${s.footerFallback}<br>
      <span class="url">${url}</span>
      <br><br>
      © ${data.year} Giltza
    </footer>`;
}

export function renderInvitationEmail(data: AccessEmailData): RenderedEmail {
  const p = data.palette;
  const locale = resolveEmailLocale(data.locale);
  const s = getEmailStrings(locale);
  const url = escapeHtml(data.accessUrl);
  const expiry = formatEmailExpiry(data.expiresAt, data.expiresLabel, locale);
  const schedule = formatScheduleLabel(data.schedule, locale);
  const devicesHtml = data.devices
    .map(
      (d) => `<div class="device">
          <div class="device-icon">⌂</div>
          <div>
            <p class="device-name">${escapeHtml(d.name)}</p>
            <p class="device-meta"><span class="dot">●</span> ${escapeHtml(formatUsesLabel(d, locale))}</p>
          </div>
        </div>`,
    )
    .join("\n");
  const approvalHtml = data.requireApproval
    ? `<p class="value">${s.approvalRequiredValue}</p>
            <p class="detail">${s.approvalRequiredDetail}</p>
            <span class="approval">${s.approvalBadge}</span>`
    : `<p class="value">${s.approvalNotRequiredValue}</p>
            <p class="detail">${s.approvalNotRequiredDetail}</p>`;
  const html = `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${s.titleInvitation}</title>
${styleBlock(p)}
</head>
<body>
  <main class="email">
    <article class="card">
      <div class="brand">
        ${brandHtml(data)}
        <span>giltza<span style="color:${p.mutedForeground}">.</span></span>
      </div>
      <header class="hero">
        <h1>${s.headingInvitation}</h1>
        <p class="intro"><strong style="color:${p.foreground}">${escapeHtml(data.recipientName)}</strong>${s.introInvitationAfterName}</p>
      </header>

      <section class="section">
        <h2>${s.devicesHeading}</h2>
        ${devicesHtml}
      </section>

      <section class="section">
        <h2>${s.conditionsHeading}</h2>
        <div class="conditions">
          <div class="condition">
            <p class="eyebrow">${s.eyebrowExpiry}</p>
            <p class="value">${escapeHtml(expiry)}</p>
          </div>
          <div class="condition">
            <p class="eyebrow">${s.eyebrowSchedule}</p>
            <p class="value">${escapeHtml(schedule)}</p>
          </div>
          <div class="condition">
            <p class="eyebrow">${s.eyebrowApproval}</p>
            ${approvalHtml}
          </div>
        </div>
      </section>

      <div class="cta-wrap">
        <a class="cta" href="${url}">${s.ctaInvitation}&nbsp; →</a>
        <p class="hint">${s.hintInvitation}</p>
      </div>
    </article>

    ${footerHtml(data, s.footerReasonInvitation)}
  </main>
</body>
</html>`;
  const text = [
    s.headingInvitation,
    "",
    `${data.recipientName}${s.introInvitationAfterName}`,
    "",
    `${s.devicesHeading}${s.colon}`,
    ...data.devices.map((d) => `- ${d.name}${s.colon} ${formatUsesLabel(d, locale)}`),
    "",
    fillEmailTemplate(s.textInvitationExpires, { value: expiry }),
    fillEmailTemplate(s.textScheduleLine, { value: schedule }),
    data.requireApproval ? s.textApprovalRequired : s.textApprovalNotRequired,
    "",
    fillEmailTemplate(s.textCtaInvitation, { url: data.accessUrl }),
    "",
    `© ${data.year} Giltza`,
  ].join("\n");
  return { subject: s.subjectInvitation, html, text };
}

export function renderEditedEmail(data: AccessEmailData, changes: AccessEmailChange[]): RenderedEmail {
  const p = data.palette;
  const locale = resolveEmailLocale(data.locale);
  const s = getEmailStrings(locale);
  const url = escapeHtml(data.accessUrl);
  const expiry = formatEmailExpiry(data.expiresAt, data.expiresLabel, locale);
  const effectiveChanges: AccessEmailChange[] =
    changes.length > 0
      ? changes
      : [{ mark: "↗", title: s.fallbackChangeTitle, detail: s.fallbackChangeDetail }];
  const changesHtml = effectiveChanges
    .map(
      (c) => `<div class="change">
            <span class="change-mark">${escapeHtml(c.mark)}</span>
            <div>
              <p class="change-title">${escapeHtml(c.title)}</p>
              <p class="change-detail">${escapeHtml(c.detail)}</p>
            </div>
          </div>`,
    )
    .join("\n");
  const deviceNames =
    data.devices.length > 0 ? data.devices.map((d) => d.name).join(s.devicesJoin) : s.noDevices;
  const approvalValue = data.requireApproval ? s.approvalNeededValue : s.approvalNotNeededValue;
  const html = `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${s.subjectEdited}</title>
${styleBlock(p)}
</head>
<body>
  <main class="email">
    <article class="card">
      <div class="brand">
        ${brandHtml(data)}
        <span>giltza<span style="color:${p.mutedForeground}">.</span></span>
      </div>
      <header class="hero">
        <h1>${s.headingEdited}</h1>
        <p class="intro"><strong style="color:${p.foreground}">${escapeHtml(data.recipientName)}</strong>${s.introEditedAfterName}</p>
      </header>

      <section class="section">
        <h2>${s.changesHeading}</h2>
        <div class="change-list">
        ${changesHtml}
        </div>
      </section>

      <section class="section">
        <h2>${s.currentHeading}</h2>
        <div class="current">
          <div class="current-row">
            <p class="eyebrow">${s.eyebrowDevices}</p>
            <p class="value">${escapeHtml(deviceNames)}</p>
          </div>
          <div class="current-row">
            <p class="eyebrow">${s.eyebrowExpiryEdited}</p>
            <p class="value">${escapeHtml(expiry)}</p>
          </div>
          <div class="current-row">
            <p class="eyebrow">${s.eyebrowApprovalEdited}</p>
            <p class="value">${escapeHtml(approvalValue)}</p>
          </div>
        </div>
      </section>

      <div class="cta-wrap">
        <a class="cta" href="${url}">${s.ctaEdited}&nbsp; →</a>
        <p class="hint">${s.hintEdited}</p>
      </div>
    </article>

    ${footerHtml(data, s.footerReasonEdited)}
  </main>
</body>
</html>`;
  const text = [
    s.headingEdited,
    "",
    `${data.recipientName}${s.introEditedAfterName}`,
    "",
    `${s.changesHeading}${s.colon}`,
    ...effectiveChanges.map((c) => `- ${c.title}${s.colon} ${c.detail}`),
    "",
    `${s.currentHeading}${s.colon}`,
    `- ${s.textDevicesAvailableLabel}: ${deviceNames}`,
    `- ${s.textExpiryLabelEdited}: ${expiry}`,
    `- ${s.textApprovalLabelEdited}: ${approvalValue}`,
    "",
    fillEmailTemplate(s.textCtaEdited, { url: data.accessUrl }),
    "",
    `© ${data.year} Giltza`,
  ].join("\n");
  return { subject: s.subjectEdited, html, text };
}
