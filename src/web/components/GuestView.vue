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

/** Per-entity unlock widget state: idle button → armed slider → opened pause. */
const sliderState = ref<Record<string, "idle" | "armed" | "opened">>({});
const slideX = ref<Record<string, number>>({});
const sliding = ref<Record<string, boolean>>({});
const sliderTrack = ref<Record<string, HTMLElement | null>>({});
const openedTimer = ref<Record<string, number | undefined>>({});
const armTimers = ref<Record<string, number | undefined>>({});
const armEpoch = ref<Record<string, number>>({});
const armButtonRefs = ref<Record<string, HTMLButtonElement | null>>({});
const sliderKnobRefs = ref<Record<string, HTMLElement | null>>({});
const openedButtonRefs = ref<Record<string, HTMLButtonElement | null>>({});

/** How long an armed slider stays armed before auto-disarming (announced). */
const ARM_TIMEOUT_MS = 20_000;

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
  armEpoch.value[entityId] = (armEpoch.value[entityId] ?? 0) + 1;
  armTimers.value[entityId] = window.setTimeout(() => {
    if (sliderMode(entityId) === "armed" && !opening.value[entityId]) {
      cancelSlider(entityId, "timeout");
    }
  }, ARM_TIMEOUT_MS);
}

/** Disarm a slider without actuating: back to idle, announced in the
 *  entity's live message, focus returned to the arm button. */
function cancelSlider(entityId: string, reason: "cancel" | "timeout" = "cancel"): void {
  if (opening.value[entityId]) return;
  clearArmTimer(entityId);
  sliding.value = { ...sliding.value, [entityId]: false };
  sliderState.value = { ...sliderState.value, [entityId]: "idle" };
  slideX.value = { ...slideX.value, [entityId]: 0 };
  setEntityMessage(entityId, t(reason === "timeout" ? "g.slideTimeout" : "g.slideCancelled"), "neutral");
  nextTick(() => focusRef(armButtonRefs.value[entityId]));
}

function sliderMode(entityId: string): "idle" | "armed" | "opened" {
  return sliderState.value[entityId] ?? "idle";
}

function findEntity(entityId: string): GuestEntity | undefined {
  return info.value?.entities.find((e) => e.entity_id === entityId);
}

function armSlider(entityId: string): void {
  if (openCooldownLeft.value > 0) return;
  const ent = findEntity(entityId);
  if (ent && isExhausted(ent)) return;
  window.clearTimeout(openedTimer.value[entityId]);
  clearEntityMessage(entityId);
  sliderState.value = { ...sliderState.value, [entityId]: "armed" };
  slideX.value = { ...slideX.value, [entityId]: 0 };
  startArmTimer(entityId);
  // Focus moves to the slider knob so keyboard/screen-reader users land on
  // the control they just armed; it stays there across slideX updates.
  nextTick(() => focusRef(sliderKnobRefs.value[entityId]));
}

function maxSlide(entityId: string): number {
  const track = sliderTrack.value[entityId];
  if (!track) return 0;
  const knob = track.querySelector<HTMLElement>(".slide-knob");
  const knobW = knob ? knob.offsetWidth : 52;
  return Math.max(0, track.clientWidth - knobW - 8);
}

function slideStart(entityId: string, e: PointerEvent): void {
  if (sliderMode(entityId) !== "armed" || !!opening.value[entityId]) return;
  startArmTimer(entityId);
  sliding.value = { ...sliding.value, [entityId]: true };
  // Synthetic dispatches (tests) have no active pointer: never let capture
  // break the gesture — sliding is already armed above.
  try {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  } catch {
    /* no active pointer (synthetic event): continue without capture. */
  }
  const track = sliderTrack.value[entityId];
  track?.setAttribute("data-start", String(e.clientX - (slideX.value[entityId] ?? 0)));
}

function slideMove(entityId: string, e: PointerEvent): void {
  if (!sliding.value[entityId] || !!opening.value[entityId]) return;
  const track = sliderTrack.value[entityId];
  const start = Number(track?.getAttribute("data-start") ?? "0");
  const max = maxSlide(entityId);
  const x = Math.min(Math.max(e.clientX - start, 0), max);
  slideX.value = { ...slideX.value, [entityId]: x };
}

