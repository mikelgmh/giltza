import { getConfig, setConfig, listGuests } from "@/db";
import { resolveHaConfig } from "./giltza";
import {
  notifyHaService,
  NOTIFY_TIMEOUT_MS,
  parseNotifyTargetString,
  parseStoredApprovalNotifyServices,
  isMobileAppNotifyTarget,
  isIosMobileAppNotifyTarget,
  type NotifyPayload,
} from "./ha-client";
import { notifyT, resolveNotifyLang } from "./notify-i18n";

/**
 * B08: admin notifications via HA, reusing the EFFECTIVE credentials
 * (resolveHaConfig: explicit env > DB, giltza.ts) through the unified
 * client (ha-client.ts). No new secret, no new UI.
 *
 * Default service (declared constant): notify.persistent_notification.
 * Override via the EXISTING config store keys `notify_domain` /
 * `notify_service` (settable by the operator in DB/config, no UI added).
 *
 * Anti-spam, two mechanisms:
 *  1. In-process dedupe window keyed by a deterministic event key
 *     (event + guest slug + entity + motive code): the same event inside
 *     NOTIFY_DEDUPE_WINDOW_MS sends at most once. The key is recorded on
 *     ATTEMPT, so a burst against a down HA still does not retry-storm.
 *  2. Expiry-soon uses a PERSISTED marker in the existing config table
 *     (`notify_expiry_warned:<slug>` = the expires_at it warned for), so
 *     the 60s cron never re-warns for the same expiry — across restarts
 *     too. No schema change was needed.
 *
 * Every entry point swallows all failures: a notification that fails or
 * times out (NOTIFY_TIMEOUT_MS cap) never impedes or invalidates opening.
 */

/** Default HA notify service (override via notify_domain/notify_service config). */
export const NOTIFY_DEFAULT_SERVICE = { domain: "notify", service: "persistent_notification" } as const;

/** Same event inside this window is notified at most once (per process). */
export const NOTIFY_DEDUPE_WINDOW_MS = 10 * 60_000;

/** "Expiring soon" window: warn once when expiry is within the next 24h. */
export const EXPIRY_SOON_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Exact B01/B06 failure codes that raise an admin notification. Deliberately
 * NOT included (guest-side noise, already visible to the guest): outside_area,
 * outside_schedule, guest_expired, guest_inactive, entity_not_granted,
 * not_found, guest_not_found, rate/body validation failures.
 */
export const NOTIFY_FAILURE_CODES: ReadonlySet<string> = new Set([
  "device_not_registered", // captured link used on another device (security)
  "entity_exhausted", // limit hit
  "ha_token_missing",
  "ha_unauthorized",
  "ha_forbidden",
  "ha_not_found",
  "ha_bad_request",
  "ha_timeout",
  "ha_unreachable",
  "ha_error",
]);

const recentByKey = new Map<string, number>();

/** Test hook: forget in-process dedupe state between scenarios. */
export function resetNotifyDedupeForTests(): void {
  recentByKey.clear();
}

async function resolveNotifyTarget(): Promise<{ domain: string; service: string }> {
  try {
    const domain = (await getConfig("notify_domain"))?.trim();
    const service = (await getConfig("notify_service"))?.trim();
    if (domain && service) return { domain, service };
  } catch {
    /* fall through to the declared default */
  }
  return { domain: NOTIFY_DEFAULT_SERVICE.domain, service: NOTIFY_DEFAULT_SERVICE.service };
}

/**
 * Send one notification (deduped by `dedupeKey`). Returns true only when HA
 * accepted it. Never throws.
 */
export async function notifyAdmin(title: string, message: string, dedupeKey: string): Promise<boolean> {
  try {
    const now = Date.now();
    const last = recentByKey.get(dedupeKey);
    if (last !== undefined && now - last < NOTIFY_DEDUPE_WINDOW_MS) return false;
    recentByKey.set(dedupeKey, now); // record on attempt (anti-storm)
    const { url, token } = await resolveHaConfig();
    if (!url || !token) return false;
    const target = await resolveNotifyTarget();
    return await notifyHaService(url, token, target.domain, target.service, { title, message }, NOTIFY_TIMEOUT_MS);
  } catch {
    return false;
  }
}

