import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getConfig } from "@/db/config";
import type { Guest, GuestEntityInfo } from "@/db/guests";
import {
  getSmtpSettings,
  isSmtpConfigured,
  sanitizeMailError,
  type SmtpSettings,
} from "./email-settings";
import { getEmailPalette } from "./email-theme";
import {
  formatEmailExpiry,
  formatScheduleLabel,
  renderEditedEmail,
  renderInvitationEmail,
  type AccessEmailChange,
  type AccessEmailData,
  type EmailDeviceInfo,
} from "./email-templates";
import { getEffectiveConfig } from "./setup";
import { fillEmailTemplate, getEmailStrings, resolveEmailLocale } from "./email-i18n";

export { resolveEmailLocale } from "./email-i18n";
export type { EmailLocale } from "./email-i18n";

/**
 * Automatic access emails (create → invitation, edit → edited invitation)
 * over the admin-configured SMTP settings (see email-settings.ts).
 *
 * Failure contract: sending NEVER fails the access create/edit that
 * triggered it — every send path swallows transport errors, logs a
 * sanitized one-liner (no credentials, no recipient address) and returns
 * `{ sent: false }`. The test-email endpoint is how the admin verifies the
 * SMTP configuration explicitly.
 *
 * Send-once: the invitation is fired exactly once on the create success
 * path; an in-process registry keyed by guest slug drops any duplicate
 * invocation (retries/re-renders) for the lifetime of the process.
 */

export const LOGO_CID = "giltza-logo";

export interface MailLike {
  from: unknown;
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<Record<string, unknown>>;
}

export interface MailTransportLike {
  sendMail(mail: MailLike): Promise<unknown>;
}

let testTransport: MailTransportLike | null = null;

/** Test seam (repo pattern: injectable probes): stub the SMTP transport. */
export function setMailTransportForTests(transport: MailTransportLike | null): void {
  testTransport = transport;
}

const sentInvitations = new Set<string>();

/** Test seam: forget the send-once registry. */
export function resetSentInvitationsForTests(): void {
  sentInvitations.clear();
}

let cachedLogo: Buffer | null | undefined;

/**
 * Project logo bytes for the CID inline attachment. Email-safe delivery is
 * the inline CID attachment (nodemailer): it needs no public URL, so the
 * mail works even when no external URL is configured. Candidates cover the
 * dev tree and the production image (which ships the full repo + dist).
 */
export function getLogoAttachment(): Buffer | null {
  if (cachedLogo !== undefined) return cachedLogo;
  const candidates: string[] = [];
  try {
    candidates.push(new URL("../web/public/icons/icon-512.png", import.meta.url).pathname);
  } catch { /* ignore */ }
  try {
    candidates.push(join(process.cwd(), "src/web/public/icons/icon-512.png"));
    candidates.push(join(process.cwd(), "dist/client/icons/icon-512.png"));
  } catch { /* ignore */ }
  for (const path of candidates) {
    try {
      const buf = readFileSync(path);
      if (buf.length > 0) {
        cachedLogo = buf;
        return buf;
      }
    } catch { /* try next candidate */ }
  }
  cachedLogo = null;
  return null;
}

export function resetLogoCacheForTests(): void {
  cachedLogo = undefined;
}

async function createRealTransport(settings: SmtpSettings): Promise<MailTransportLike> {
  const nodemailer: any = await import("nodemailer");
  const createTransport = nodemailer.createTransport ?? nodemailer.default?.createTransport;
  return createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.encryption === "tls",
    requireTLS: settings.encryption === "starttls",
    ...(settings.username
      ? { auth: { user: settings.username, pass: settings.password } }
      : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  }) as MailTransportLike;
}

export interface SendMailResult {
  sent: boolean;
  reason?: "no_email" | "not_configured" | "no_base_url" | "duplicate" | "send_failed";
  error?: string;
}

/** Low-level send over an already-resolved SMTP settings object. */
export async function sendSmtpMail(
  settings: SmtpSettings,
  mail: Omit<MailLike, "from"> & { fromName?: string; fromAddress?: string },
): Promise<SendMailResult> {
  if (!isSmtpConfigured(settings)) return { sent: false, reason: "not_configured" };
  const fromName = mail.fromName ?? settings.fromName;
  const fromAddress = mail.fromAddress ?? settings.fromAddress;
  try {
    const transport = testTransport ?? (await createRealTransport(settings));
    await transport.sendMail({
      from: fromName ? { name: fromName, address: fromAddress } : fromAddress,
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      ...(mail.attachments ? { attachments: mail.attachments } : {}),
    });
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: "send_failed", error: sanitizeMailError(e, settings) };
  }
}

