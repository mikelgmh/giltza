<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { formatExpiryLabel } from "../lib/expiry-label";
import { codedError, errorText } from "../lib/errors";
import { openOutcomeFromBody } from "../lib/open-outcome";
import { activateModalTrap, type ModalTrapHandle } from "../lib/focus-trap";
import { presentDevice, type DevicePresentation } from "../lib/device-presentation";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { NativeSelect } from "./ui/native-select";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { LANGUAGE_OPTIONS, type Lang } from "../lib/i18n";

const props = defineProps<{ slug: string }>();

const { t, lang, setLang } = useI18n();
const logoUrl = computed(() => apiUrl("/giltza.svg"));

interface GuestEntity {
  name: string;
  entity_id: string;
  // G07: la API pública de acceso los devuelve por entidad;
  // presentDevice consume `domain` sin derivarlo del entity_id.
  domain?: string | null;
  service?: string | null;
  state: string;
  maxUses?: number | null;
  uses?: number;
  remaining?: number | null;
  resetPolicy?: string | null;
}

interface GuestSchedule {
  mode: string;
  startDate?: string | null;
  startTime?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  days?: number[] | null;
}

interface AccessInfo {
  guestName: string;
  createdAt?: string;
  entities: GuestEntity[];
  expiresAt: string | null;
  expiresLabel: string;
  expiryPreset: string | null;
  schedule: GuestSchedule | null;
  valid: boolean;
  active: boolean;
  /** A06 server-derived status code (additive, optional for old servers). */
  accessStatus?: string | null;
  linkable: boolean;
  deviceRegistered: boolean;
  /** First-bind window (5 min from issuance) already expired while unbound. */
  bindExpired?: boolean;
  allowMultiDevice?: boolean;
  requirePasskey?: boolean;
  requirePasskeyToOpen?: boolean;
  requireApproval?: boolean;
  passkeyEnrolled?: boolean;
  passkeyCount?: number;
  /** Enrolled credential ids (passkey mode only; additive — older servers
   *  omit it, which the client treats as "no id is verifiably linked here"). */
  passkeyCredentialIds?: string[];
  needsPassword?: boolean;
  hasGeo?: boolean;
  geoRestricted?: boolean;
  geoRadiusM?: number | null;
}

const loading = ref(true);
const notFound = ref(false);
const loadError = ref("");
const loadRetryLeft = ref(0);
const retrying = ref(false);
let loadRetryTimer: number | undefined;
let effectiveSlug = "";
let accessInFlight: Promise<void> | null = null;
let lastAccessAt = 0;
let nextAutoRefreshAt = 0;
const info = ref<AccessInfo | null>(null);
const deviceKey = ref("");
const linking = ref(false);
const linkDone = ref(false);
/** Whether THIS browser has linked its passkey (enrolled or confirmed with
 *  the already-linked passkey). Gates the door cards in passkey mode: a
 *  fresh browser on another device sees the link card, not the doors.
 *  Persisted per slug in localStorage as the JSON list of credential ids
 *  linked on THIS browser (same key as the legacy bare "1" flag); the
 *  boolean is derived from that list intersecting the server-enrolled ids.
 *  Server-side every open still requires a real assertion — this is UX only. */
const passkeyLinkedHere = ref(false);
let localPasskeyCredentialIds: string[] = [];

function passkeyStorageKey(): string {
  return `giltza.passkey.${effectiveSlug}`;
}

/** Credential ids are base64url; ignore padding differences between the
 *  browser encoding and the server-stored form when comparing/storing. */
function normalizeCredentialId(id: string): string {
  return id.replace(/=+$/, "");
}

function cleanCredentialIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const cleaned = ids
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => normalizeCredentialId(v.trim()));
  return [...new Set(cleaned)];
}

/** Read the credential ids linked on this browser. The legacy bare "1"
 *  (or any non-JSON-array value) is untrusted: clear it and treat this
 *  browser as not linked, so the add-device/enroll card shows and the
 *  passkey re-links once via its existing credential assertion. */
function readLocalPasskeyCredentialIds(): string[] {
  try {
    const raw = localStorage.getItem(passkeyStorageKey());
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try { localStorage.removeItem(passkeyStorageKey()); } catch { /* nothing to clear */ }
      return [];
    }
    if (!Array.isArray(parsed)) {
      try { localStorage.removeItem(passkeyStorageKey()); } catch { /* nothing to clear */ }
      return [];
    }
    return cleanCredentialIds(parsed);
  } catch {
    return [];
  }
}

function persistLocalPasskeyCredentialIds(ids: string[]): void {
  const cleaned = cleanCredentialIds(ids);
  localPasskeyCredentialIds = cleaned;
  try {
    if (cleaned.length === 0) localStorage.removeItem(passkeyStorageKey());
    else localStorage.setItem(passkeyStorageKey(), JSON.stringify(cleaned));
  } catch {
    /* storage unavailable: link state lasts for this page only */
  }
}

/** Record that THIS browser just enrolled/confirmed `credentialId` (from
 *  the server registration response, or the rawId of the attestation/
 *  assertion this browser just produced). Without a concrete id there is
 *  nothing trustworthy to record, so the linked state is not set from
 *  payload booleans alone. */
function markPasskeyLinkedHere(credentialId?: string | null): void {
  const id = typeof credentialId === "string" ? normalizeCredentialId(credentialId.trim()) : "";
  if (!id) {
    if (localPasskeyCredentialIds.length > 0) passkeyLinkedHere.value = true;
    return;
  }
  const merged = cleanCredentialIds([...readLocalPasskeyCredentialIds(), ...localPasskeyCredentialIds, id]);
  persistLocalPasskeyCredentialIds(merged);
  passkeyLinkedHere.value = true;
}

function clearPasskeyLinkedHere(): void {
  passkeyLinkedHere.value = false;
  localPasskeyCredentialIds = [];
  try {
    localStorage.removeItem(passkeyStorageKey());
  } catch {
    /* storage unavailable: nothing to clear */
  }
}

/** Reconcile the persisted passkey-linked ids against a fresh access
 *  payload: linked here only while requirePasskey holds AND at least one
 *  locally stored credential id is still enrolled server-side (the
 *  payload's `passkeyCredentialIds`). Intersect and persist the cleaned
 *  list; clear storage when the intersection is empty (covers the old
 *  clear-on-not-enrolled case: no enrolled ids => empty intersection).
 *  Never set the flag from payload booleans alone — an enrolled-elsewhere
 *  credential, a missing ids field (older server), or a stale/legacy
 *  local value all fail closed to the enroll/add-device card. Runs on
 *  every successful access fetch (initial load, retry, silent refresh,
 *  post-link refetch). */
function reconcilePasskeyLinkedHere(payload: AccessInfo): void {
  if (!payload.requirePasskey) {
    clearPasskeyLinkedHere();
    return;
  }
  const enrolledIds = new Set(cleanCredentialIds(payload.passkeyCredentialIds));
  const localIds = cleanCredentialIds([...readLocalPasskeyCredentialIds(), ...localPasskeyCredentialIds]);
  const intersection = localIds.filter((id) => enrolledIds.has(id));
  if (intersection.length === 0) {
    clearPasskeyLinkedHere();
    return;
  }
  persistLocalPasskeyCredentialIds(intersection);
  passkeyLinkedHere.value = true;
}
const linkError = ref("");
const passwordInvalid = ref(false);
const multiPassword = ref("");
const showMultiPw = ref(false);
const opening = ref<Record<string, boolean>>({});
/** Per-entity result message, rendered inside that entity's card. */
const entityMessages = ref<Record<string, { text: string; kind: "ok" | "error" | "neutral" }>>({});

function setEntityMessage(entityId: string, text: string, kind: "ok" | "error" | "neutral"): void {
  entityMessages.value = { ...entityMessages.value, [entityId]: { text, kind } };
}

/** Approval mode: live pending request per entity (id + polling token). */
interface PendingOpenRequest { id: number; token: string; expiresAt: string }
const pendingRequests = ref<Record<string, PendingOpenRequest>>({});
const pendingPollTimers = ref<Record<string, number | undefined>>({});