export interface OpenNotifyInfo {
  slug: string;
  entityId: string;
  /**
   * Door display name from the entities record (`name`, e.g. "Intercom").
   * Shown in the notification in place of the raw `entityId`; falls back
   * to `entityId` when empty/missing (same contract as the approval
   * notification's `entityName`).
   */
  entityName?: string | null;
  /**
   * Language signal captured from the opening browser's `lang` cookie /
   * Accept-Language (`resolveRequestNotifyLang`, notify-i18n.ts), threaded
   * by the HTTP caller (`POST /open`, `POST /open-requests`, approval
   * execution). Unsupported/missing resolves to the default locale ("en").
   */
  lang?: string | null;
  success: boolean;
  /** Persisted audit code (ok_verified / ok_unverified / ha_* / motive). */
  code: string;
  verified?: boolean;
  deviceLabel?: string | null;
}

/**
 * Pure payload builder for an open-result notification, localized through
 * the web catalogs (`notify.*` keys) in `info.lang` with the door named by
 * its entities-record display name (`entityName`, falling back to
 * `entityId`) — the same contract as `buildApprovalNotifyPayload`. The
 * persisted audit `code` stays verbatim (it is a machine code, not prose).
 * Returns null for failures outside NOTIFY_FAILURE_CODES (never notified).
 */
export function buildOpenResultNotifyPayload(info: OpenNotifyInfo): { title: string; message: string } | null {
  const lang = resolveNotifyLang(info.lang);
  const door = info.entityName?.trim() ? info.entityName.trim() : info.entityId;
  const device = info.deviceLabel ? ` · ${info.deviceLabel}` : "";
  if (info.success) {
    const how = notifyT(lang, info.verified ? "notify.openSuccess.verified" : "notify.openSuccess.unverified");
    return {
      title: notifyT(lang, "notify.openSuccess.title"),
      message: notifyT(lang, "notify.openSuccess.message", { door, how, device, slug: info.slug }),
    };
  }
  if (!NOTIFY_FAILURE_CODES.has(info.code)) return null;
  return {
    title: notifyT(lang, "notify.openFailure.title"),
    message: notifyT(lang, "notify.openFailure.message", { door, code: info.code, device, slug: info.slug }),
  };
}

/**
 * Notify about an open attempt: successes always (with the B05 verification
 * result when present), failures only for NOTIFY_FAILURE_CODES.
 */
export async function notifyOpenResult(info: OpenNotifyInfo): Promise<boolean> {
  try {
    const payload = buildOpenResultNotifyPayload(info);
    if (!payload) return false;
    const dedupeKey = info.success
      ? `open-ok:${info.slug}:${info.entityId}`
      : `open-fail:${info.slug}:${info.entityId}:${info.code}`;
    return await notifyAdmin(payload.title, payload.message, dedupeKey);
  } catch {
    return false;
  }
}

export interface ApprovalNotifyInfo {
  requestId: number;
  slug: string;
  guestName?: string | null;
  entityId: string;
  /**
   * Door display name from the entities record (`name`, e.g. "Intercom":
   * the HA friendly_name the owner confirmed at discovery, editable in
   * the console). Shown in the notification in place of the raw
   * `entityId`; falls back to `entityId` when empty/missing.
   */
  entityName?: string | null;
  /**
   * Language signal captured at request creation (the creating
   * browser's `lang` cookie / Accept-Language; see notify-i18n.ts).
   * Unsupported/missing resolves to the default locale ("en").
   */
  lang?: string | null;
  deviceLabel?: string | null;
  /** Per-access chosen "domain/service"; null = global config / default. */
  serviceOverride?: string | null;
  /**
   * Every per-access chosen "domain/service" target: the actionable
   * notification goes to EACH of them. Falls back to `serviceOverride`,
   * then to the global config/default, only when empty.
   */
  serviceOverrides?: string[] | null;
  /** Absolute console deep link base (external URL or request origin). */
  consoleUrl?: string | null;
  /**
   * Plaintext per-device approval tokens keyed by notify target
   * ("domain/service"). Each device's token is embedded ONLY in that
   * device's mobile_app notification (URI actions and body-tap URL,
   * both in the URL fragment); never sent to other devices'
   * notifications, returned by any API, or logged.
   */
  approvalTokensByService?: Record<string, string> | null;
  /** Effective public Giltza base URL the approval-page URI is built on. */
  approvalBaseUrl?: string | null;
}