/** Visible fill width in px: slideX + 56 = knob left offset (4) + knob
 *  width (48) + 4px of fill ending past the knob right edge. The +4px
 *  overhang is uniform at every position (mirrors the 4px fill strip
 *  left of the knob at rest) so the knob never sits flush with the fill
 *  end on its right; at 100% the fill lands exactly on the track inner
 *  right edge (maxSlide leaves a 4px knob-to-border gap for the focus
 *  ring). Semántica intacta: el porcentaje, el umbral del 90% y maxSlide
 *  se calculan desde slideX, no desde este ancho; --slide-fill usa el
 *  mismo valor para que la etiqueta recortada siga la frontera visual. */
function slideFillWidth(entityId: string): number {
  return (slideX.value[entityId] ?? 0) + 56;
}

function slidePercent(entityId: string): number {
  const max = maxSlide(entityId);
  if (max <= 0) return 0;
  return Math.round(((slideX.value[entityId] ?? 0) / max) * 100);
}

/** APG slider keyboard support: arrows step 10 %, PageUp/PageDown 25 %,
 *  Home/End jump to the ends. Reaching the same 90 % threshold as the touch
 *  gesture confirms the slide. */
function slideKeydown(entityId: string, e: KeyboardEvent): void {
  if (sliderMode(entityId) !== "armed" || !!opening.value[entityId]) return;
  let pct = slidePercent(entityId);
  switch (e.key) {
    case "ArrowRight":
    case "ArrowUp":
      pct = Math.min(100, pct + 10);
      break;
    case "ArrowLeft":
    case "ArrowDown":
      pct = Math.max(0, pct - 10);
      break;
    case "PageUp":
      pct = Math.min(100, pct + 25);
      break;
    case "PageDown":
      pct = Math.max(0, pct - 25);
      break;
    case "Home":
      pct = 0;
      break;
    case "End":
      pct = 100;
      break;
    default:
      return;
  }
  e.preventDefault();
  startArmTimer(entityId);
  slideX.value = { ...slideX.value, [entityId]: Math.round((pct / 100) * maxSlide(entityId)) };
  if (pct >= 90) void slideConfirmed(entityId);
}

async function slideEnd(entityId: string): Promise<void> {
  if (!sliding.value[entityId]) return;
  sliding.value = { ...sliding.value, [entityId]: false };
  if (!!opening.value[entityId]) return;
  const max = maxSlide(entityId);
  const x = slideX.value[entityId] ?? 0;
  if (max > 0 && x >= max * 0.9) {
    await slideConfirmed(entityId);
  } else {
    slideX.value = { ...slideX.value, [entityId]: 0 };
  }
}