/** Send the SMTP verification email (Settings → test). Errors are sanitized. `emailLocale` = settings user's active UI locale; absent -> Spanish. */
export async function sendTestEmail(
  to: string,
  settings: SmtpSettings,
  emailLocale?: string | null,
): Promise<SendMailResult> {
  const locale = resolveEmailLocale(emailLocale ?? null);
  const s = getEmailStrings(locale);
  const palette = getEmailPalette(await getConfig("admin_theme").catch(() => null));
  const year = new Date().getFullYear();
  const html = `<!DOCTYPE html><html lang="${locale}"><head><meta charset="UTF-8"><title>${s.testSubject}</title></head><body style="margin:0;padding:36px 16px;background:${palette.background};color:${palette.foreground};font-family:Arial,Helvetica,sans-serif;"><div style="max-width:600px;margin:0 auto;background:${palette.card};border:1px solid ${palette.border};border-radius:28px;padding:36px;"><p style="color:${palette.primary};font-size:23px;font-weight:750;margin:0 0 18px;">giltza<span style="color:${palette.mutedForeground}">.</span></p><h1 style="font-size:28px;margin:0 0 12px;">${s.testTitle}</h1><p style="color:${palette.mutedForeground};line-height:1.7;margin:0;">${s.testBody}</p><p style="color:${palette.mutedForeground};font-size:11px;margin-top:28px;">© ${year} Giltza</p></div></body></html>`;
  const text = `${s.testTitle}\n\n${s.testBody}\n\n© ${year} Giltza`;
  return sendSmtpMail(settings, { to, subject: s.testSubject, html, text });
}

function toEmailDevices(devices: GuestEntityInfo[]): EmailDeviceInfo[] {
  return devices.map((d) => ({ name: d.name, maxUses: d.maxUses, resetPolicy: d.resetPolicy }));
}