/** Global fallback notify target as "domain/service" (config or default). */
export async function resolveDefaultNotifyTargetKey(): Promise<string> {
  const t = await resolveNotifyTarget();
  return `${t.domain}/${t.service}`;
}

/**
 * Pure payload builder for an approval-request notification.
 *
 * mobile_app targets get two buttons PLUS body-tap URLs. Body tap:
 * `data.url` for iOS and `data.clickAction` for Android BOTH always
 * point at the SAME approval page (Companion "Opening a URL" docs
 * accept full external https URLs; each platform ignores the other's
 * field, so both coexist harmlessly). Without them a plain tap on the
 * notification body falls back to the Companion default (opening the
 * HA app). The body URL carries the device's fragment token but NO
 * `intent`, so a body tap is a neutral view of the page.
 *
 * Buttons: Android requires `action: "URI"` + `uri`; on iOS an
 * external page in the default browser uses `action: "OPEN"` + `uri`
 * (`activationMode: "foreground"` is auto-set with a `uri`; we also
 * send it explicitly) — on iOS `URI` is not the documented way to
 * launch the default browser. The OS is not
 * known per target and duplicating buttons per platform would double
 * the visible buttons (and exceed Android's 3-action limit), so
 * `isIosMobileAppNotifyTarget` picks the action id from the service
 * NAME (iphone/ipad/ios tokens): iOS-detected targets get `OPEN`,
 * every other target keeps `URI` — an Android device with an
 * unrecognisable name therefore keeps correct Android behaviour,
 * while an iOS device renamed without those tokens would keep `URI`
 * on its buttons (its body tap still opens the page via `data.url`).
 * Both buttons open the SAME approval page (`/approval/<id>#token=…`);
 * the fragment `intent` only pre-highlights a button — nothing
 * executes until the approver confirms on the page, so link scanners,
 * prefetch and accidental taps cannot open a door. Tag stays the
 * request id for per-device dedupe/replacement.
 *
 * Other targets (e.g. persistent_notification) get title/message only —
 * they cannot render buttons, so no token-bearing URL is sent to them;
 * they rely on the console Opening requests screen instead.
 *
 * Text is localized via notifyT (web catalogs) in `info.lang` and the
 * door is shown by its entities-record display name (`entityName`,
 * falling back to `entityId`). Giltza POSTs this final title/message
 * straight to the HA notify service — there is no HA-side automation
 * template rendering it, so this builder is the only place the
 * wording lives.
 */
export function buildApprovalNotifyPayload(
  info: ApprovalNotifyInfo,
  target: { domain: string; service: string },
): NotifyPayload {
  const who = info.guestName ? `${info.guestName} (${info.slug})` : info.slug;
  const device = info.deviceLabel ? ` · ${info.deviceLabel}` : "";
  const mobile = isMobileAppNotifyTarget(target);
  // Title/body/buttons are localized through the web catalogs
  // (notify-i18n.ts) in the language captured at request creation;
  // the door is named by its Giltza display name, never the raw
  // entity_id when a name exists. Neither field adds IP/geo/secrets:
  // the payload content is otherwise exactly as before.
  const lang = resolveNotifyLang(info.lang);
  const door = info.entityName?.trim() ? info.entityName.trim() : info.entityId;
  let message = notifyT(lang, "notify.approval.message", { door, id: info.requestId, device, who });
  if (!mobile && info.consoleUrl) {
    const base = info.consoleUrl.replace(/\/+$/, "");
    message += ` · ${notifyT(lang, "notify.approval.consoleHint", { url: `${base}/#seguridad`, id: info.requestId })}`;
  }
  const payload: NotifyPayload = {
    title: notifyT(lang, "notify.approval.title"),
    message,
  };
  if (mobile) {
    const base = (info.approvalBaseUrl ?? info.consoleUrl ?? "").replace(/\/+$/, "");
    const token = info.approvalTokensByService?.[`${target.domain}/${target.service}`] ?? "";
    payload.data = { tag: String(info.requestId) };
    if (base && token) {
      const page = `${base}/approval/${info.requestId}`;
      const device = encodeURIComponent(`${target.domain}/${target.service}`);
      // Body tap: iOS reads `url`, Android reads `clickAction`; each
      // platform ignores the other's field, so always send both.
      const bodyUrl = `${page}#token=${encodeURIComponent(token)}&device=${device}`;
      payload.data.url = bodyUrl;
      payload.data.clickAction = bodyUrl;
      // Buttons: OPEN for iOS-detected targets (external page in the
      // default browser), URI otherwise (Android requires it). See
      // isIosMobileAppNotifyTarget for the name heuristic + limitation.
      const buttonAction = isIosMobileAppNotifyTarget(target) ? "OPEN" : "URI";
      payload.data.actions = [
        {
          action: buttonAction,
          title: notifyT(lang, "notify.approval.approve"),
          uri: `${page}#token=${encodeURIComponent(token)}&intent=approve&device=${device}`,
          activationMode: "foreground",
        },
        {
          action: buttonAction,
          title: notifyT(lang, "notify.approval.deny"),
          uri: `${page}#token=${encodeURIComponent(token)}&intent=deny&device=${device}`,
          activationMode: "foreground",
          destructive: true,
        },
      ];
    }
  }
  return payload;
}