function pendingStorageKey(entityId: string): string {
  return `giltza.openRequest.${effectiveSlug}.${entityId}`;
}
function persistPendingRequest(entityId: string, pending: PendingOpenRequest): void {
  pendingRequests.value = { ...pendingRequests.value, [entityId]: pending };
  try {
    localStorage.setItem(pendingStorageKey(entityId), JSON.stringify(pending));
  } catch { /* in-memory only */ }
}
function clearPendingRequest(entityId: string): void {
  const next = { ...pendingRequests.value };
  delete next[entityId];
  pendingRequests.value = next;
  window.clearTimeout(pendingPollTimers.value[entityId]);
  try {
    localStorage.removeItem(pendingStorageKey(entityId));
  } catch { /* storage unavailable */ }
}
function scheduledPendingRequest(entityId: string): PendingOpenRequest | null {
  try {
    const raw = localStorage.getItem(pendingStorageKey(entityId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingOpenRequest;
    return parsed && typeof parsed.id === "number" && typeof parsed.token === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function clearEntityMessage(entityId: string): void {
  if (!(entityId in entityMessages.value)) return;
  const next = { ...entityMessages.value };
  delete next[entityId];
  entityMessages.value = next;
}

function slugFromLocation(): string {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function getDeviceKey(slug: string): string {
  const storageKey = `giltza.device.${slug}`;
  try {
    let key = localStorage.getItem(storageKey);
    if (!key) {
      key = crypto.randomUUID();
      localStorage.setItem(storageKey, key);
    }
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

// ── WebAuthn passkeys (passkey-protected accesses) ──
// The credential replaces device binding entirely: enrollment creates it,
// and every open carries a fresh assertion. Hand-rolled JSON conversion
// (no @simplewebauthn/browser dependency); the server does all crypto
// verification and challenge bookkeeping.

function b64urlDecode(input: string): ArrayBuffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const paddedStr = padded.padEnd(Math.ceil(padded.length / 4) * 4, "=");
  const binary = atob(paddedStr);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer as ArrayBuffer;
}

function bufferToB64url(data: ArrayBuffer | Uint8Array): string {
  const bytes = new Uint8Array(data instanceof Uint8Array ? data.buffer : data, data instanceof Uint8Array ? data.byteOffset : 0, data.byteLength);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function credentialToJson(cred: any): any {
  if (cred && typeof cred.toJSON === "function") return cred.toJSON();
  const response: Record<string, string> = {
    clientDataJSON: bufferToB64url(cred.response.clientDataJSON),
  };
  if (cred.response.attestationObject) response.attestationObject = bufferToB64url(cred.response.attestationObject);
  if (cred.response.authenticatorData) response.authenticatorData = bufferToB64url(cred.response.authenticatorData);
  if (cred.response.signature) response.signature = bufferToB64url(cred.response.signature);
  if (cred.response.userHandle) response.userHandle = bufferToB64url(cred.response.userHandle);
  return {
    id: bufferToB64url(cred.rawId),
    type: cred.type,
    rawId: bufferToB64url(cred.rawId),
    response,
    clientExtensionResults: typeof cred.getClientExtensionResults === "function" ? cred.getClientExtensionResults() : {},
    authenticatorAttachment: cred.authenticatorAttachment ?? null,
  };
}

function passkeyCodedError(code: string): Error & { code: string } {
  const err = new Error(code) as Error & { code: string };
  err.code = code;
  return err;
}

/** Map browser DOMExceptions from a WebAuthn ceremony to stable error codes. */
function normalizePasskeyError(e: unknown): Error & { code?: string } {
  const err = e as Error & { code?: string };
  if (err?.code && err.code.startsWith("passkey_")) return err;
  const name = (e as { name?: string })?.name ?? "";
  let code = "passkey_invalid";
  if (name === "NotAllowedError" || name === "AbortError") code = "passkey_cancelled";
  else if (name === "NotSupportedError" || name === "InvalidStateError") code = "passkey_unsupported";
  else if (name === "SecurityError") code = "passkey_not_configured";
  const mapped = passkeyCodedError(code);
  mapped.message = err?.message || code;
  if (name) mapped.name = name;
  return mapped;
}

async function passkeyOptions(path: string, payload: Record<string, unknown>): Promise<any> {
  const res = await fetch(apiUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
  return res.json();
}

/** Enroll a new passkey for this access (first bind / multi-device add). */
async function createPasskeyAttestation(): Promise<any> {
  if (!window.PublicKeyCredential) throw passkeyCodedError("passkey_unsupported");
  const rawOptions = await passkeyOptions(
    `/api/giltza/guests/${encodeURIComponent(slug.value)}/webauthn/register-options`,
    {},
  );
  const publicKey = {
    ...rawOptions,
    challenge: b64urlDecode(rawOptions.challenge),
    user: { ...rawOptions.user, id: b64urlDecode(rawOptions.user.id) },
    excludeCredentials: (rawOptions.excludeCredentials ?? []).map((c: any) => ({
      ...c,
      id: b64urlDecode(c.id),
    })),
  };
  try {
    const cred = await navigator.credentials.create({ publicKey });
    if (!cred) throw passkeyCodedError("passkey_cancelled");
    return credentialToJson(cred);
  } catch (e) {
    throw normalizePasskeyError(e);
  }
}

async function postPasskeyRegistration(payload: Record<string, unknown>): Promise<string | null> {
  const res = await fetch(apiUrl(`/api/giltza/guests/${encodeURIComponent(slug.value)}/webauthn/register`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
  const body = (await res.json().catch(() => null)) as { credentialId?: unknown } | null;
  return typeof body?.credentialId === "string" && body.credentialId.trim() !== "" ? body.credentialId : null;
}

/** Linking-only tier (per-open verification off): the register endpoint
 *  also binds this browser's deviceKey under the same passkey authorization,
 *  so openings authorize with it and never prompt. */
function passkeyLinkDeviceKeyPayload(): Record<string, unknown> {
  return info.value?.requirePasskey && info.value?.requirePasskeyToOpen === false
    ? { deviceKey: deviceKey.value }
    : {};
}

/** First enrollment (inside the 5-minute link window). */
async function registerPasskey(): Promise<void> {
  const attestation = await createPasskeyAttestation();
  const credentialId =
    (await postPasskeyRegistration({ response: attestation, ...passkeyLinkDeviceKeyPayload() })) ??
    (typeof attestation?.id === "string" ? attestation.id : null) ??
    (typeof attestation?.rawId === "string" ? attestation.rawId : null);
  markPasskeyLinkedHere(credentialId);
}

/**
 * Additional-device linking: the already-linked passkey replaces the old
 * multi-device password as the linking proof. ONE assertion from the
 * existing passkey is the whole ceremony — no new passkey is created or
 * saved on this device (a synced passkey is already here; a device-bound
 * one simply isn't, and the assertion fails honestly). Per-open tier:
 * nothing to store server-side, the credential already exists. Linking-
 * only tier: the same assertion also binds this browser's deviceKey
 * server-side (assertion-only registration) so openings need no prompt.
 */
async function enrollAdditionalPasskey(): Promise<void> {
  const entityId = info.value?.entities?.[0]?.entity_id ?? "";
  if (!entityId) throw passkeyCodedError("passkey_invalid");
  const assertion = await authenticatePasskey(entityId);
  let credentialId: string | null =
    typeof assertion?.id === "string" ? assertion.id : typeof assertion?.rawId === "string" ? assertion.rawId : null;
  if (info.value?.requirePasskeyToOpen === false) {
    credentialId =
      (await postPasskeyRegistration({ assertion, entity_id: entityId, deviceKey: deviceKey.value })) ?? credentialId;
  }
  markPasskeyLinkedHere(credentialId);
}

/** Fresh assertion for one open (user verification required server-side). */
async function authenticatePasskey(entityId: string): Promise<any> {
  if (!window.PublicKeyCredential) throw passkeyCodedError("passkey_unsupported");
  const rawOptions = await passkeyOptions(
    `/api/giltza/guests/${encodeURIComponent(slug.value)}/webauthn/authentication-options`,
    { entity_id: entityId },
  );
  const publicKey = {
    ...rawOptions,
    challenge: b64urlDecode(rawOptions.challenge),
    allowCredentials: (rawOptions.allowCredentials ?? []).map((c: any) => ({
      ...c,
      id: b64urlDecode(c.id),
    })),
  };
  try {
    const cred = await navigator.credentials.get({ publicKey });
    if (!cred) throw passkeyCodedError("passkey_cancelled");
    return credentialToJson(cred);
  } catch (e) {
    throw normalizePasskeyError(e);
  }
}

const ACCESS_TIMEOUT_MS = 10_000;

/** Coalesce concurrent access loads: callers that arrive while a fetch is
 *  already in flight share that same request instead of stacking new ones
 *  (the endpoint is rate-limited to 30 req/min/IP). */
function fetchAccess(slug: string, key: string): Promise<void> {
  if (accessInFlight) return accessInFlight;
  accessInFlight = (async () => {
    lastAccessAt = Date.now();
    try {
      await fetchAccessOnce(slug, key);
    } finally {
      accessInFlight = null;
    }
  })();
  return accessInFlight;
}

async function fetchAccessOnce(slug: string, key: string): Promise<void> {
  // The device key travels in a header, never in the URL (server access logs
  // and browser history must not see it). The server still accepts the legacy
  // `?deviceKey=` query for older cached clients.
  // Client timeout ~10 s: a hung connection lands on the load-error card
  // (with Reintentar) instead of spinning forever.
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? window.setTimeout(() => ctrl.abort(), ACCESS_TIMEOUT_MS) : undefined;
  let res: Response;
  try {
    res = await fetch(apiUrl(`/api/giltza/guests/${encodeURIComponent(slug)}/access`), {
      headers: { "X-Device-Key": key },
      signal: ctrl?.signal,
    });
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
  if (res.status === 404) {
    notFound.value = true;
    return;
  }
  if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
  info.value = (await res.json()) as AccessInfo;
  reconcilePasskeyLinkedHere(info.value);
  // A successful (re)load clears the not-found and load-error states.
  notFound.value = false;
  loadError.value = "";
  loadRetryLeft.value = 0;
  window.clearInterval(loadRetryTimer);
  loadRetryTimer = undefined;
}

const localizedExpiryLabel = computed(() =>
  info.value
    ? formatExpiryLabel(
        info.value.expiryPreset ?? null,
        info.value.expiresAt,
        info.value.schedule,
        lang.value,
        info.value.expiresLabel,
      )
    : "",
);

/** expiresAt is app-generated in LOCAL wall time; createdAt is a DB timestamp in UTC. */
function parseLocalDb(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}
function parseUtcDb(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
function guestLocale(): string {
  const map: Record<string, string> = { es: "es-ES", en: "en-US", pt: "pt-PT", it: "it-IT", fr: "fr-FR", de: "de-DE", eu: "eu-ES", zh: "zh-CN", ja: "ja-JP" };
  return map[lang.value] ?? "en-US";
}
const invitationEndsText = computed(() => {
  const exp = info.value?.expiresAt ? parseLocalDb(info.value.expiresAt) : null;
  if (!exp) return localizedExpiryLabel.value;
  const date = exp.toLocaleDateString(guestLocale(), { weekday: "long", day: "numeric", month: "long" });
  return /[T ]\d{2}:\d{2}/.test(info.value!.expiresAt ?? "")
    ? `${date}, ${exp.toLocaleTimeString(guestLocale(), { hour: "2-digit", minute: "2-digit" })}`
    : date;
});
const invitationProgress = computed(() => {
  const end = info.value?.expiresAt ? parseLocalDb(info.value.expiresAt) : null;
  const start = parseUtcDb(info.value?.createdAt ?? "");
  if (!end || !start || end.getTime() <= start.getTime()) return null;
  return Math.max(0, Math.min(100, ((end.getTime() - Date.now()) / (end.getTime() - start.getTime())) * 100));
});
const invitationDaysText = computed(() => {
  const end = info.value?.expiresAt ? parseLocalDb(info.value.expiresAt) : null;
  if (!end) return t("g.invitation.noEnd");
  const ms = end.getTime() - Date.now();
  if (ms <= 0) return t("g.invitation.expired");
  const days = Math.ceil(ms / 86_400_000);
  if (days >= 2) return t("g.invitation.daysLeft", { n: days });
  if (days === 1) return t("g.invitation.daysLeftOne");
  return t("g.invitation.hoursLeft", { n: Math.max(1, Math.ceil(ms / 3_600_000)) });
});
const scheduleSummaryText = computed(() => {
  const s = info.value?.schedule;
  if (!s) return null;
  const time = s.startTime && s.endTime ? `${s.startTime.slice(0, 5)}–${s.endTime.slice(0, 5)}` : "";
  if (s.mode === "once") {
    const f = (v?: string | null) => {
      const d = v ? parseLocalDb(v.length === 10 ? `${v}T12:00` : v) : null;
      return d ? d.toLocaleDateString(guestLocale(), { day: "numeric", month: "short" }) : (v ?? "");
    };
    return `${f(s.startDate)} ${s.startTime?.slice(0, 5) ?? ""} – ${f(s.endDate)} ${s.endTime?.slice(0, 5) ?? ""}`.trim();
  }
  if (s.mode === "daily") return `${t("g.invitation.daily")} ${time}`.trim();
  const days = (s.days ?? []).map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(guestLocale(), { weekday: "short" })).join(", ");
  return [days, time].filter(Boolean).join(" ");
});
function nextResetLabel(entity: GuestEntity): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (entity.resetPolicy === "daily") {
    d.setDate(d.getDate() + 1);
  } else {
    d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  }
  return d.toLocaleDateString(guestLocale(), { weekday: "long", day: "numeric", month: "long" });
}
function doorStatusText(entity: GuestEntity): string {
  if (sliderMode(entity.entity_id) === "opened") return t("g.door.openPass");
  if (isExhausted(entity)) return t("g.door.none");
  if (typeof entity.maxUses !== "number" || entity.remaining == null) return t("g.door.unlimited");
  return entity.remaining === 1 ? t("g.door.leftOne") : t("g.door.leftMany", { n: entity.remaining });
}

/** Per-entity unlock widget state: idle button → armed slider → opened/error
 *  pause. "sent" is the green success pause for an accepted-but-unverified
 *  order (B05 `accepted_unverified`): same celebratory animation as
 *  "opened", but the copy never claims the door is open. */
const sliderState = ref<Record<string, "idle" | "armed" | "opened" | "sent" | "error">>({});
const slideP = ref<Record<string, number>>({});
const sliding = ref<Record<string, boolean>>({});
const sliderTrack = ref<Record<string, HTMLElement | null>>({});
const openedTimer = ref<Record<string, number | undefined>>({});
const armTimers = ref<Record<string, number | undefined>>({});
const armButtonRefs = ref<Record<string, HTMLButtonElement | null>>({});
const sliderKnobRefs = ref<Record<string, HTMLElement | null>>({});

/** Armed sliders disarm after 8s idle; the timeout cancellation is
 *  announced through the per-entity live message (see cancelSlider). */
const ARM_TIMEOUT_MS = 8_000;

/** Distinct accessible name for each door's arm button: the visible action
 *  (or the cooldown wait) qualified with the door/entity name, so several
 *  doors never announce identically. */
function doorArmLabel(entity: GuestEntity): string {
  const action =
    openCooldownLeft.value > 0
      ? t("g.open.wait", { n: openCooldownLeft.value })
      : pendingRequests.value[entity.entity_id]
        ? t("g.request.waitShort")
        : info.value?.requireApproval
          ? t("g.requestAccess")
          : t(entityPres(entity).actionLabelKey);
  return `${action}: ${entity.name}`;
}

function focusRef(el: HTMLElement | null | undefined): void {
  try {
    el?.focus();
  } catch {
    /* element gone (state changed): nothing to focus. */
  }
}

/** Protected haptics: one short pulse only on a verified success, a
 *  double one only on failure — never before the outcome is known.
 *  Never allowed to break the gesture (unsupported / blocked contexts). */
function vibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    /* vibration unavailable: continue silently. */
  }
}

function clearArmTimer(entityId: string): void {
  window.clearTimeout(armTimers.value[entityId]);
}

function startArmTimer(entityId: string): void {
  clearArmTimer(entityId);
  armTimers.value[entityId] = window.setTimeout(() => {
    if (sliderMode(entityId) === "armed" && !opening.value[entityId] && !sliding.value[entityId]) {
      cancelSlider(entityId, "timeout");
    }
  }, ARM_TIMEOUT_MS);
}

/** Disarm a slider without actuating: back to idle, focus to the arm button.
 *  A timeout disarm (8s idle) also posts a neutral message to the entity's
 *  role=status live region so screen-reader users hear why it closed. */
function cancelSlider(entityId: string, reason?: "timeout"): void {
  if (opening.value[entityId]) return;
  // A pending approval request pins the knob at the far end: Escape and
  // the arm timeout must not disarm it back to the idle button.
  if (pendingRequests.value[entityId]) return;
  if (reason === "timeout") setEntityMessage(entityId, t("g.slideTimeout"), "neutral");
  clearArmTimer(entityId);
  sliding.value = { ...sliding.value, [entityId]: false };
  sliderState.value = { ...sliderState.value, [entityId]: "idle" };
  slideP.value = { ...slideP.value, [entityId]: 0 };
  nextTick(() => focusRef(armButtonRefs.value[entityId]));
}

type SliderMode = "idle" | "armed" | "opened" | "sent" | "error";

function sliderMode(entityId: string): SliderMode {
  return sliderState.value[entityId] ?? "idle";
}

/** Green success pause (reference animation: green track, white knob with
 *  check, header rings/swing, drain bar). Both verified ("opened") and
 *  accepted-unverified ("sent") orders get it — they differ only in copy,
 *  never in claiming more than the server reported. */
function isSuccessMode(entityId: string): boolean {
  const mode = sliderMode(entityId);
  return mode === "opened" || mode === "sent";
}

/** Error pause, red mirror of the green success pause: red track/knob/
 *  header/drain over the 2 s error state (see slideConfirmed). */
function isErrorMode(entityId: string): boolean {
  return sliderMode(entityId) === "error";
}

function findEntity(entityId: string): GuestEntity | undefined {
  return info.value?.entities.find((e) => e.entity_id === entityId);
}

function armSlider(entityId: string): void {
  if (openCooldownLeft.value > 0) return;
  if (pendingRequests.value[entityId]) return;
  const ent = findEntity(entityId);
  if (ent && isExhausted(ent)) return;
  window.clearTimeout(openedTimer.value[entityId]);
  clearEntityMessage(entityId);
  sliderState.value = { ...sliderState.value, [entityId]: "armed" };
  slideP.value = { ...slideP.value, [entityId]: 0 };
  startArmTimer(entityId);
  // Focus moves to the slider knob so keyboard/screen-reader users land on
  // the control they just armed; it stays there across slideP updates.
  nextTick(() => focusRef(sliderKnobRefs.value[entityId]));
}

function slideTravel(entityId: string): number {
  const track = sliderTrack.value[entityId];
  return track ? Math.max(0, track.clientWidth - 68) : 0;
}

function slidePercent(entityId: string): number {
  return Math.round((slideP.value[entityId] ?? 0) * 100);
}

function slideStart(entityId: string, e: PointerEvent): void {
  if (sliderMode(entityId) !== "armed" || !!opening.value[entityId] || !!pendingRequests.value[entityId]) return;
  startArmTimer(entityId);
  sliding.value = { ...sliding.value, [entityId]: true };
  try {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  } catch {
    /* no active pointer (synthetic event): continue without capture. */
  }
  const track = sliderTrack.value[entityId];
  track?.setAttribute("data-start-x", String(e.clientX));
  track?.setAttribute("data-start-p", String(slideP.value[entityId] ?? 0));
}

function slideMove(entityId: string, e: PointerEvent): void {
  if (!sliding.value[entityId] || !!opening.value[entityId]) return;
  const track = sliderTrack.value[entityId];
  const travel = slideTravel(entityId);
  if (travel <= 0) return;
  const startX = Number(track?.getAttribute("data-start-x") ?? "0");
  const startP = Number(track?.getAttribute("data-start-p") ?? "0");
  slideP.value = { ...slideP.value, [entityId]: Math.min(1, Math.max(0, startP + (e.clientX - startX) / travel)) };
  startArmTimer(entityId);
}

/** APG slider keyboard support: arrows step 10 %, PageUp/PageDown 25 %,
 *  Home/End jump to the ends. Reaching the same 90 % threshold as the touch
 *  gesture confirms the slide. */
function slideKeydown(entityId: string, e: KeyboardEvent): void {
  if (sliderMode(entityId) !== "armed" || !!opening.value[entityId] || !!pendingRequests.value[entityId]) return;
  let p = slideP.value[entityId] ?? 0;
  switch (e.key) {
    case "ArrowRight":
    case "ArrowUp":
      p = Math.min(1, p + 0.1);
      break;
    case "ArrowLeft":
    case "ArrowDown":
      p = Math.max(0, p - 0.1);
      break;
    case "PageUp":
      p = Math.min(1, p + 0.25);
      break;
    case "PageDown":
      p = Math.max(0, p - 0.25);
      break;
    case "Home":
      p = 0;
      break;
    case "End":
      p = 1;
      break;
    default:
      return;
  }
  e.preventDefault();
  startArmTimer(entityId);
  slideP.value = { ...slideP.value, [entityId]: p };
  if (p >= 0.9) void slideConfirmed(entityId);
}

async function slideEnd(entityId: string): Promise<void> {
  if (!sliding.value[entityId]) return;
  sliding.value = { ...sliding.value, [entityId]: false };
  if (!!opening.value[entityId]) return;
  if ((slideP.value[entityId] ?? 0) >= 0.9) {
    await slideConfirmed(entityId);
  } else {
    slideP.value = { ...slideP.value, [entityId]: 0 };
  }
}

async function slideConfirmed(entityId: string): Promise<void> {
  clearArmTimer(entityId);
  slideP.value = { ...slideP.value, [entityId]: 1 };
  const result = await unlock(entityId);
  window.clearTimeout(openedTimer.value[entityId]);
  if (result === "pending") {
    // Approval mode: the request is pending; polling continues in the
    // background and paints the outcome when the admin decides. The knob
    // stays pinned at the far end (armed at 100%, hourglass) as the one
    // pending control — it does not fall back to the idle arm button.
    sliderState.value = { ...sliderState.value, [entityId]: "armed" };
    slideP.value = { ...slideP.value, [entityId]: 1 };
  } else if (result === "confirmed" || result === "sent") {
    // El haptic sigue siendo solo para el éxito verificado; la pausa verde
    // de 5 s es para ambos éxitos (confirmado y orden aceptada), como en
    // el diseño de referencia. La copia honesta la pone la plantilla:
    // "opened" dice abierta / «Ya puedes pasar»; "sent" solo «Orden enviada».
    if (result === "confirmed") vibrate(25);
    sliderState.value = { ...sliderState.value, [entityId]: result === "confirmed" ? "opened" : "sent" };
    openedTimer.value[entityId] = window.setTimeout(() => {
      const knobEl = sliderKnobRefs.value[entityId];
      const hadFocus = !!knobEl && document.activeElement === knobEl;
      sliderState.value = { ...sliderState.value, [entityId]: "idle" };
      slideP.value = { ...slideP.value, [entityId]: 0 };
      if (hadFocus) nextTick(() => focusRef(armButtonRefs.value[entityId]));
    }, 5000);
    nextTick(() => focusRef(sliderKnobRefs.value[entityId]));
  } else if (result === false) {
    vibrate([40, 80, 40]);
    sliderState.value = { ...sliderState.value, [entityId]: "error" };
    openedTimer.value[entityId] = window.setTimeout(() => {
      const knobEl = sliderKnobRefs.value[entityId];
      const hadFocus = !!knobEl && document.activeElement === knobEl;
      sliderState.value = { ...sliderState.value, [entityId]: "idle" };
      slideP.value = { ...slideP.value, [entityId]: 0 };
      if (hadFocus) nextTick(() => focusRef(armButtonRefs.value[entityId]));
    }, 2000);
    nextTick(() => focusRef(sliderKnobRefs.value[entityId]));
  }
}

/** Tras un 429 al cargar, deshabilita Reintentar con cuenta atrás
 *  (respeta el `retryAfter` del servidor). */
function startLoadRetryCooldown(seconds: number): void {
  window.clearInterval(loadRetryTimer);
  loadRetryLeft.value = Math.max(1, Math.min(600, Math.ceil(seconds)));
  loadRetryTimer = window.setInterval(() => {
    loadRetryLeft.value -= 1;
    if (loadRetryLeft.value <= 0) {
      window.clearInterval(loadRetryTimer);
      loadRetryTimer = undefined;
      loadRetryLeft.value = 0;
    }
  }, 1000);
}

/** Initial (or retry) load. A real 404 keeps the not-found card; network
 *  failures, timeouts, 429 and 5xx land on the load-error card instead —
 *  never on "invalid link". */
async function loadInitial(): Promise<void> {
  try {
    await fetchAccess(effectiveSlug, deviceKey.value);
    if (!notFound.value && info.value?.hasGeo) void requestGeo();
    resumePendingRequests();
  } catch (e) {
    notFound.value = false;
    const err = e as (Error & { code?: string; retryAfter?: number }) | null;
    loadError.value = err?.code ? errorText(e, t) : t("g.loadError.body");
    if (err?.retryAfter) startLoadRetryCooldown(err.retryAfter);
  } finally {
    loading.value = false;
    retrying.value = false;
  }
}

async function retryLoad(): Promise<void> {
  if (retrying.value || loadRetryLeft.value > 0) return;
  retrying.value = true;
  loadError.value = "";
  await loadInitial();
}

/** Refetch when the guest comes back to the page (tab visible again, window
 *  focused, connection back online) so revocations/expiry/limits show up
 *  without a manual reload. Throttled to ≥10 s between automatic fetches,
 *  coalesced with any request already in flight, and paused while hidden
 *  or while a slider is armed/opening. A 429 pushes the next automatic
 *  refresh out by the server's `retryAfter`. No fixed-interval polling:
 *  the access endpoint allows only 30 req/min/IP. */
const AUTO_REFRESH_THROTTLE_MS = 10_000;

function sliderBusy(): boolean {
  return (
    // A pending approval knob is armed at the far end but inert: it must
    // not pause the silent access refresh (the request poll owns it).
    Object.entries(sliderState.value).some(([id, s]) => s === "armed" && !pendingRequests.value[id]) ||
    Object.values(opening.value).some(Boolean)
  );
}

async function refreshSilent(): Promise<void> {
  try {
    await fetchAccess(effectiveSlug, deviceKey.value);
  } catch (e) {
    const ra = (e as { retryAfter?: number })?.retryAfter;
    if (ra) nextAutoRefreshAt = Date.now() + ra * 1000;
    /* keep the current info on screen: background refresh is best-effort. */
  }
}

function maybeAutoRefresh(): void {
  if (loading.value || retrying.value) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (sliderBusy()) return;
  const now = Date.now();
  if (now - lastAccessAt < AUTO_REFRESH_THROTTLE_MS) return;
  if (now < nextAutoRefreshAt) return;
  void refreshSilent();
}

function onVisibilityChange(): void {
  if (document.visibilityState === "visible") maybeAutoRefresh();
}

onMounted(async () => {
  effectiveSlug = props.slug || slugFromLocation();
  deviceKey.value = getDeviceKey(effectiveSlug);
  // Legacy bare "1" (or any malformed value) is cleared by the reader and
  // treated as not linked; the first access payload then reconciles the
  // surviving ids against the server-enrolled list.
  localPasskeyCredentialIds = readLocalPasskeyCredentialIds();
  passkeyLinkedHere.value = localPasskeyCredentialIds.length > 0;
  try {
    installDismissed.value = localStorage.getItem(`giltza.pwa.dismissed.${effectiveSlug}`) === "1";
  } catch {
    installDismissed.value = false;
  }
  window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", maybeAutoRefresh);
  window.addEventListener("online", maybeAutoRefresh);
  // PWA (P01): register the network-passthrough service worker (it never
  // caches /api/giltza/*). Best-effort: unavailable on insecure contexts.
  try {
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register(apiUrl("/sw.js")).catch(() => {});
    }
  } catch {
    /* service workers unavailable: the guest page works without them. */
  }
  await loadInitial();
});

const slug = computed(() => props.slug || "");
type GuestAccessStatus = "vigente" | "programado" | "fuera_de_horario" | "caducado" | "revocado";

/** A06: server-derived status code when the access payload carries it;
 *  defensive fallback to the legacy active/valid derivation when absent
 *  (active+invalid still shows the expired card, exactly as before). This
 *  only chooses which explanatory card renders — no access rule changes;
 *  the server re-verifies on every open regardless. */
const effectiveAccessStatus = computed<GuestAccessStatus | null>(() => {
  if (info.value === null) return null;
  const s = info.value.accessStatus;
  if (s === "vigente" || s === "programado" || s === "fuera_de_horario" || s === "caducado" || s === "revocado") {
    return s;
  }
  if (!info.value.active) return "revocado";
  return info.value.valid ? "vigente" : "caducado";
});
const statusBase = computed(() => !loading.value && !notFound.value && info.value !== null);
const showRevoked = computed(() => statusBase.value && effectiveAccessStatus.value === "revocado");
const showExpired = computed(() => statusBase.value && effectiveAccessStatus.value === "caducado");
const showScheduled = computed(() => statusBase.value && effectiveAccessStatus.value === "programado");
const showOutsideSchedule = computed(() => statusBase.value && effectiveAccessStatus.value === "fuera_de_horario");
const showContent = computed(() => statusBase.value && effectiveAccessStatus.value === "vigente");
/** Single "linked on this device/browser" gate shared by the door cards,
 *  the trust footer and the passkey link/enroll cards, so the three can
 *  never disagree (doors + linked footer next to a link card). Non-passkey
 *  accesses: the server-bound deviceKey. Passkey accesses: linked this
 *  session (linkDone), or passkeyLinkedHere (the local credential ids
 *  intersected with the server-enrolled ids), or — linking-only tier
 *  only — deviceRegistered: that deviceKey binding is created server-side
 *  only under passkey authorization and it is what authorizes openings
 *  there. In the per-open tier deviceRegistered alone (e.g. a device bound
 *  before passkey mode was enabled) must NOT count: openings ignore the
 *  deviceKey entirely and require an assertion. */
const linkedHere = computed(() => {
  if (!info.value) return linkDone.value;
  if (info.value.requirePasskey) {
    return (
      linkDone.value ||
      passkeyLinkedHere.value ||
      (info.value.requirePasskeyToOpen === false && info.value.deviceRegistered)
    );
  }
  return info.value.deviceRegistered || linkDone.value;
});
const showLinkWarning = computed(
  () =>
    showContent.value &&
    info.value!.linkable &&
    !info.value!.deviceRegistered &&
    !linkDone.value &&
    !info.value!.needsPassword &&
    !info.value!.requirePasskey,
);
/** Passkey access with no credential enrolled yet: the enroll card replaces
 *  the device-link card (the passkey IS the binding). */
const showPasskeyEnroll = computed(
  () =>
    showContent.value &&
    Boolean(info.value!.requirePasskey) &&
    !info.value!.passkeyEnrolled &&
    !linkedHere.value &&
    !linkDone.value &&
    !info.value!.bindExpired,
);
const showMultiLink = computed(
  () =>
    showContent.value &&
    info.value!.linkable &&
    !info.value!.deviceRegistered &&
    !linkDone.value &&
    Boolean(info.value!.needsPassword),
);
/** Passkey access enrolled elsewhere but NOT linked on this browser yet:
 *  show the link card (confirm with the already-linked passkey) instead of
 *  the doors. Doors appear once linked here (see showEntities). */
const showPasskeyMissingHere = computed(
  () =>
    showContent.value &&
    Boolean(info.value!.requirePasskey) &&
    Boolean(info.value!.passkeyEnrolled) &&
    !passkeyLinkedHere.value &&
    !linkedHere.value &&
    !linkDone.value,
);
const showTaken = computed(
  () =>
    showContent.value &&
    !info.value!.linkable &&
    !info.value!.deviceRegistered &&
    !linkDone.value &&
    !info.value!.bindExpired &&
    !info.value!.requirePasskey,
);
const showBindExpired = computed(
  () => showContent.value && Boolean(info.value?.bindExpired) && !info.value!.deviceRegistered && !linkDone.value,
);

/** «Invitado tomado» escape hatch: a ready-to-send message asking the admin
 *  to unlink this link so it can be linked again on this device/browser.
 *  Copies with the async clipboard API, falls back to a textarea copy, and
 *  if that also fails the message stays visible for manual copying. */
const takenCopied = ref(false);
const takenCopyFallback = ref(false);
const takenAdminMessage = computed(() => t("g.taken.adminMsg", { name: info.value?.guestName ?? "" }));

async function copyTakenMessage(): Promise<void> {
  const text = takenAdminMessage.value;
  let ok = false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    /* fall through to the textarea fallback */
  }
  if (!ok) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      ta.remove();
    } catch {
      ok = false;
    }
  }
  takenCopied.value = ok;
  takenCopyFallback.value = !ok;
}

async function linkDevice(password?: string) {
  if (linkCooldownLeft.value > 0) return;
  linking.value = true;
  linkError.value = "";
  passwordInvalid.value = false;
  try {
    // Passkey access: enrolling the credential replaces the device bind.
    // On a browser not yet linked here, the already-linked passkey must
    // re-prove itself first — it replaces the multi-device password.
    if (info.value?.requirePasskey) {
      if (info.value?.passkeyEnrolled && !passkeyLinkedHere.value) {
        await enrollAdditionalPasskey();
      } else {
        await registerPasskey();
      }
      linkDone.value = true;
      multiPassword.value = "";
      showMultiPw.value = false;
      await fetchAccess(slug.value, deviceKey.value);
      return;
    }
    const res = await fetch(apiUrl(`/api/giltza/guests/${encodeURIComponent(slug.value)}/devices`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey: deviceKey.value, ...(password ? { password } : {}) }),
    });
    if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`, res.status);
    linkDone.value = true;
    multiPassword.value = "";
    showMultiPw.value = false;
    await fetchAccess(slug.value, deviceKey.value);
  } catch (e) {
    const err = e as Error & { code?: string; retryAfter?: number };
    const code = err?.code;
    if (code === "device_already_registered" || code === "bind_window_expired") {
      // Lost the race / window expired: refresh to the matching state.
      linkError.value = "";
      await fetchAccess(slug.value, deviceKey.value);
    } else {
      if (code === "rate_limited") startLinkCooldown(err.retryAfter ?? 60);
      if (code === "invalid_password" || code === "password_required") passwordInvalid.value = true;
      linkError.value =
        code === "passkey_cancelled" &&
        Boolean(info.value?.requirePasskey && info.value?.passkeyEnrolled && !passkeyLinkedHere.value)
          ? t("g.passkey.needExisting")
          : code === "invalid_password" || code === "password_required"
            ? t("g.multi.fail", { error: errorText(e, t) })
            : t("g.unlinked.fail", { error: errorText(e, t) });
    }
  } finally {
    linking.value = false;
  }
}

/** Tras un 429, deshabilita los botones de vincular con cuenta atrás. */
const linkCooldownLeft = ref(0);
let linkCooldownTimer: number | undefined;
function startLinkCooldown(seconds: number): void {
  window.clearInterval(linkCooldownTimer);
  linkCooldownLeft.value = Math.max(1, Math.min(600, Math.ceil(seconds)));
  linkCooldownTimer = window.setInterval(() => {
    linkCooldownLeft.value -= 1;
    if (linkCooldownLeft.value <= 0) {
      window.clearInterval(linkCooldownTimer);
      linkCooldownTimer = undefined;
      linkCooldownLeft.value = 0;
    }
  }, 1000);
}

/** Tras un 429 al abrir, deshabilita la apertura con cuenta atrás. El
 *  límite es por IP/invitado, así que basta un solo contador global. */
const openCooldownLeft = ref(0);
let openCooldownTimer: number | undefined;
function startOpenCooldown(seconds: number): void {
  window.clearInterval(openCooldownTimer);
  openCooldownLeft.value = Math.max(1, Math.min(600, Math.ceil(seconds)));
  // Un slider a medio arrastrar quedaría muerto durante el cooldown.
  sliderState.value = Object.fromEntries(
    Object.keys(sliderState.value).map((k) => [k, "idle" as const]),
  );
  Object.keys(armTimers.value).forEach((k) => clearArmTimer(k));
  slideP.value = {};
  openCooldownTimer = window.setInterval(() => {
    openCooldownLeft.value -= 1;
    if (openCooldownLeft.value <= 0) {
      window.clearInterval(openCooldownTimer);
      openCooldownTimer = undefined;
      openCooldownLeft.value = 0;
    }
  }, 1000);
}
onBeforeUnmount(() => {
  window.clearInterval(linkCooldownTimer);
  window.clearInterval(openCooldownTimer);
  window.clearInterval(loadRetryTimer);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("focus", maybeAutoRefresh);
  window.removeEventListener("online", maybeAutoRefresh);
  Object.values(openedTimer.value).forEach((timer) => window.clearTimeout(timer));
  Object.values(pendingPollTimers.value).forEach((timer) => window.clearTimeout(timer));
  Object.values(armTimers.value).forEach((timer) => window.clearTimeout(timer));
  geoTrap?.release();
  geoTrap = null;
  geoAccuracyTrap?.release();
  geoAccuracyTrap = null;
  window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
});

function getPosition(timeoutMs = 20000): Promise<{ lat: number; lng: number; accuracy: number | null }> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("no geolocation"));
      return;
    }
    const timer = window.setTimeout(() => reject(new Error("timeout")), timeoutMs + 1000);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        window.clearTimeout(timer);
        const accuracy =
          typeof pos.coords.accuracy === "number" && Number.isFinite(pos.coords.accuracy)
            ? pos.coords.accuracy
            : null;
        resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy });
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 },
    );
  });
}

/** Ubicación pedida al cargar la página (no al abrir): el botón de
 *  apertura queda deshabilitado hasta tener permiso. */
const geoStatus = ref<"idle" | "loading" | "granted" | "denied">("idle");
const geoCoords = ref<{ lat: number; lng: number; accuracy: number | null } | null>(null);
/** Por qué falló: 'insecure' (sin HTTPS no hay prompt), 1 = bloqueado en el
 *  sitio/navegador, 2 = no disponible, 3 = timeout. */
const geoDeniedReason = ref<"insecure" | 1 | 2 | 3 | "error" | null>(null);

/** Texto del aviso geo en una sola cadena (el condensado de
 *  whitespace de Vue se come el espacio entre interpolaciones). */
const geoBannerText = computed(() => {
  if (!info.value) return "";
  let s = t("g.geo.notice", { n: info.value.geoRadiusM ?? 100 });
  if (geoStatus.value === "granted") {
    s += " " + t("g.geo.granted");
  } else if (geoStatus.value === "denied") {
    s +=
      " " +
      (geoDeniedReason.value === "insecure"
        ? t("g.geo.insecure")
        : isIOSDevice.value
          ? t("g.geo.iosOff")
          : geoDeniedReason.value === 1
            ? t("g.geo.blocked")
            : geoDeniedReason.value === 3
              ? t("g.geo.timeout")
              : t("g.geo.denied"));
  }
  return s;
});
/** iOS no muestra el prompt si Localización está desactivada para el
 *  navegador (Ajustes → Privacidad y seguridad → Localización): en ese
 *  caso hay que guiar al ajuste en vez del permiso del sitio. */
const isIOSDevice = computed(() => {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
});

/** P02 install prompt: captured `beforeinstallprompt` (Chromium) or manual
 *  iOS instructions. Shown ONLY after the first bind for this access
 *  (deviceRegistered/linkDone), never before; dismissal persists per slug;
 *  never shown when already installed (standalone display-mode). */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
const deferredInstallPrompt = ref<BeforeInstallPromptEvent | null>(null);
const installDismissed = ref(false);
const isStandaloneApp = computed(() => {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  return (navigator as { standalone?: boolean }).standalone === true;
});
const showInstallPrompt = computed(
  () =>
    (info.value?.deviceRegistered || linkDone.value) &&
    !installDismissed.value &&
    !isStandaloneApp.value &&
    (deferredInstallPrompt.value !== null || isIOSDevice.value),
);

function onBeforeInstallPrompt(e: Event): void {
  e.preventDefault();
  deferredInstallPrompt.value = e as BeforeInstallPromptEvent;
}

async function promptInstall(): Promise<void> {
  const ev = deferredInstallPrompt.value;
  if (!ev) return;
  deferredInstallPrompt.value = null;
  try {
    await ev.prompt();
    await ev.userChoice;
  } catch {
    /* the prompt is gone (already shown/dismissed natively): banner hides. */
  }
}

function dismissInstallPrompt(): void {
  installDismissed.value = true;
  try {
    localStorage.setItem(`giltza.pwa.dismissed.${effectiveSlug}`, "1");
  } catch {
    /* storage unavailable: dismissal lasts for this page only. */
  }
}

function isSecureGeoContext(): boolean {
  if (typeof window === "undefined") return false;
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
}

async function requestGeo(): Promise<void> {
  if (!info.value?.hasGeo || geoStatus.value === "loading") return;
  if (!("geolocation" in navigator) || !isSecureGeoContext()) {
    // iOS/Safari ni muestra el prompt fuera de HTTPS: indicarlo directamente.
    geoCoords.value = null;
    geoDeniedReason.value = "insecure";
    geoStatus.value = "denied";
    return;
  }
  geoStatus.value = "loading";
  geoDeniedReason.value = null;
  try {
    geoCoords.value = await getPosition();
    geoStatus.value = "granted";
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    geoCoords.value = null;
    geoDeniedReason.value = code === 1 || code === 2 || code === 3 ? code : "error";
    geoStatus.value = "denied";
  }
}

/** Fallback confirmation heuristic, used only when the 200 response carries
 *  no B05 `verified`/`verification` fields (older server): HA states that
 *  look open for the domains derivable from the entity_id (the public
 *  access payload has no `domain` yet — that contract is G07). When the
 *  server fields are present they are the source of truth and this refetch
 *  check never overrides them. */
function isConfirmedOpenState(entityId: string, state: string | undefined): boolean {
  if (!state) return false;
  const domain = entityId.split(".")[0] ?? "";
  if (domain === "lock") return state === "unlocked";
  if (domain === "cover") return state === "open" || state === "opening";
  return false;
}

/** T18: guest open timeout (ms). The server's documented worst-case open
 *  budget is 37.5 s (HA action 30 s + prior-state fetch 2 s + verification
 *  2.5 s + admin notification 3 s — see OPEN_SERVER_BUDGET_MS in
 *  `@/shared/ha-client`, mirrored server-side as OPEN_CLIENT_TIMEOUT_MS).
 *  50 s keeps a slow-but-successful opening from looking like a failure. */
const OPEN_TIMEOUT_MS = 50_000;

/** Fresh Idempotency-Key for one tap attempt (never reused across taps). */
function newIdempotencyKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

/** Transport-level failure (timeout abort / network error): the request
 *  MAY have reached the server, so its outcome is unknown — the only safe
 *  retry is the automatic, same-key replay of this very attempt. */
function isTransportFailure(e: unknown): boolean {
  if ((e as { name?: string } | null)?.name === "AbortError") return true;
  return e instanceof TypeError;
}

/** Paint the success pause (shared by direct opens and approvals). */
function showOpenSuccessPause(entityId: string, kind: "confirmed" | "sent"): void {
  sliderState.value = { ...sliderState.value, [entityId]: kind === "confirmed" ? "opened" : "sent" };
  slideP.value = { ...slideP.value, [entityId]: 1 };
  window.clearTimeout(openedTimer.value[entityId]);
  openedTimer.value[entityId] = window.setTimeout(() => {
    const knobEl = sliderKnobRefs.value[entityId];
    const hadFocus = !!knobEl && document.activeElement === knobEl;
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideP.value = { ...slideP.value, [entityId]: 0 };
    if (hadFocus) nextTick(() => focusRef(armButtonRefs.value[entityId]));
  }, 5000);
}

const REQUEST_POLL_MS = 3000;

/** Request expiry as epoch ms. DB UTC text ("YYYY-MM-DD HH:MM:SS", naive =
 *  UTC) and ISO strings (with Z/offset) both parse; null when absent or
 *  unparseable. */
function requestExpiryMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  const ms = d.getTime();
  return Number.isNaN(ms) ? null : ms;
}

async function pollPendingRequest(entityId: string): Promise<void> {
  const pending = pendingRequests.value[entityId];
  if (!pending) return;
  let body: any = null;
  try {
    const res = await fetch(apiUrl(`/api/giltza/open-requests/${pending.id}`), {
      headers: { Authorization: `Bearer ${pending.token}` },
    });
    body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    // Transient failure: keep polling until the request deadline passes.
    const expMs = requestExpiryMs(pending.expiresAt);
    if (expMs !== null && Date.now() < expMs) {
      pendingPollTimers.value[entityId] = window.setTimeout(() => void pollPendingRequest(entityId), REQUEST_POLL_MS);
    } else {
      clearPendingRequest(entityId);
      setEntityMessage(entityId, t("g.request.expired"), "error");
      sliderState.value = { ...sliderState.value, [entityId]: "idle" };
      slideP.value = { ...slideP.value, [entityId]: 0 };
    }
    return;
  }
  const status = body?.status as string | undefined;
  const entityName = findEntity(entityId)?.name ?? entityId;
  if (status === "pending") {
    pendingPollTimers.value[entityId] = window.setTimeout(() => void pollPendingRequest(entityId), REQUEST_POLL_MS);
    return;
  }
  const result = (body?.result ?? null) as { success?: boolean; verified?: boolean } | null;
  // Approval is claimed on the server BEFORE the door actuation runs and
  // its result is stored, so a poll in that window observes `executing`
  // (derived guest-polling status) — or, from an older server, `approved`
  // with `result: null`. Both mean "execution in flight", NEVER a finished
  // request: keep the pending request (memory + localStorage), keep the
  // knob pinned and keep polling. Only a stored result ends polling as
  // success/failure. Boundary: this wait is bounded by the request
  // expiry — the first poll at/after `expiresAt` that still carries no
  // result ends terminally as expired instead of polling forever (a
  // result stored by then is honoured whenever a poll observes it).
  if (status === "executing" || (status === "approved" && result === null)) {
    const expMs = requestExpiryMs(body?.expiresAt ?? pending.expiresAt);
    if (expMs === null || Date.now() < expMs) {
      pendingPollTimers.value[entityId] = window.setTimeout(() => void pollPendingRequest(entityId), REQUEST_POLL_MS);
      return;
    }
    clearPendingRequest(entityId);
    setEntityMessage(entityId, t("g.request.expired"), "error");
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideP.value = { ...slideP.value, [entityId]: 0 };
    return;
  }
  clearPendingRequest(entityId);
  if (status === "approved") {
    try {
      await fetchAccess(slug.value, deviceKey.value);
    } catch { /* counter refresh is best-effort */ }
    if (result?.success && result?.verified) {
      if (result.verified) vibrate(25);
      setEntityMessage(entityId, t("g.opened", { name: entityName }), "ok");
      showOpenSuccessPause(entityId, "confirmed");
    } else if (result?.success) {
      setEntityMessage(entityId, t("g.openSent", { name: entityName }), "ok");
      showOpenSuccessPause(entityId, "sent");
    } else {
      setEntityMessage(entityId, t("g.request.failed"), "error");
      sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    }
  } else if (status === "denied") {
    setEntityMessage(entityId, t("g.request.denied"), "error");
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideP.value = { ...slideP.value, [entityId]: 0 };
  } else if (status === "cancelled") {
    setEntityMessage(entityId, t("g.request.cancelled"), "error");
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideP.value = { ...slideP.value, [entityId]: 0 };
  } else {
    setEntityMessage(entityId, t("g.request.expired"), "error");
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideP.value = { ...slideP.value, [entityId]: 0 };
  }
}

function startPendingPoll(entityId: string): void {
  window.clearTimeout(pendingPollTimers.value[entityId]);
  pendingPollTimers.value[entityId] = window.setTimeout(() => void pollPendingRequest(entityId), REQUEST_POLL_MS);
}

/** On (re)load: resume polling any request this browser created earlier. */
function resumePendingRequests(): void {
  if (!info.value?.requireApproval) return;
  for (const entity of info.value.entities) {
    const stored = scheduledPendingRequest(entity.entity_id);
    if (stored) {
      persistPendingRequest(entity.entity_id, stored);
      // Same pending end-state as a fresh creation: knob pinned at the
      // far end with the hourglass, never the idle arm button.
      sliderState.value = { ...sliderState.value, [entity.entity_id]: "armed" };
      slideP.value = { ...slideP.value, [entity.entity_id]: 1 };
      setEntityMessage(entity.entity_id, t("g.request.waiting"), "neutral");
      startPendingPoll(entity.entity_id);
    }
  }
}

async function postOpenAttempt(bodyJson: string, idempotencyKey: string): Promise<Response> {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? window.setTimeout(() => ctrl.abort(), OPEN_TIMEOUT_MS) : undefined;
  try {
    return await fetch(apiUrl("/api/giltza/open"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: bodyJson,
      signal: ctrl?.signal,
    });
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

/** Actuate one entity. Returns "confirmed" when the opening is verified —
 *  by the server's B05 `verified`/`verification` 200 fields when present
 *  (source of truth: `accepted_unverified` is never claimed as open), else
 *  by the post-open refetch showing that entity in an open state. Returns
 *  "sent" when HA accepted the order but it is not verified; false on
 *  failure. The outcome message is per-entity and names the door either way. */
async function unlock(entityId: string): Promise<"confirmed" | "sent" | "pending" | false> {
  if (openCooldownLeft.value > 0) return false;
  opening.value = { ...opening.value, [entityId]: true };
  clearEntityMessage(entityId);
  const entityName = findEntity(entityId)?.name ?? entityId;
  let rateRetryAfter: number | undefined;
  try {
    // Geofencing: la ubicación se pide al cargar (requestGeo); al abrir se
    // intenta además una lectura fresca (10 s) y se reutilizan las coords
    // cargadas solo si la fresca falla. Sin permiso no se puede abrir (el
    // backend también lo comprueba). La precisión (accuracy) se envía para
    // que el servidor descarte lecturas absurdas.
    let coords: { lat: number; lng: number; accuracy: number | null } | null = null;
    if (info.value?.hasGeo) {
      try {
        coords = await getPosition(10000);
        geoCoords.value = coords;
      } catch {
        if (!geoCoords.value) {
          setEntityMessage(entityId, t("g.geo.denied"), "error");
          return false;
        }
        coords = geoCoords.value;
      }
    }
    // Passkey-protected access with per-open verification: fresh assertion
    // (FaceID/fingerprint/PIN via user verification) signs this open; a
    // cancelled prompt aborts it. Linking-only tier: no prompt — the
    // deviceKey bound at link time (passkey-authorized) opens as before.
    // `!== false` keeps old servers (field absent) on the verifying tier.
    let webauthnAssertion: any = null;
    if (info.value?.requirePasskey && info.value?.requirePasskeyToOpen !== false) {
      try {
        webauthnAssertion = await authenticatePasskey(entityId);
        markPasskeyLinkedHere(
          typeof webauthnAssertion?.id === "string"
            ? webauthnAssertion.id
            : typeof webauthnAssertion?.rawId === "string"
              ? webauthnAssertion.rawId
              : null,
        );
      } catch (e) {
        const err = normalizePasskeyError(e);
        // The access no longer has any credential enrolled (admin revoked
        // or unlinked them all): forget the local link so the enroll/link
        // card comes back instead of dead doors.
        if (err.code === "passkey_not_registered") clearPasskeyLinkedHere();
        setEntityMessage(
          entityId,
          err.code === "passkey_cancelled" ? t("g.passkey.cancelled") : errorText(err, t),
          "error",
        );
        return false;
      }
    }
    // T18: ONE Idempotency-Key and ONE serialized body per tap attempt.
    // The key is reused ONLY for the automatic retry of this same attempt
    // below; the next tap mints a fresh key. Reusing the body verbatim
    // (passkey assertion included) is safe: if the first attempt reached
    // the server, the stored result replays without re-verifying or
    // re-actuating; if it never arrived, the assertion is still unused.
    const openBodyJson = JSON.stringify({
      slug: slug.value,
      deviceKey: deviceKey.value,
      entity_id: entityId,
      ...(webauthnAssertion ? { webauthn: webauthnAssertion } : {}),
      ...(coords
        ? { lat: coords.lat, lng: coords.lng, ...(coords.accuracy !== null ? { accuracy: coords.accuracy } : {}) }
        : {}),
    });
    // Approval mode: create a pending request instead of opening. The
    // same validations already ran above (geo + passkey at request time);
    // the server re-checks everything and never actuates here.
    if (info.value?.requireApproval) {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? window.setTimeout(() => ctrl.abort(), 15_000) : undefined;
      let res: Response;
      try {
        res = await fetch(apiUrl("/api/giltza/open-requests"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: openBodyJson,
          signal: ctrl?.signal,
        });
      } catch {
        setEntityMessage(entityId, t("g.request.failed"), "error");
        return false;
      } finally {
        if (timer !== undefined) window.clearTimeout(timer);
      }
      const created = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        const err = new Error(typeof created.error === "string" ? created.error : `HTTP ${res.status}`) as Error & { code?: string };
        if (typeof created.code === "string") err.code = created.code;
        if (typeof created.retryAfter === "number" && Number.isFinite(created.retryAfter)) {
          rateRetryAfter = Math.max(1, Math.ceil(created.retryAfter));
        }
        throw err;
      }
      setEntityMessage(entityId, t("g.request.waiting"), "neutral");
      const existingPending = pendingRequests.value[entityId];
      if (typeof created.pollingToken === "string") {
        const pending: PendingOpenRequest = { id: created.id, token: created.pollingToken, expiresAt: created.expiresAt };
        persistPendingRequest(entityId, pending);
        startPendingPoll(entityId);
      } else if (!existingPending) {
        // Deduped against a request created elsewhere: no token exists for
        // this browser (tokens are hash-only after issuance), so we can
        // only show the waiting message; the creating browser polls.
        setEntityMessage(entityId, t("g.request.waiting"), "neutral");
      } else {
        startPendingPoll(entityId);
      }
      return "pending";
    }
    const idempotencyKey = newIdempotencyKey();
    let res: Response;
    try {
      res = await postOpenAttempt(openBodyJson, idempotencyKey);
    } catch (firstError) {
      if (!isTransportFailure(firstError)) throw firstError;
      // Automatic retry of THIS attempt with the same key: the server
      // replays the stored result when the first try actually completed.
      try {
        res = await postOpenAttempt(openBodyJson, idempotencyKey);
      } catch {
        // Outcome unknown — the door may already be open. Show the
        // non-retryable check-your-door state instead of the generic
        // inviting "could not open" error: no success claim, no further
        // automatic attempts; the guest must look at the door first.
        setEntityMessage(entityId, t("g.openCheckDoor", { name: entityName }), "error");
        return false;
      }
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = typeof (body as { code?: unknown }).code === "string"
        ? (body as { code: string }).code
        : undefined;
      const detail = typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `HTTP ${res.status}`;
      const retryAfter = (body as { retryAfter?: unknown }).retryAfter;
      if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) {
        rateRetryAfter = Math.max(1, Math.ceil(retryAfter));
      }
      const err = new Error(detail) as Error & { code?: string };
      if (code) err.code = code;
      throw err;
    }
    // B05: the 200 fields are the source of truth when present. The refetch
    // below still runs (counters/state refresh, best-effort) but only serves
    // as the confirmation heuristic when the fields are absent — it must
    // never contradict `accepted_unverified` with an "open" claim.
    const serverOutcome = openOutcomeFromBody(body);
    try {
      await fetchAccess(slug.value, deviceKey.value);
    } catch {
      /* counter/state refresh is best-effort. */
    }
    const outcome =
      serverOutcome ??
      (isConfirmedOpenState(entityId, findEntity(entityId)?.state) ? "confirmed" : "sent");
    if (outcome === "confirmed") {
      setEntityMessage(entityId, t("g.opened", { name: entityName }), "ok");
      return "confirmed";
    }
    setEntityMessage(entityId, t("g.openSent", { name: entityName }), "ok");
    return "sent";
  } catch (e) {
    const code = (e as Error & { code?: string })?.code;
    if (code === "gps_inaccurate") {
      // A09: own code for imprecise GPS (checked BEFORE outside_area). The
      // server never sends coordinates here; neither do we show any.
      geoAccuracyReturnToEl = sliderKnobRefs.value[entityId] ?? armButtonRefs.value[entityId] ?? null;
      geoEntityId = entityId;
      geoAccuracyAlert.value = true;
    } else if (code === "outside_area") {
      // Invoker for the geo dialog's focus trap, captured before it opens.
      geoReturnToEl = sliderKnobRefs.value[entityId] ?? armButtonRefs.value[entityId] ?? null;
      geoEntityId = entityId;
      geoAlert.value = true;
    } else if (code === "entity_exhausted") {
      try {
        await fetchAccess(slug.value, deviceKey.value);
      } catch {
        /* refresh is best-effort. */
      }
      setEntityMessage(entityId, errorText(e, t), "error");
    } else if (code === "rate_limited") {
      startOpenCooldown(rateRetryAfter ?? 60);
      setEntityMessage(entityId, t("g.openFail", { error: errorText(e, t) }), "error");
    } else {
      setEntityMessage(entityId, t("g.openFail", { error: errorText(e, t) }), "error");
    }
    return false;
  } finally {
    opening.value = { ...opening.value, [entityId]: false };
  }
}

function isExhausted(entity: GuestEntity): boolean {
  return typeof entity.maxUses === "number" && (entity.remaining ?? 1) <= 0;
}

function resetKind(entity: GuestEntity): "day" | "week" | "" {
  return entity.resetPolicy === "daily" ? "day" : entity.resetPolicy === "weekly" ? "week" : "";
}

function exhaustedText(entity: GuestEntity): string {
  const used = (entity.maxUses ?? 0) - (entity.remaining ?? 0);
  const key =
    entity.resetPolicy === "daily" ? "g.exhaustedDay" : entity.resetPolicy === "weekly" ? "g.exhaustedWeek" : "g.exhausted";
  return t(key, { used, max: entity.maxUses ?? 0 });
}

function remainingText(entity: GuestEntity): string {
  const key =
    entity.resetPolicy === "daily" ? "g.remainingDay" : entity.resetPolicy === "weekly" ? "g.remainingWeek" : "g.remaining";
  return t(key, { n: entity.remaining ?? 0, m: entity.maxUses ?? 0 });
}

/** G08: etiqueta/icono/tono por dominio+estado desde el mapper centralizado. */
function entityPres(entity: GuestEntity): DevicePresentation {
  // Fallback: si la API no trae dominio, derivarlo del entity_id ("lock.x" → lock)
  // en vez de caer al icono de ayuda genérico.
  return presentDevice({ ...entity, domain: entity.domain ?? entity.entity_id.split(".")[0] ?? "" });
}

const showEntities = computed(() => showContent.value && info.value !== null && linkedHere.value);

/** Aviso de fuera de área tras deslizar: nunca revela dónde hay que estar. */
const geoAlert = ref(false);
const geoDialogRef = ref<HTMLElement | null>(null);
let geoTrap: ModalTrapHandle | null = null;
let geoReturnToEl: HTMLElement | null = null;
let geoEntityId: string | null = null;

/** A03 focus trap for the geo alertdialog (shared helper from Accessibility):
 *  Tab cycles inside, Escape closes, focus returns to the invoking control
 *  on close. The invoker knob unmounts when the failed slider disarms, so
 *  on close with focus lost to <body> we land on that entity's arm button. */
watch(geoAlert, async (open) => {
  if (open) {
    await nextTick();
    const el = geoDialogRef.value;
    if (el) {
      geoTrap = activateModalTrap(el, {
        returnTo: geoReturnToEl,
        onEscape: () => {
          geoAlert.value = false;
        },
      });
    }
  } else {
    geoTrap?.release();
    geoTrap = null;
    const entityId = geoEntityId;
    nextTick(() => {
      if (entityId && (document.activeElement === null || document.activeElement === document.body)) {
        focusRef(armButtonRefs.value[entityId]);
      }
    });
  }
});

/** A09 imprecise-GPS alertdialog: same focus-trap treatment as the geo
 *  dialog. Its primary action retries with a FRESH reading and the dialog
 *  only closes once a fix is granted (or via X/Escape/overlay click). */
const geoAccuracyAlert = ref(false);
const geoAccuracyDialogRef = ref<HTMLElement | null>(null);
let geoAccuracyTrap: ModalTrapHandle | null = null;
let geoAccuracyReturnToEl: HTMLElement | null = null;
const geoRetrying = ref(false);

watch(geoAccuracyAlert, async (open) => {
  if (open) {
    await nextTick();
    const el = geoAccuracyDialogRef.value;
    if (el) {
      geoAccuracyTrap = activateModalTrap(el, {
        returnTo: geoAccuracyReturnToEl,
        onEscape: () => {
          geoAccuracyAlert.value = false;
        },
      });
    }
  } else {
    geoAccuracyTrap?.release();
    geoAccuracyTrap = null;
    const entityId = geoEntityId;
    nextTick(() => {
      if (entityId && (document.activeElement === null || document.activeElement === document.body)) {
        focusRef(armButtonRefs.value[entityId]);
      }
    });
  }
});

/** Retry button of the imprecise-GPS dialog: fresh reading; closes only
 *  with a granted fix. Coordinates are never displayed anywhere. */
async function retryGeoReading(): Promise<void> {
  if (geoRetrying.value) return;
  geoRetrying.value = true;
  try {
    const coords = await getPosition(10000);
    geoCoords.value = coords;
    geoStatus.value = "granted";
    geoAccuracyAlert.value = false;
  } catch {
    /* still no usable fix: keep the dialog open for another retry. */
  } finally {
    geoRetrying.value = false;
  }
}
</script>

<template>
  <main class="guest-page flex min-h-dvh flex-col bg-muted text-foreground">
    <header class="rise mx-auto flex w-full max-w-md items-center gap-2 px-4 pt-5 pb-2 text-lg font-semibold">
      <a class="brand flex items-center gap-2 text-foreground no-underline" :href="apiUrl('/')" :aria-label="t('g.brand.home')"><img class="brand-logo brand-logo-light size-8" :src="logoUrl" alt="giltza" width="32" height="32" /><img class="brand-logo brand-logo-dark size-8" :src="apiUrl('/giltza-dark.svg')" alt="" aria-hidden="true" width="32" height="32" /><span>giltza<span class="text-primary">.</span></span></a>
      <a class="guest-login-link ml-auto grid size-11 shrink-0 place-items-center rounded-md text-foreground transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 [&_svg]:pointer-events-none" :href="apiUrl('/login')" :aria-label="t('g.login')" :title="t('g.login')"><Icon name="log-in" :size="20" /></a>
    </header>
    <section class="guest-content mx-auto grid w-full max-w-md flex-1 content-start gap-4 px-4 pt-6 pb-10">
      <div v-if="loading || retrying" class="guest-card rounded-2xl border bg-card p-6 shadow-xs">
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.loading") }}</h1>
      </div>
      <div v-else-if="notFound" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="x" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.notfound.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.notfound.body") }}</p>
      </div>
      <div v-else-if="loadError" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="lock-keyhole" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.loadError.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground" role="alert">{{ loadError }}</p>
        <Button class="unlock-button w-full" type="button" :disabled="retrying || loadRetryLeft > 0" @click="retryLoad">
          {{ loadRetryLeft > 0 ? t("g.retry.wait", { n: loadRetryLeft }) : retrying ? t("g.loading") : t("g.retry") }}
        </Button>
      </div>
      <div v-else-if="showRevoked" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="ban" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.revoked.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.revoked.body") }}</p>
      </div>
      <div v-else-if="showExpired" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="clock-3" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.expired.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.expired.body") }}</p>
      </div>
      <div v-else-if="showScheduled" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="calendar-clock" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.scheduled.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.scheduled.body") }}</p>
      </div>
      <div v-else-if="showOutsideSchedule" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="lock-keyhole" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.outsideSchedule.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.outsideSchedule.body") }}</p>
      </div>
      <div v-else-if="showBindExpired" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="calendar-clock" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.bindExpiredTitle") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.bindExpiredBody") }}</p>
      </div>
      <div v-else-if="showTaken" class="rise guest-card grid justify-items-center gap-3 rounded-3xl border bg-card p-8 text-center shadow-sm">
        <span class="pop grid size-16 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="smartphone" :size="22" /></span>
        <h1 class="m-0 text-2xl font-semibold">{{ t("g.taken.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.taken.body") }}</p>
        <Button class="unlock-button w-full" type="button" @click="copyTakenMessage">
          <Icon name="copy" :size="17" /> {{ t("g.taken.copyAdminMsg") }}
        </Button>
        <p v-if="takenCopied" class="m-0 text-sm text-muted-foreground" role="status">{{ t("g.taken.copied") }}</p>
        <Textarea
          v-if="takenCopyFallback"
          class="guest-taken-fallback"
          readonly
          rows="4"
          :aria-label="t('g.taken.fallbackLabel')"
          :model-value="takenAdminMessage"
          @focus="(e) => (e.currentTarget as HTMLTextAreaElement).select()"
        />
      </div>
      <template v-else-if="showContent && info">
        <div class="rise py-2">
          <h1 class="m-0 text-3xl font-semibold tracking-tight">{{ t("g.hello", { name: info.guestName }) }}</h1>
          <p class="guest-lead m-0 text-muted-foreground">{{ t("g.lead") }}</p>
        </div>
        <section :aria-label="t('g.invitation.ends')" class="rise grid gap-3 rounded-3xl border bg-card p-5 shadow-sm" style="animation-delay: 40ms">
          <div class="flex items-center gap-3">
            <span class="soft grid size-10 place-items-center rounded-xl"><Icon name="calendar-clock" :size="20" /></span>
            <div><p class="m-0 text-xs text-muted-foreground">{{ t("g.invitation.ends") }}</p><p class="m-0 font-semibold">{{ invitationEndsText }}</p></div>
          </div>
          <div v-if="invitationProgress !== null" class="h-1.5 overflow-hidden rounded-full bg-muted" role="img" :aria-label="invitationDaysText"><div class="h-full rounded-full bg-primary" :style="{ width: `${invitationProgress}%` }" /></div>
          <div class="flex flex-wrap justify-between gap-3 text-xs text-muted-foreground">
            <span>{{ invitationDaysText }}</span>
            <span v-if="scheduleSummaryText" class="flex items-center gap-1"><Icon name="clock-3" :size="14" /> {{ scheduleSummaryText }}</span>
          </div>
        <div v-if="info.hasGeo" class="guest-geo flex items-center gap-2 border-t pt-3 text-xs font-medium" :class="geoStatus === 'denied' ? 'text-destructive' : 'text-muted-foreground'">
          <span v-if="geoStatus === 'loading'" class="scan-indicator" aria-hidden="true" />
          <Icon v-else-if="geoStatus === 'granted'" name="check" :size="15" />
          <Icon v-else-if="geoStatus === 'denied'" name="x" :size="15" />
          <Icon v-else name="map-pin" :size="14" />
          <span :role="geoStatus === 'denied' ? 'alert' : 'status'">{{ geoBannerText }}</span>
          <Button v-if="geoStatus === 'denied'" variant="ghost" size="sm" class="text-button ml-auto" type="button" @click="requestGeo()">{{ t("g.geo.retry") }}</Button>
        </div>
        </section>
        <div v-if="showLinkWarning" class="rise grid justify-items-center gap-4 rounded-3xl border bg-card p-6 text-center shadow-sm">
          <span class="soft float grid size-16 place-items-center rounded-full"><Icon name="smartphone" :size="26" /></span>
          <div><h2 class="m-0 text-2xl font-semibold">{{ t("g.unlinked.title") }}</h2><p class="m-0 mt-1 text-sm text-muted-foreground">{{ t("g.unlinked.body") }}</p></div>
          <Button class="unlock-button w-full" type="button" :disabled="linking || linkCooldownLeft > 0" @click="linkDevice()">
            <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.unlinked.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.unlinked.link") }}
          </Button>
          <div v-if="linkError" class="guest-expiry guest-entity-msg guest-msg-error flex items-center gap-1.5 text-xs" role="alert"><span>{{ linkError }}</span></div>
        </div>
        <div v-if="showPasskeyEnroll" class="rise grid justify-items-center gap-4 rounded-3xl border bg-card p-6 text-center shadow-sm">
          <span class="soft float grid size-16 place-items-center rounded-full"><Icon name="key-round" :size="26" /></span>
          <div><h2 class="m-0 text-2xl font-semibold">{{ t("g.passkey.enrollTitle") }}</h2><p class="m-0 mt-1 text-sm text-muted-foreground">{{ t("g.passkey.enrollBody") }}</p></div>
          <Button class="unlock-button w-full" type="button" :disabled="linking || linkCooldownLeft > 0" @click="linkDevice()">
            <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.unlinked.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.passkey.enrollButton") }}
          </Button>
          <div v-if="linkError" class="guest-expiry guest-entity-msg guest-msg-error flex items-center gap-1.5 text-xs" role="alert"><span>{{ linkError }}</span></div>
        </div>
        <div v-if="showMultiLink" class="rise grid justify-items-center gap-4 rounded-3xl border bg-card p-6 text-center shadow-sm">
          <span class="soft float grid size-16 place-items-center rounded-full"><Icon name="key-round" :size="26" /></span>
          <div><h2 class="m-0 text-2xl font-semibold">{{ t("g.multi.title") }}</h2><p class="m-0 mt-1 text-sm text-muted-foreground">{{ t("g.multi.body") }}</p></div>
          <div class="grid w-full gap-3 text-left">
            <label class="guest-pw-field grid gap-1.5 text-sm font-medium">{{ t("g.multi.pwLabel") }}
              <Input
                v-model="multiPassword"
                class="md:text-[13px]"
                :type="showMultiPw ? 'text' : 'password'"
                autocomplete="current-password"
                :placeholder="t('g.multi.pwPh')"
                :aria-invalid="passwordInvalid ? 'true' : undefined"
                :aria-describedby="passwordInvalid && linkError ? 'guest-pw-error' : undefined"
                @input="passwordInvalid = false"
                @keyup.enter="linkDevice(multiPassword)"
              />
            </label>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              class="guest-pw-toggle text-button justify-self-start px-0"
              :aria-pressed="showMultiPw"
              @click="showMultiPw = !showMultiPw"
            >
              {{ showMultiPw ? t("g.multi.pwHide") : t("g.multi.pwShow") }}
            </Button>
            <Button class="unlock-button w-full" type="button" :disabled="linking || linkCooldownLeft > 0 || !multiPassword" @click="linkDevice(multiPassword)">
              <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.multi.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.multi.link") }}
            </Button>
            <div v-if="linkError" id="guest-pw-error" class="guest-expiry guest-entity-msg guest-msg-error flex items-center gap-1.5 text-xs" role="alert"><span>{{ linkError }}</span></div>
          </div>
        </div>
        <div v-if="showPasskeyMissingHere" class="rise grid justify-items-center gap-4 rounded-3xl border bg-card p-6 text-center shadow-sm">
          <span class="soft float grid size-16 place-items-center rounded-full"><Icon name="key-round" :size="26" /></span>
          <div><h2 class="m-0 text-2xl font-semibold">{{ t("g.passkey.addDeviceTitle") }}</h2><p class="m-0 mt-1 text-sm text-muted-foreground">{{ t("g.passkey.addDeviceBody") }}</p></div>
          <Button class="unlock-button w-full" type="button" :disabled="linking || linkCooldownLeft > 0" @click="linkDevice()">
            <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.unlinked.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.passkey.addDeviceButton") }}
          </Button>
          <div v-if="linkError" class="guest-expiry guest-entity-msg guest-msg-error flex items-center gap-1.5 text-xs" role="alert"><span>{{ linkError }}</span></div>
        </div>
        <template v-if="showEntities">
        <article v-for="(entity, entityIndex) in info!.entities" :key="entity.entity_id" class="guest-card rise relative grid gap-4 overflow-hidden rounded-3xl border bg-card p-5 shadow-sm" :style="{ animationDelay: `${entityIndex * 80}ms` }">
          <div class="guest-card-head flex items-center gap-3">
            <span class="relative grid size-12 shrink-0 place-items-center rounded-2xl transition-colors duration-300" :class="isSuccessMode(entity.entity_id) ? 'bg-green-700 text-white' : isErrorMode(entity.entity_id) ? 'bg-red-700 text-white' : 'soft'">
              <template v-if="isSuccessMode(entity.entity_id)"><i class="ring-out" /><i class="ring-out [animation-delay:.3s]" /></template>
              <template v-else-if="isErrorMode(entity.entity_id)"><i class="ring-out-error" /><i class="ring-out-error [animation-delay:.3s]" /></template>
              <Icon :name="entityPres(entity).icon" :size="22" :class="isSuccessMode(entity.entity_id) ? 'swing' : isErrorMode(entity.entity_id) ? 'shake' : ''" />
            </span>
            <div class="min-w-0">
              <h2 class="m-0 text-lg font-semibold">{{ entity.name }}</h2>
              <p class="m-0 text-xs text-muted-foreground" role="status">{{ doorStatusText(entity) }}</p>
            </div>
          </div>
          <div v-if="typeof entity.maxUses === 'number' && entity.remaining != null" class="grid gap-1.5">
            <div v-if="entity.maxUses <= 12" class="flex gap-1" role="img" :aria-label="t('g.door.usedOf', { used: entity.maxUses - entity.remaining, max: entity.maxUses })">
              <span v-for="i in entity.maxUses" :key="i" class="h-1.5 flex-1 rounded-full transition-colors duration-500" :class="i <= entity.remaining! ? 'bg-primary' : 'bg-muted'" />
            </div>
            <div v-else class="h-1.5 overflow-hidden rounded-full bg-muted" role="img" :aria-label="t('g.door.usedOf', { used: entity.maxUses - entity.remaining, max: entity.maxUses })"><div class="h-full rounded-full bg-primary transition-all duration-500" :style="{ width: `${(entity.remaining / entity.maxUses) * 100}%` }" /></div>
            <p class="m-0 text-xs text-muted-foreground">{{ t("g.door.usedOf", { used: entity.maxUses - entity.remaining, max: entity.maxUses }) }}<template v-if="resetKind(entity)"> · {{ t("g.door.renews", { date: nextResetLabel(entity) }) }}</template></p>
          </div>
          <p v-if="isExhausted(entity) && !isSuccessMode(entity.entity_id) && !isErrorMode(entity.entity_id)" class="m-0 rounded-full bg-muted p-5 text-center text-sm text-muted-foreground">{{ exhaustedText(entity) }}</p>
          <div v-else class="grid gap-1">
            <div
              :ref="(el) => { sliderTrack[entity.entity_id] = el as HTMLElement | null }"
              class="slide-track relative h-[68px] overflow-hidden rounded-full select-none"
              :class="isSuccessMode(entity.entity_id) ? 'bg-green-700' : isErrorMode(entity.entity_id) ? 'shake bg-red-700' : 'bg-muted'"
              @keydown.esc.prevent="cancelSlider(entity.entity_id)"
            >
              <div v-if="sliderMode(entity.entity_id) === 'armed'" class="slide-fill absolute inset-y-0 left-0 rounded-full bg-primary/15" :class="sliding[entity.entity_id] ? '' : 'transition-all duration-500 ease-[cubic-bezier(.3,1.5,.5,1)]'" :style="{ width: `calc(${slideP[entity.entity_id] ?? 0} * (100% - 68px) + 68px)`, opacity: opening[entity.entity_id] ? 0 : 1 }" />
              <span class="slide-label absolute inset-0 grid place-items-center pl-10 text-sm font-medium" :class="isSuccessMode(entity.entity_id) || isErrorMode(entity.entity_id) ? 'pop text-white' : 'text-muted-foreground'" :style="{ opacity: isSuccessMode(entity.entity_id) || isErrorMode(entity.entity_id) ? 1 : Math.max(0, 1 - (slideP[entity.entity_id] ?? 0) * 1.4), transition: 'opacity .3s' }" aria-hidden="true">
                <template v-if="sliderMode(entity.entity_id) === 'opened'">{{ t("g.door.opened") }}</template>
                <template v-else-if="sliderMode(entity.entity_id) === 'sent'">{{ t("g.door.sent") }}</template>
                <template v-else-if="opening[entity.entity_id]">{{ info.requireApproval ? t("g.request.sending") : t("g.opening") }}</template>
                <template v-else-if="pendingRequests[entity.entity_id]">{{ t("g.request.waitShort") }}</template>
                <template v-else-if="isErrorMode(entity.entity_id)">{{ t("g.door.couldNotOpen") }}</template>
                <span v-else class="nudge flex items-center gap-2">{{ info.requireApproval ? t("g.slideRequest") : t("g.slide") }}<Icon name="arrow-right" :size="16" /></span>
              </span>
              <button
                v-if="sliderMode(entity.entity_id) === 'idle'"
                :ref="(el) => { armButtonRefs[entity.entity_id] = el as HTMLButtonElement | null }"
                class="pop absolute top-1.5 grid h-14 place-items-center rounded-full bg-primary px-4 text-primary-foreground shadow-md transition-all duration-500 ease-[cubic-bezier(.3,1.5,.5,1)] disabled:pointer-events-none disabled:opacity-50"
                style="left: 6px; width: calc(100% - 12px)"
                type="button"
                :disabled="!!opening[entity.entity_id] || !!pendingRequests[entity.entity_id] || (!info.deviceRegistered && !linkDone && !info.requirePasskey) || (info.hasGeo && geoStatus !== 'granted') || openCooldownLeft > 0"
                :aria-label="doorArmLabel(entity)"
                @click="armSlider(entity.entity_id)"
              >
                <span class="flex items-center gap-2 font-medium whitespace-nowrap"><Icon name="lock-keyhole" :size="20" />{{ openCooldownLeft > 0 ? t("g.open.wait", { n: openCooldownLeft }) : pendingRequests[entity.entity_id] ? t("g.request.waitShort") : info.requireApproval ? t("g.requestAccess") : t(entityPres(entity).actionLabelKey) }}</span>
              </button>
              <div
                v-else
                :ref="(el) => { sliderKnobRefs[entity.entity_id] = el as HTMLElement | null }"
                class="slide-knob absolute top-1.5 grid size-14 cursor-pointer touch-none place-items-center overflow-hidden rounded-full shadow-md outline-none focus-visible:ring-4 focus-visible:ring-ring/40 active:cursor-grabbing"
                :class="[isSuccessMode(entity.entity_id) ? 'bg-white text-green-700' : isErrorMode(entity.entity_id) ? 'bg-white text-red-700' : 'bg-primary text-primary-foreground', sliding[entity.entity_id] ? 'scale-105' : 'transition-all duration-500 ease-[cubic-bezier(.3,1.5,.5,1)]', pendingRequests[entity.entity_id] && info.requireApproval ? 'slide-knob-pending pointer-events-none' : '']"
                :style="{ left: `calc(6px + ${slideP[entity.entity_id] ?? 0} * (100% - 68px))` }"
                :tabindex="opening[entity.entity_id] || pendingRequests[entity.entity_id] ? -1 : 0"
                role="slider"
                :aria-label="info.requireApproval && opening[entity.entity_id] ? `${t('g.door.slideFor', { name: entity.name })} — ${t('g.request.sending')}` : info.requireApproval && pendingRequests[entity.entity_id] ? `${t('g.door.slideFor', { name: entity.name })} — ${t('g.request.waitShort')}` : t('g.door.slideFor', { name: entity.name })"
                :aria-busy="!!opening[entity.entity_id]"
                :aria-disabled="opening[entity.entity_id] || pendingRequests[entity.entity_id] ? 'true' : undefined"
                :aria-valuemin="0"
                :aria-valuemax="100"
                :aria-valuenow="slidePercent(entity.entity_id)"
                :aria-valuetext="info.requireApproval && pendingRequests[entity.entity_id] && !opening[entity.entity_id] ? t('g.request.waitShort') : info.requireApproval && opening[entity.entity_id] ? `${t('g.request.sending')} ${slidePercent(entity.entity_id)}%` : `${slidePercent(entity.entity_id)}%`"
                @keydown="(e) => slideKeydown(entity.entity_id, e)"
                @pointerdown="(e) => slideStart(entity.entity_id, e)"
                @pointermove="(e) => slideMove(entity.entity_id, e)"
                @pointerup="() => slideEnd(entity.entity_id)"
                @pointercancel="() => slideEnd(entity.entity_id)"
              >
                <span v-if="!!opening[entity.entity_id]" class="slide-spinner animate-spin"><Icon name="loader-circle" :size="20" /></span>
                <span v-else-if="pendingRequests[entity.entity_id] && info.requireApproval" class="pending-hourglass"><Icon name="hourglass" :size="20" /></span>
                <Icon v-else-if="isSuccessMode(entity.entity_id)" name="check" :size="20" class="pop" />
                <Icon v-else-if="isErrorMode(entity.entity_id)" name="x" :size="20" class="pop" />
                <Icon v-else name="arrow-right" :size="20" class="pop" />
              </div>
            </div>
            <button v-if="sliderMode(entity.entity_id) === 'armed' && !opening[entity.entity_id] && !pendingRequests[entity.entity_id]" type="button" class="h-6 justify-self-start text-xs text-muted-foreground underline-offset-4 transition-all duration-300 hover:underline" :aria-label="`${t('g.slideCancel')}: ${entity.name}`" @click="cancelSlider(entity.entity_id)">{{ t("g.slideCancel") }}</button>
          </div>
          <div
            v-if="entityMessages[entity.entity_id]"
            class="guest-expiry guest-entity-msg flex items-center gap-1.5"
            :class="entityMessages[entity.entity_id]!.kind === 'error' ? 'guest-msg-error' : entityMessages[entity.entity_id]!.kind === 'ok' ? 'guest-msg-ok' : 'guest-msg-neutral'"
            :role="entityMessages[entity.entity_id]!.kind === 'error' ? 'alert' : 'status'"
            aria-atomic="true"
          >
            <span>{{ entityMessages[entity.entity_id]!.text }}</span>
          </div>
          <div v-if="isSuccessMode(entity.entity_id)" class="drain absolute bottom-0 left-0 h-1 bg-green-700" />
          <div v-else-if="isErrorMode(entity.entity_id)" class="drain-error absolute bottom-0 left-0 h-1 bg-red-700" />
        </article>
        </template>
        <div class="guest-trust flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-xs">
          <span class="trust-mark grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground"><Icon name="check" :size="14" /></span>
          <span class="grid text-sm"
            ><strong>{{ linkedHere ? t("g.paired") : t("g.pairing") }}</strong
            ><small class="text-xs text-muted-foreground">{{ linkDone || passkeyLinkedHere ? t("g.unlinked.done") : t("g.pairNote") }}</small></span
          >
        </div>
        <div v-if="showInstallPrompt" class="guest-card guest-install grid gap-2 rounded-2xl border bg-card p-5 shadow-xs">
          <h2 class="m-0 text-base font-semibold">{{ t("g.pwa.title") }}</h2>
          <p v-if="isIOSDevice" class="m-0 text-sm text-muted-foreground">{{ t("g.pwa.iosBody") }}</p>
          <p v-else class="m-0 text-sm text-muted-foreground">{{ t("g.pwa.body") }}</p>
          <div class="guest-install-actions flex items-center gap-3">
            <Button v-if="deferredInstallPrompt" class="unlock-button guest-install-button flex-1" type="button" @click="promptInstall">
              {{ t("g.pwa.install") }}
            </Button>
            <Button variant="ghost" size="sm" class="text-button guest-install-dismiss" type="button" @click="dismissInstallPrompt">{{ t("g.pwa.dismiss") }}</Button>
          </div>
        </div>
      </template>
    </section>
    <div v-if="geoAlert" class="qr-overlay fixed inset-0 z-50 grid place-items-center overflow-auto bg-black/40 p-4" @click.self="geoAlert = false">
      <div
        ref="geoDialogRef"
        class="qr-dialog grid w-full max-w-sm gap-4 rounded-2xl border bg-background p-6 shadow-lg"
        role="alertdialog"
        aria-modal="true"
        tabindex="-1"
        aria-describedby="guest-geo-outside-body"
        :aria-label="t('g.geo.outsideTitle')"
      >
        <div class="qr-heading flex items-start justify-between gap-4">
          <div>
            <strong class="text-base">{{ t("g.geo.outsideTitle") }}</strong>
            <p id="guest-geo-outside-body" class="mt-1 mb-0 text-sm text-muted-foreground">{{ t("g.geo.outsideBody") }}</p>
          </div>
          <Button variant="ghost" size="icon" class="close-button shrink-0" type="button" :aria-label="t('g.geo.closeNotice')" @click="geoAlert = false"><Icon name="x" :size="18" /></Button>
        </div>
        <div class="qr-actions flex justify-end gap-2">
          <Button class="primary-button" type="button" data-focus-initial :aria-label="t('g.geo.okLabel')" @click="geoAlert = false">{{ t("g.geo.ok") }}</Button>
        </div>
      </div>
    </div>
    <div v-if="geoAccuracyAlert" class="qr-overlay fixed inset-0 z-50 grid place-items-center overflow-auto bg-black/40 p-4" @click.self="geoAccuracyAlert = false">
      <div
        ref="geoAccuracyDialogRef"
        class="qr-dialog grid w-full max-w-sm gap-4 rounded-2xl border bg-background p-6 shadow-lg"
        role="alertdialog"
        aria-modal="true"
        tabindex="-1"
        aria-describedby="guest-geo-accuracy-body"
        :aria-label="t('g.geo.lowAccuracyTitle')"
      >
        <div class="qr-heading flex items-start justify-between gap-4">
          <div>
            <strong class="text-base">{{ t("g.geo.lowAccuracyTitle") }}</strong>
            <p id="guest-geo-accuracy-body" class="mt-1 mb-0 text-sm text-muted-foreground">{{ t("g.geo.lowAccuracyBody") }}</p>
          </div>
          <Button variant="ghost" size="icon" class="close-button shrink-0" type="button" :aria-label="t('g.geo.closeNotice')" @click="geoAccuracyAlert = false"><Icon name="x" :size="18" /></Button>
        </div>
        <div class="qr-actions flex justify-end gap-2">
          <Button class="primary-button" type="button" data-focus-initial :disabled="geoRetrying" @click="retryGeoReading">{{ t("g.geo.retryReading") }}</Button>
        </div>
      </div>
    </div>
    <footer class="guest-footer mx-auto flex w-full max-w-md items-center justify-between px-4 py-4 text-xs text-muted-foreground">
      <span>
        <Select :model-value="lang" @update:model-value="(v: string | number) => setLang(String(v) as Lang)">
            <SelectTrigger class="h-8 w-[140px] text-xs" :aria-label="t('g.lang.switch')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="l in LANGUAGE_OPTIONS" :key="l.code" :value="l.code">{{ l.label }}</SelectItem>
            </SelectContent>
          </Select>
      </span>
      <span>
        <span>Powered by <a class="font-semibold text-foreground no-underline hover:underline" href="https://github.com/mikelgmh/giltza" target="_blank" rel="noopener">giltza.</a></span>
      </span>
    </footer>
  </main>
</template>