async function resolveBaseUrl(opts?: { baseUrl?: string | null; requestOrigin?: string | null }): Promise<string> {
  const explicit = (opts?.baseUrl ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  // The configured public URL wins: it is the address the recipient can
  // actually reach. The request origin (possibly an internal ingress or
  // localhost) is only a fallback when no public URL is configured.
  try {
    const configured = (await getEffectiveConfig()).externalUrl.replace(/\/+$/, "");
    if (configured) return configured;
  } catch { /* fall through to the request origin */ }
  return (opts?.requestOrigin ?? "").trim().replace(/\/+$/, "");
}

async function buildEmailData(
  guest: Guest,
  devices: GuestEntityInfo[],
  opts?: { baseUrl?: string | null; requestOrigin?: string | null; emailLocale?: string | null },
): Promise<AccessEmailData | null> {
  const base = await resolveBaseUrl(opts);
  if (!base) return null;
  const logo = getLogoAttachment();
  return {
    recipientName: guest.name,
    devices: toEmailDevices(devices),
    expiresAt: guest.expiresAt,
    expiresLabel: guest.expiresLabel,
    schedule: guest.schedule,
    requireApproval: Boolean(guest.requireApproval),
    accessUrl: `${base}/guest/${guest.slug}`,
    logoCid: logo ? LOGO_CID : null,
    palette: getEmailPalette(await getConfig("admin_theme").catch(() => null)),
    year: new Date().getFullYear(),
    locale: resolveEmailLocale(opts?.emailLocale ?? null),
  };
}

function logoAttachments(): Array<Record<string, unknown>> | undefined {
  const logo = getLogoAttachment();
  if (!logo) return undefined;
  return [{ filename: "giltza-logo.png", content: logo, cid: LOGO_CID, contentType: "image/png" }];
}

/**
 * Invitation email on access creation. Sends exactly once per guest slug
 * (in-process dedupe); missing email/SMTP/base URL and transport failures
 * are logged (sanitized) and reported, never thrown.
 */
export async function sendAccessInvitationEmail(
  guest: Guest,
  devices: GuestEntityInfo[],
  opts?: { baseUrl?: string | null; requestOrigin?: string | null; emailLocale?: string | null },
): Promise<SendMailResult> {
  try {
    if (!guest.email) return { sent: false, reason: "no_email" };
    if (sentInvitations.has(guest.slug)) return { sent: false, reason: "duplicate" };
    const settings = await getSmtpSettings();
    if (!isSmtpConfigured(settings)) {
      console.warn(`[email] SMTP not configured; skipping invitation email for guest ${guest.slug}`);
      return { sent: false, reason: "not_configured" };
    }
    const data = await buildEmailData(guest, devices, opts);
    if (!data) {
      console.warn(`[email] no public URL available; skipping invitation email for guest ${guest.slug}`);
      return { sent: false, reason: "no_base_url" };
    }
    const rendered = renderInvitationEmail(data);
    const result = await sendSmtpMail(settings, {
      to: guest.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      attachments: logoAttachments(),
    });
    if (result.sent) {
      sentInvitations.add(guest.slug);
    } else {
      console.error(`[email] invitation email for guest ${guest.slug} failed: ${result.error ?? result.reason}`);
    }
    return result;
  } catch (e) {
    console.error(`[email] invitation email for guest ${guest.slug} failed: ${sanitizeMailError(e)}`);
    return { sent: false, reason: "send_failed", error: sanitizeMailError(e) };
  }
}

/** Diff summary ("Qué ha cambiado") for the edited-invitation email. `emailLocale` = editor's active UI locale; absent -> Spanish. */
export function computeAccessChanges(
  beforeGuest: Guest,
  beforeDevices: GuestEntityInfo[],
  afterGuest: Guest,
  afterDevices: GuestEntityInfo[],
  emailLocale?: string | null,
): AccessEmailChange[] {
  const locale = resolveEmailLocale(emailLocale ?? null);
  const s = getEmailStrings(locale);
  const changes: AccessEmailChange[] = [];
  const beforeById = new Map(beforeDevices.map((d) => [d.id, d]));
  const afterIds = new Set(afterDevices.map((d) => d.id));

  for (const d of afterDevices) {
    if (!beforeById.has(d.id)) {
      changes.push({
        mark: "+",
        title: s.deviceAddedTitle,
        detail: fillEmailTemplate(s.deviceAddedDetail, { name: d.name }),
      });
    }
  }
  for (const d of beforeDevices) {
    if (!afterIds.has(d.id)) {
      changes.push({
        mark: "−",
        title: s.deviceRemovedTitle,
        detail: fillEmailTemplate(s.deviceRemovedDetail, { name: d.name }),
      });
    }
  }
  const limitLabel = (d: GuestEntityInfo): string =>
    d.maxUses === null
      ? s.limitUnlimitedFragment
      : fillEmailTemplate(d.maxUses === 1 ? s.limitCountOne : s.limitCountMany, { n: d.maxUses });
  for (const d of afterDevices) {
    const before = beforeById.get(d.id);
    if (before && (before.maxUses !== d.maxUses || before.resetPolicy !== d.resetPolicy)) {
      changes.push({
        mark: "↗",
        title: s.limitUpdatedTitle,
        detail: fillEmailTemplate(s.limitUpdatedDetail, {
          name: d.name,
          before: limitLabel(before),
          after: limitLabel(d),
        }),
      });
    }
  }
  if (!beforeGuest.requireApproval && afterGuest.requireApproval) {
    changes.push({
      mark: "!",
      title: s.approvalNowRequiredTitle,
      detail: s.approvalNowRequiredDetail,
    });
  } else if (beforeGuest.requireApproval && !afterGuest.requireApproval) {
    changes.push({
      mark: "!",
      title: s.approvalNoLongerTitle,
      detail: s.approvalNoLongerDetail,
    });
  }
  if (beforeGuest.expiresAt !== afterGuest.expiresAt || beforeGuest.expiresLabel !== afterGuest.expiresLabel) {
    changes.push({
      mark: "◷",
      title: s.expiryUpdatedTitle,
      detail: fillEmailTemplate(s.expiryUpdatedDetail, {
        value: formatEmailExpiry(afterGuest.expiresAt, afterGuest.expiresLabel, locale),
      }),
    });
  }
  if (JSON.stringify(beforeGuest.schedule ?? null) !== JSON.stringify(afterGuest.schedule ?? null)) {
    changes.push({
      mark: "◷",
      title: s.scheduleUpdatedTitle,
      detail: fillEmailTemplate(s.scheduleUpdatedDetail, {
        value: formatScheduleLabel(afterGuest.schedule, locale),
      }),
    });
  }
  return changes;
}

/**
 * Edited-invitation email on access edit. Same never-throws contract as the
 * invitation; sent to the access's current email when one is present.
 */
export async function sendAccessEditedEmail(
  guest: Guest,
  devices: GuestEntityInfo[],
  changes: AccessEmailChange[],
  opts?: { baseUrl?: string | null; requestOrigin?: string | null; emailLocale?: string | null },
): Promise<SendMailResult> {
  try {
    if (!guest.email) return { sent: false, reason: "no_email" };
    const settings = await getSmtpSettings();
    if (!isSmtpConfigured(settings)) {
      console.warn(`[email] SMTP not configured; skipping edited-access email for guest ${guest.slug}`);
      return { sent: false, reason: "not_configured" };
    }
    const data = await buildEmailData(guest, devices, opts);
    if (!data) {
      console.warn(`[email] no public URL available; skipping edited-access email for guest ${guest.slug}`);
      return { sent: false, reason: "no_base_url" };
    }
    const rendered = renderEditedEmail(data, changes);
    const result = await sendSmtpMail(settings, {
      to: guest.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      attachments: logoAttachments(),
    });
    if (!result.sent) {
      console.error(`[email] edited-access email for guest ${guest.slug} failed: ${result.error ?? result.reason}`);
    }
    return result;
  } catch (e) {
    console.error(`[email] edited-access email for guest ${guest.slug} failed: ${sanitizeMailError(e)}`);
    return { sent: false, reason: "send_failed", error: sanitizeMailError(e) };
  }
}