async function resolveApprovalNotifyTargets(
  info: ApprovalNotifyInfo,
): Promise<Array<{ domain: string; service: string }>> {
  const chosenList = parseStoredApprovalNotifyServices(info.serviceOverrides ?? null);
  if (chosenList.length > 0) {
    return chosenList.map((key) => parseNotifyTargetString(key)!).filter(Boolean);
  }
  const chosen = parseNotifyTargetString(info.serviceOverride);
  if (chosen) return [chosen];
  return [await resolveNotifyTarget()];
}

/**
 * Notify a new approval request to EVERY chosen target (fan-out).
 * Target resolution: the per-access chosen list (`serviceOverrides`, or
 * the legacy singular `serviceOverride`), else the single global
 * notify_domain/notify_service config / persistent_notification default.
 *
 * Deduped per request id AND per target (`open-request:<id>:<domain>/<service>`),
 * so the in-process dedupe never suppresses distinct devices, while a
 * repeat notification attempt for the same request+device inside the
 * window still sends nothing. Sends run in parallel and are best-effort
 * per target: one unreachable device never blocks the others or the
 * request creation. Returns true when at least one target accepted.
 * Never throws. The tag is unchanged per device; each device's URI
 * actions carry that device's OWN approval token (per-target storage,
 * first decision wins across devices).
 */
export async function notifyApprovalRequest(info: ApprovalNotifyInfo): Promise<boolean> {
  try {
    const targets = await resolveApprovalNotifyTargets(info);
    const now = Date.now();
    const pending: Array<{ domain: string; service: string }> = [];
    for (const target of targets) {
      const dedupeKey = `open-request:${info.requestId}:${target.domain}/${target.service}`;
      const last = recentByKey.get(dedupeKey);
      if (last !== undefined && now - last < NOTIFY_DEDUPE_WINDOW_MS) continue;
      recentByKey.set(dedupeKey, now); // record on attempt (anti-storm), per target
      pending.push(target);
    }
    if (pending.length === 0) return false;
    const { url, token } = await resolveHaConfig();
    if (!url || !token) return false;
    const results = await Promise.all(
      pending.map(async (target) => {
        try {
          const payload = buildApprovalNotifyPayload(info, target);
          return await notifyHaService(url, token, target.domain, target.service, payload, NOTIFY_TIMEOUT_MS);
        } catch {
          return false;
        }
      }),
    );
    return results.some(Boolean);
  } catch {
    return false;
  }
}

export interface FirstDeviceBindNotifyInfo {
  slug: string;
  /**
   * Guest display name, when the caller already has it (the bind endpoints
   * fetched the guest record). Threaded for display only; the slug-only
   * wording is kept when empty/missing.
   */
  guestName?: string | null;
  /**
   * Language signal captured from the binding browser's `lang` cookie /
   * Accept-Language (`resolveRequestNotifyLang`, notify-i18n.ts).
   * Unsupported/missing resolves to the default locale ("en").
   */
  lang?: string | null;
}