async function slideConfirmed(entityId: string): Promise<void> {
  clearArmTimer(entityId);
  const result = await unlock(entityId);
  if (result === "confirmed") {
    vibrate(25);
    sliderState.value = { ...sliderState.value, [entityId]: "opened" };
    window.clearTimeout(openedTimer.value[entityId]);
    openedTimer.value[entityId] = window.setTimeout(() => {
      const openedEl = openedButtonRefs.value[entityId];
      const hadFocus = !!openedEl && document.activeElement === openedEl;
      sliderState.value = { ...sliderState.value, [entityId]: "idle" };
      slideX.value = { ...slideX.value, [entityId]: 0 };
      if (hadFocus) nextTick(() => focusRef(armButtonRefs.value[entityId]));
    }, 3000);
    nextTick(() => focusRef(openedButtonRefs.value[entityId]));
  } else {
    // "sent" (order accepted, state not confirmed open) and failure both go
    // back to idle; the per-entity message explains what actually happened.
    if (result === false) vibrate([40, 80, 40]);
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideX.value = { ...slideX.value, [entityId]: 0 };
    // With the geo alertdialog open, the focus trap owns focus (and its
    // return-to-invoker on close); do not steal it back to the arm button.
    if (!geoAlert.value && !geoAccuracyAlert.value) nextTick(() => focusRef(armButtonRefs.value[entityId]));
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
    Object.values(sliderState.value).some((s) => s === "armed") ||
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
const showLinkWarning = computed(
  () =>
    showContent.value &&
    info.value!.linkable &&
    !info.value!.deviceRegistered &&
    !linkDone.value &&
    !info.value!.needsPassword,
);
const showMultiLink = computed(
  () =>
    showContent.value &&
    info.value!.linkable &&
    !info.value!.deviceRegistered &&
    !linkDone.value &&
    Boolean(info.value!.needsPassword),
);
const showTaken = computed(
  () => showContent.value && !info.value!.linkable && !info.value!.deviceRegistered && !linkDone.value && !info.value!.bindExpired,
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
        code === "invalid_password" || code === "password_required"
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
  slideX.value = {};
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

/** Actuate one entity. Returns "confirmed" when the opening is verified —
 *  by the server's B05 `verified`/`verification` 200 fields when present
 *  (source of truth: `accepted_unverified` is never claimed as open), else
 *  by the post-open refetch showing that entity in an open state. Returns
 *  "sent" when HA accepted the order but it is not verified; false on
 *  failure. The outcome message is per-entity and names the door either way. */
async function unlock(entityId: string): Promise<"confirmed" | "sent" | false> {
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
    const res = await fetch(apiUrl("/api/giltza/open"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: slug.value,
        deviceKey: deviceKey.value,
        entity_id: entityId,
        ...(coords
          ? { lat: coords.lat, lng: coords.lng, ...(coords.accuracy !== null ? { accuracy: coords.accuracy } : {}) }
          : {}),
      }),
    });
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

const showEntities = computed(
  () => showContent.value && info.value !== null && (info.value.deviceRegistered || linkDone.value),
);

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
  <main class="guest-page flex min-h-dvh flex-col bg-background text-foreground">
    <header class="mx-auto flex w-full max-w-md items-center justify-between px-4 pt-5 pb-2">
      <a class="brand flex items-center gap-2 text-lg font-semibold tracking-tight text-foreground no-underline" :href="apiUrl('/')" :aria-label="t('g.brand.home')"><img class="brand-logo brand-logo-light size-8" :src="logoUrl" alt="giltza" width="32" height="32" /><img class="brand-logo brand-logo-dark size-8" :src="apiUrl('/giltza-dark.svg')" alt="" aria-hidden="true" width="32" height="32" /><span>giltza<span class="text-primary">.</span></span></a>
      <span class="secure-label inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Icon name="shield-check" :size="15" /> {{ t("g.demo") }}</span>
    </header>
    <section class="guest-content mx-auto grid w-full max-w-md flex-1 content-start gap-4 px-4 pt-6 pb-10">
      <div v-if="loading || retrying" class="guest-card rounded-2xl border bg-card p-6 shadow-xs">
        <h1 class="m-0 text-xl font-semibold">{{ t("g.loading") }}</h1>
      </div>
      <div v-else-if="notFound" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="link-2" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.notfound.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.notfound.body") }}</p>
      </div>
      <div v-else-if="loadError" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="lock-keyhole" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.loadError.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground" role="alert">{{ loadError }}</p>
        <Button class="unlock-button w-full" type="button" :disabled="retrying || loadRetryLeft > 0" @click="retryLoad">
          {{ loadRetryLeft > 0 ? t("g.retry.wait", { n: loadRetryLeft }) : retrying ? t("g.loading") : t("g.retry") }}
        </Button>
      </div>
      <div v-else-if="showRevoked" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="shield-off" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.revoked.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.revoked.body") }}</p>
      </div>
      <div v-else-if="showExpired" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="clock-3" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.expired.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.expired.body") }}</p>
      </div>
      <div v-else-if="showScheduled" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="clock-3" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.scheduled.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.scheduled.body") }}</p>
      </div>
      <div v-else-if="showOutsideSchedule" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="lock-keyhole" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.outsideSchedule.title") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.outsideSchedule.body") }}</p>
      </div>
      <div v-else-if="showBindExpired" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="clock-3" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.bindExpiredTitle") }}</h1>
        <p class="m-0 text-sm text-muted-foreground">{{ t("g.bindExpiredBody") }}</p>
      </div>
      <div v-else-if="showTaken" class="guest-card grid justify-items-center gap-3 rounded-2xl border bg-card p-6 text-center shadow-xs">
        <span class="guest-icon denied grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="smartphone" :size="22" /></span>
        <h1 class="m-0 text-xl font-semibold">{{ t("g.taken.title") }}</h1>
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
          :model-value="takenAdminMessage"
          @focus="(e) => (e.currentTarget as HTMLTextAreaElement).select()"
        />
      </div>
      <template v-else-if="showContent && info">
        <div>
          <h1 class="m-0 text-2xl font-semibold tracking-tight">{{ t("g.hello", { name: info.guestName }) }}</h1>
          <p class="guest-lead mt-1 mb-0 text-sm text-muted-foreground">{{ t("g.lead") }}</p>
        </div>
        <div v-if="info.hasGeo" class="guest-geo flex items-center gap-2 rounded-lg px-3 py-2.5 text-xs font-medium" :class="`geo-${geoStatus} ${geoStatus === 'denied' ? 'bg-destructive/10 text-destructive' : 'bg-secondary text-secondary-foreground'}`">
          <span v-if="geoStatus === 'loading'" class="scan-indicator" aria-hidden="true" />
          <Icon v-else-if="geoStatus === 'granted'" name="check" :size="15" />
          <Icon v-else-if="geoStatus === 'denied'" name="x" :size="15" />
          <Icon v-else name="map-pin" :size="14" />
          <span :role="geoStatus === 'denied' ? 'alert' : 'status'">{{ geoBannerText }}</span>
          <Button v-if="geoStatus === 'denied'" variant="ghost" size="sm" class="text-button ml-auto" type="button" @click="requestGeo()">{{ t("g.geo.retry") }}</Button>
        </div>
        <div v-if="showLinkWarning" class="guest-card grid gap-3 rounded-2xl border bg-card p-5 shadow-xs">
          <div class="guest-card-head flex items-center gap-3">
            <span class="guest-icon denied grid size-11 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><Icon name="shield-check" :size="21" /></span>
            <span class="grid"><strong class="text-sm">{{ t("g.unlinked.title") }}</strong><small class="text-xs text-muted-foreground">{{ t("g.unlinked.body") }}</small></span>
          </div>
          <Button class="unlock-button w-full" type="button" :disabled="linking || linkCooldownLeft > 0" @click="linkDevice()">
            <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.unlinked.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.unlinked.link") }}
          </Button>
          <div v-if="linkError" class="guest-expiry guest-entity-msg guest-msg-error flex items-center gap-1.5 text-xs" role="alert"><span>{{ linkError }}</span></div>
        </div>
        <div v-if="showMultiLink" class="guest-card grid gap-3 rounded-2xl border bg-card p-5 shadow-xs">
          <div class="guest-card-head flex items-center gap-3">
            <span class="guest-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon name="key-round" :size="21" /></span>
            <span class="grid"><strong class="text-sm">{{ t("g.multi.title") }}</strong><small class="text-xs text-muted-foreground">{{ t("g.multi.body") }}</small></span>
          </div>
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
        <template v-if="showEntities">
        <div v-for="entity in info!.entities" :key="entity.entity_id" class="guest-card grid gap-1 rounded-2xl border bg-card p-5 shadow-xs">
          <div class="guest-card-head flex items-center gap-3">
            <span class="guest-icon soft grid size-11 shrink-0 place-items-center rounded-full"><Icon :name="entityPres(entity).icon" :size="21" /></span>
            <span class="grid min-w-0"><strong class="truncate text-sm">{{ entity.name }}</strong><span :class="`guest-ready tone-${entityPres(entity).tone} inline-flex items-center gap-1.5 text-xs`"><span class="live-dot" :class="{ 'is-unknown': !entityPres(entity).knownState }" /> {{ t(entityPres(entity).labelKey) }}</span></span>
          </div>
          <div v-if="isExhausted(entity)" class="guest-expiry flex items-center gap-1.5 text-xs text-muted-foreground"><span>{{ exhaustedText(entity) }}</span></div>
          <div v-else-if="typeof entity.maxUses === 'number' && (entity.remaining ?? 0) > 0" class="guest-expiry flex items-center gap-1.5 text-xs text-muted-foreground"><span>{{ remainingText(entity) }}</span></div>
          <button
            v-if="sliderMode(entity.entity_id) === 'idle'"
            :ref="(el) => { armButtonRefs[entity.entity_id] = el as HTMLButtonElement | null }"
            class="unlock-button swap-in mt-[19px] mb-3 inline-flex h-[60px] w-full items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
            type="button"
            :disabled="!!opening[entity.entity_id] || (!info.deviceRegistered && !linkDone) || (info.hasGeo && geoStatus !== 'granted') || isExhausted(entity) || openCooldownLeft > 0"
            @click="armSlider(entity.entity_id)"
          >
            <Icon :name="entityPres(entity).icon" :size="17" /> {{ openCooldownLeft > 0 ? t("g.open.wait", { n: openCooldownLeft }) : t(entityPres(entity).actionLabelKey) }}
          </button>
          <template v-else-if="sliderMode(entity.entity_id) === 'armed' && !isExhausted(entity)">
          <div
            :ref="(el) => { sliderTrack[entity.entity_id] = el as HTMLElement | null }"
            class="slide-track swap-in"
            :class="{ sliding: !!sliding[entity.entity_id] }"
            :style="{ '--slide-fill': `${slideFillWidth(entity.entity_id)}px` }"
            @keydown.esc.prevent="cancelSlider(entity.entity_id)"
          >
            <div class="arm-timer" aria-hidden="true" :key="armEpoch[entity.entity_id] ?? 0"><span /></div>
            <div class="slide-fill" :style="{ width: `${slideFillWidth(entity.entity_id)}px` }"></div>
            <span class="slide-label" aria-hidden="true">{{ t("g.slide") }}</span>
            <span class="slide-label slide-label-fill" aria-hidden="true">{{ t("g.slide") }}</span>
            <div
              :ref="(el) => { sliderKnobRefs[entity.entity_id] = el as HTMLElement | null }"
              class="slide-knob"
              :class="{ busy: !!opening[entity.entity_id] }"
              :style="{ transform: `translateX(${slideX[entity.entity_id] ?? 0}px)` }"
              :tabindex="opening[entity.entity_id] ? -1 : 0"
              role="slider"
              :aria-label="t('g.slide')"
              :aria-busy="!!opening[entity.entity_id]"
              :aria-disabled="opening[entity.entity_id] ? 'true' : undefined"
              :aria-valuemin="0"
              :aria-valuemax="100"
              :aria-valuenow="slidePercent(entity.entity_id)"
              :aria-valuetext="`${slidePercent(entity.entity_id)}%`"
              @keydown="(e) => slideKeydown(entity.entity_id, e)"
              @pointerdown="(e) => slideStart(entity.entity_id, e)"
              @pointermove="(e) => slideMove(entity.entity_id, e)"
              @pointerup="() => slideEnd(entity.entity_id)"
              @pointercancel="() => slideEnd(entity.entity_id)"
            >
              <span v-if="!!opening[entity.entity_id]" class="slide-spinner" aria-hidden="true" />
              <Icon v-else name="arrow-right" :size="20" />
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="slide-cancel swap-in text-button justify-self-start"
            :disabled="!!opening[entity.entity_id]"
            @click="cancelSlider(entity.entity_id)"
            @keydown.esc.prevent="cancelSlider(entity.entity_id)"
          >
            {{ t("g.slideCancel") }}
          </Button>
          </template>
          <button
            v-else
            :ref="(el) => { openedButtonRefs[entity.entity_id] = el as HTMLButtonElement | null }"
            class="unlock-button swap-in mt-[19px] mb-3 inline-flex h-[60px] w-full items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xs transition-colors hover:bg-primary/90"
            type="button"
            tabindex="-1"
            aria-disabled="true"
          >
            <Icon name="check" :size="17" /> {{ t("g.openedBtn") }}
          </button>
          <div
            v-if="entityMessages[entity.entity_id]"
            class="guest-expiry guest-entity-msg flex items-center gap-1.5"
            :class="entityMessages[entity.entity_id]!.kind === 'error' ? 'guest-msg-error' : entityMessages[entity.entity_id]!.kind === 'ok' ? 'guest-msg-ok' : 'guest-msg-neutral'"
            :role="entityMessages[entity.entity_id]!.kind === 'error' ? 'alert' : 'status'"
          >
            <span>{{ entityMessages[entity.entity_id]!.text }}</span>
          </div>
        </div>
        </template>
        <div v-if="localizedExpiryLabel" class="guest-expiry guest-expiry-page flex items-center justify-center gap-1.5 text-xs text-muted-foreground"><Icon name="clock-3" :size="14" /><span>{{ localizedExpiryLabel }}</span></div>
        <div class="guest-trust flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-xs">
          <span class="trust-mark grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground"><Icon name="check" :size="14" /></span>
          <span class="grid text-sm"
            ><strong>{{ info.deviceRegistered || linkDone ? t("g.paired") : t("g.pairing") }}</strong
            ><small class="text-xs text-muted-foreground">{{ linkDone ? t("g.unlinked.done") : t("g.pairNote") }}</small></span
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
        :aria-label="t('g.geo.outsideTitle')"
      >
        <div class="qr-heading flex items-start justify-between gap-4">
          <div>
            <strong class="text-base">{{ t("g.geo.outsideTitle") }}</strong>
            <p class="mt-1 mb-0 text-sm text-muted-foreground">{{ t("g.geo.outsideBody") }}</p>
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
        :aria-label="t('g.geo.lowAccuracyTitle')"
      >
        <div class="qr-heading flex items-start justify-between gap-4">
          <div>
            <strong class="text-base">{{ t("g.geo.lowAccuracyTitle") }}</strong>
            <p class="mt-1 mb-0 text-sm text-muted-foreground">{{ t("g.geo.lowAccuracyBody") }}</p>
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
