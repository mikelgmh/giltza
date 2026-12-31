import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import {
  getSmtpSettings,
  isSmtpConfigured,
  isValidEmailAddress,
  mergeSmtpSettings,
  sanitizeMailError,
  validateSmtpInput,
} from "@/shared/email-settings";
import { sendTestEmail } from "@/shared/email";

/**
 * SMTP verification: POST /api/giltza/email/test
 * Body: { to: string, emailLocale?: string, smtp?: { host?, port?, username?, password?, fromAddress?, fromName?, encryption? } }
 * `emailLocale` is the settings user's active UI locale; absent/unsupported -> Spanish mail.
 * `smtp` is merged over the saved settings (empty/absent password keeps the
 * stored one), so the Settings UI can verify before saving. The response
 * never echoes credentials; failures return a sanitized error only.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const fromHa = await isFromHa(request, clientAddress);
  const adminId = fromHa ? "ingress" : await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const to = typeof body?.to === "string" ? body.to.trim() : "";
  if (!isValidEmailAddress(to)) {
    return json({ error: "to must be a valid email address", code: "invalid_body", field: "to" }, 400);
  }

  const stored = await getSmtpSettings();
  let settings = stored;
  if (body?.smtp !== undefined) {
    const checked = validateSmtpInput(body.smtp);
    if (!checked.ok) {
      return json({ error: checked.error, code: "invalid_body", field: "smtp" }, 400);
    }
    settings = mergeSmtpSettings(stored, checked.value);
  }

  if (!isSmtpConfigured(settings)) {
    return json(
      { error: "SMTP is not configured: set at least the host and the from address", code: "smtp_not_configured" },
      400,
    );
  }

  try {
    const result = await sendTestEmail(to, settings, typeof body?.emailLocale === "string" ? body.emailLocale : null);
    if (!result.sent) {
      return json(
        { error: result.error ?? "Could not send the test email", code: "smtp_send_failed" },
        502,
      );
    }
    return json({ success: true, sent: true });
  } catch (e) {
    return json({ error: sanitizeMailError(e, settings), code: "smtp_send_failed" }, 502);
  }
};