/**
 * Pure payload builder for the first-device-bind notification, localized
 * through the web catalogs (`notify.firstBind.*`) in `info.lang`. This
 * notification never named a door, so no entity name is involved; the
 * guest name is shown only when the caller supplied one.
 */
export function buildFirstDeviceBindNotifyPayload(info: FirstDeviceBindNotifyInfo): { title: string; message: string } {
  const lang = resolveNotifyLang(info.lang);
  const name = info.guestName?.trim() ? info.guestName.trim() : null;
  return {
    title: notifyT(lang, "notify.firstBind.title"),
    message: name
      ? notifyT(lang, "notify.firstBind.messageNamed", { name, slug: info.slug })
      : notifyT(lang, "notify.firstBind.message", { slug: info.slug }),
  };
}

/**
 * First device bound to a guest link (fires once: only on the 0->1 bind).
 * Accepts the legacy bare slug or the info struct threaded by the bind
 * endpoints (guest name + request language).
 */
export async function notifyFirstDeviceBind(
  slugOrInfo: string | FirstDeviceBindNotifyInfo,
): Promise<boolean> {
  const info: FirstDeviceBindNotifyInfo = typeof slugOrInfo === "string" ? { slug: slugOrInfo } : slugOrInfo;
  try {
    const payload = buildFirstDeviceBindNotifyPayload(info);
    return await notifyAdmin(payload.title, payload.message, `bind:${info.slug}`);
  } catch {
    return false;
  }
}

function parseDbDatetime(value: string): Date | null {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface ExpiringSoonNotifyInfo {
  guestName: string;
  slug: string;
  expiresAt: string;
  lang?: string | null;
}

/**
 * Pure payload builder for the expiring-soon notification, localized
 * through the web catalogs (`notify.expiringSoon.*`). This notification
 * never named a door (guest name + slug + expiry only), so no entity name
 * is involved.
 */
export function buildExpiringSoonNotifyPayload(info: ExpiringSoonNotifyInfo): { title: string; message: string } {
  const lang = resolveNotifyLang(info.lang);
  return {
    title: notifyT(lang, "notify.expiringSoon.title"),
    message: notifyT(lang, "notify.expiringSoon.message", {
      name: info.guestName,
      slug: info.slug,
      expiresAt: info.expiresAt,
    }),
  };
}

/**
 * B08 expiry-soon pass (called from the 60s cron). Warns once per guest per
 * expires_at value when expiry is within EXPIRY_SOON_WINDOW_MS; the marker
 * persists in config, so later passes (and restarts) stay silent. The
 * marker is written only after HA accepts the notification, so a transient
 * HA outage retries on the next pass instead of losing the warning.
 * Returns how many notifications were sent. Never throws.
 *
 * Language: the cron has NO incoming HTTP request and no language is stored
 * on guests/config, so there is no cookie/Accept-Language signal to read.
 * The notification therefore uses the system default locale via
 * `resolveNotifyLang(undefined)` ("en", the web i18n default) — never a
 * hardcoded language. No stored-language setting was invented for this.
 */
export async function notifyExpiringSoon(now: Date = new Date()): Promise<number> {
  let sent = 0;
  try {
    const guests = await listGuests();
    for (const g of guests) {
      if (!g.active || !g.expiresAt) continue;
      const exp = parseDbDatetime(g.expiresAt);
      if (!exp) continue;
      const ms = exp.getTime() - now.getTime();
      if (ms <= 0 || ms > EXPIRY_SOON_WINDOW_MS) continue;
      const markerKey = `notify_expiry_warned:${g.slug}`;
      let marker: string | null = null;
      try {
        marker = await getConfig(markerKey);
      } catch {}
      if (marker === g.expiresAt) continue;
      const payload = buildExpiringSoonNotifyPayload({
        guestName: g.name,
        slug: g.slug,
        expiresAt: g.expiresAt,
        lang: resolveNotifyLang(undefined),
      });
      const ok = await notifyAdmin(payload.title, payload.message, `expiry:${g.slug}:${g.expiresAt}`);
      if (ok) {
        sent++;
        try {
          await setConfig(markerKey, g.expiresAt);
        } catch {}
      }
    }
  } catch {
    /* notifications are best-effort by contract */
  }
  return sent;
}
