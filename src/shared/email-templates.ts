import type { EmailPalette } from "./email-theme";
import type { GuestSchedule } from "@/db/guests";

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

const MONTHS_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** DB datetimes are UTC walls ("YYYY-MM-DD HH:MM:SS"): format as-is, no TZ shift. */
export function formatEmailExpiry(expiresAt: string | null, expiresLabel: string): string {
  if (!expiresAt) return expiresLabel || "Permanente";
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(expiresAt.trim());
  if (!m) return expiresLabel || expiresAt;
  const [, y, mo, d, h, mi] = m;
  const month = MONTHS_ES[Number(mo) - 1];
  if (!month) return expiresLabel || expiresAt;
  return `${Number(d)} de ${month} de ${y} · ${h}:${mi}`;
}

const WEEKDAY_NAMES_ES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]; // 0 = Monday

function timeLabel(t: string | null | undefined): string {
  return typeof t === "string" && t.trim() !== "" ? t.trim().slice(0, 5) : "";
}

/** Human schedule line for the invitation ("Todos los días, de 08:00 a 22:00", …). */
export function formatScheduleLabel(schedule: GuestSchedule | null): string {
  if (!schedule || typeof schedule !== "object") return "Sin restricción horaria";
  const from = timeLabel(schedule.startTime);
  const to = timeLabel(schedule.endTime);
  const window = from && to ? `de ${from} a ${to}` : "";
  switch (schedule.mode) {
    case "daily":
      return window ? `Todos los días, ${window}` : "Todos los días";
    case "weekdays":
      return window ? `Lunes a viernes, ${window}` : "Lunes a viernes";
    case "custom": {
      const days = Array.isArray(schedule.days) ? schedule.days : [];
      const names = days
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        .map((d) => WEEKDAY_NAMES_ES[d]);
      const label = names.length > 0 ? names.join(", ") : "Días seleccionados";
      return window ? `${label}, ${window}` : label;
    }
    case "once": {
      const date = typeof schedule.startDate === "string" ? schedule.startDate.trim() : "";
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      const dateLabel = m && MONTHS_ES[Number(m[2]) - 1]
        ? `${Number(m[3])} de ${MONTHS_ES[Number(m[2]) - 1]} de ${m[1]}`
        : date;
      return window && dateLabel ? `${dateLabel}, ${window}` : dateLabel || "Sin restricción horaria";
    }
    default:
      return "Sin restricción horaria";
  }
}

/** Per-device opens line ("5 aperturas en total", "Aperturas ilimitadas · Se reinicia cada día"). */
export function formatUsesLabel(device: EmailDeviceInfo): string {
  const reset =
    device.resetPolicy === "daily"
      ? " · Se reinicia cada día"
      : device.resetPolicy === "weekly"
        ? " · Se reinicia cada semana"
        : "";
  if (device.maxUses === null || device.maxUses === undefined) return `Aperturas ilimitadas${reset}`;
  return `${device.maxUses} apertura${device.maxUses === 1 ? "" : "s"} en total${reset}`;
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
  const url = escapeHtml(data.accessUrl);
  return `<footer class="footer">
      <strong>giltza.</strong>
      Acceso compartido. Sin compartir tus credenciales.<br><br>
      ${reason}
      <br><br>
      Si el botón no funciona, copia este enlace en tu navegador:<br>
      <span class="url">${url}</span>
      <br><br>
      © ${data.year} Giltza
    </footer>`;
}

export function renderInvitationEmail(data: AccessEmailData): RenderedEmail {
  const p = data.palette;
  const url = escapeHtml(data.accessUrl);
  const expiry = formatEmailExpiry(data.expiresAt, data.expiresLabel);
  const schedule = formatScheduleLabel(data.schedule);
  const devicesHtml = data.devices
    .map(
      (d) => `<div class="device">
          <div class="device-icon">⌂</div>
          <div>
            <p class="device-name">${escapeHtml(d.name)}</p>
            <p class="device-meta"><span class="dot">●</span> ${escapeHtml(formatUsesLabel(d))}</p>
          </div>
        </div>`,
    )
    .join("\n");
  const approvalHtml = data.requireApproval
    ? `<p class="value">Se requiere aprobación del administrador</p>
            <p class="detail">Cuando solicites abrir un dispositivo, el administrador tendrá que aprobar la solicitud antes de que se active la apertura.</p>
            <span class="approval">Aprobación necesaria</span>`
    : `<p class="value">No se requiere aprobación del administrador</p>
            <p class="detail">Puedes abrir los dispositivos directamente durante el horario disponible.</p>`;
  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>Invitación a Giltza</title>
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
        <h1>Te han dado acceso.</h1>
        <p class="intro"><strong style="color:${p.foreground}">${escapeHtml(data.recipientName)}</strong>, han compartido contigo el acceso a varios dispositivos mediante Giltza. Aquí tienes los detalles de tu invitación.</p>
      </header>

      <section class="section">
        <h2>Dispositivos compartidos</h2>
        ${devicesHtml}
      </section>

      <section class="section">
        <h2>Condiciones de acceso</h2>
        <div class="conditions">
          <div class="condition">
            <p class="eyebrow">LA INVITACIÓN CADUCA</p>
            <p class="value">${escapeHtml(expiry)}</p>
          </div>
          <div class="condition">
            <p class="eyebrow">HORARIO DISPONIBLE</p>
            <p class="value">${escapeHtml(schedule)}</p>
          </div>
          <div class="condition">
            <p class="eyebrow">APROBACIÓN DE APERTURA</p>
            ${approvalHtml}
          </div>
        </div>
      </section>

      <div class="cta-wrap">
        <a class="cta" href="${url}">Ver mi acceso&nbsp; →</a>
        <p class="hint">Abre este enlace desde el dispositivo que quieras utilizar.</p>
      </div>
    </article>

    ${footerHtml(data, "Has recibido este correo porque alguien ha compartido un acceso contigo. Si no esperabas esta invitación, puedes ignorar este mensaje.")}
  </main>
</body>
</html>`;
  const text = [
    "Te han dado acceso.",
    "",
    `${data.recipientName}, han compartido contigo el acceso a varios dispositivos mediante Giltza.`,
    "",
    "Dispositivos compartidos:",
    ...data.devices.map((d) => `- ${d.name}: ${formatUsesLabel(d)}`),
    "",
    `La invitación caduca: ${expiry}`,
    `Horario disponible: ${schedule}`,
    data.requireApproval
      ? "Aprobación de apertura: se requiere aprobación del administrador."
      : "Aprobación de apertura: no se requiere aprobación del administrador.",
    "",
    `Ver mi acceso: ${data.accessUrl}`,
    "",
    `© ${data.year} Giltza`,
  ].join("\n");
  return { subject: "Invitación a Giltza · Tu acceso", html, text };
}

export function renderEditedEmail(data: AccessEmailData, changes: AccessEmailChange[]): RenderedEmail {
  const p = data.palette;
  const url = escapeHtml(data.accessUrl);
  const expiry = formatEmailExpiry(data.expiresAt, data.expiresLabel);
  const effectiveChanges: AccessEmailChange[] =
    changes.length > 0
      ? changes
      : [{ mark: "↗", title: "Tu acceso se ha actualizado", detail: "Consulta las condiciones actuales en tu página de acceso." }];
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
    data.devices.length > 0 ? data.devices.map((d) => d.name).join(" y ") : "Sin dispositivos";
  const approvalValue = data.requireApproval ? "Necesaria para cada apertura" : "No es necesaria";
  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>Tu acceso se ha actualizado · Giltza</title>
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
        <h1>Tu acceso se ha actualizado.</h1>
        <p class="intro"><strong style="color:${p.foreground}">${escapeHtml(data.recipientName)}</strong>, han realizado cambios en el acceso que compartían contigo. Te dejamos un resumen para que sepas qué ha cambiado.</p>
      </header>

      <section class="section">
        <h2>Qué ha cambiado</h2>
        <div class="change-list">
        ${changesHtml}
        </div>
      </section>

      <section class="section">
        <h2>Tu acceso actual</h2>
        <div class="current">
          <div class="current-row">
            <p class="eyebrow">DISPOSITIVOS DISPONIBLES</p>
            <p class="value">${escapeHtml(deviceNames)}</p>
          </div>
          <div class="current-row">
            <p class="eyebrow">CADUCIDAD</p>
            <p class="value">${escapeHtml(expiry)}</p>
          </div>
          <div class="current-row">
            <p class="eyebrow">APROBACIÓN</p>
            <p class="value">${escapeHtml(approvalValue)}</p>
          </div>
        </div>
      </section>

      <div class="cta-wrap">
        <a class="cta" href="${url}">Consultar mi acceso&nbsp; →</a>
        <p class="hint">Puedes consultar las condiciones actualizadas desde tu página de acceso.</p>
      </div>
    </article>

    ${footerHtml(data, "Has recibido este correo porque tu acceso de Giltza ha sido modificado. Si no esperabas estos cambios, ponte en contacto con la persona que te compartió el acceso.")}
  </main>
</body>
</html>`;
  const text = [
    "Tu acceso se ha actualizado.",
    "",
    `${data.recipientName}, han realizado cambios en el acceso que compartían contigo.`,
    "",
    "Qué ha cambiado:",
    ...effectiveChanges.map((c) => `- ${c.title}: ${c.detail}`),
    "",
    "Tu acceso actual:",
    `- Dispositivos disponibles: ${deviceNames}`,
    `- Caducidad: ${expiry}`,
    `- Aprobación: ${approvalValue}`,
    "",
    `Consultar mi acceso: ${data.accessUrl}`,
    "",
    `© ${data.year} Giltza`,
  ].join("\n");
  return { subject: "Tu acceso se ha actualizado · Giltza", html, text };
}
