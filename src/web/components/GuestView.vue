<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import { apiUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { formatExpiryLabel } from "../lib/expiry-label";
import { presentDevice, type DevicePresentation } from "../lib/device-presentation";

const props = defineProps<{ slug: string }>();

const { t, lang, toggleLang } = useI18n();
const logoUrl = computed(() => apiUrl("/giltza.svg"));

interface GuestEntity {
  name: string;
  entity_id: string;
  // G07 (pendiente de integración): la API pública aún no los devuelve;
  // presentDevice consumirá `domain` cuando exista (fallback TEMP-G07).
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
  linkable: boolean;
  deviceRegistered: boolean;
  allowMultiDevice?: boolean;
  needsPassword?: boolean;
  hasGeo?: boolean;
  geoRestricted?: boolean;
  geoRadiusM?: number | null;
}

const loading = ref(true);
const notFound = ref(false);
const info = ref<AccessInfo | null>(null);
const deviceKey = ref("");
const linking = ref(false);
const linkDone = ref(false);
const linkError = ref("");
const multiPassword = ref("");
const opening = ref<Record<string, boolean>>({});
const openMessage = ref("");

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

async function fetchAccess(slug: string, key: string): Promise<void> {
  // The device key travels in a header, never in the URL (server access logs
  // and browser history must not see it). The server still accepts the legacy
  // `?deviceKey=` query for older cached clients.
  const res = await fetch(apiUrl(`/api/giltza/guests/${encodeURIComponent(slug)}/access`), {
    headers: { "X-Device-Key": key },
  });
  if (res.status === 404) {
    notFound.value = true;
    return;
  }
  if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`);
  info.value = (await res.json()) as AccessInfo;
}

/** Parse a `{ error, code, retryAfter }` JSON body into an Error carrying
 * `code` (+ `retryAfter` when the server sends one, e.g. rate limits).
 * Proxy/ingress failures come back as HTML pages: those are never shown. */
function codedError(raw: string, fallback: string): Error {
  const looksHtml = /^\s*</.test(raw);
  let code: string | undefined;
  let retryAfter: number | undefined;
  let detail = looksHtml ? "" : raw;
  if (!looksHtml) {
    try {
      const parsed = JSON.parse(raw) as { code?: unknown; error?: unknown; retryAfter?: unknown };
      if (typeof parsed?.code === "string") code = parsed.code;
      if (typeof parsed?.error === "string") detail = parsed.error;
      if (typeof parsed?.retryAfter === "number" && Number.isFinite(parsed.retryAfter)) {
        retryAfter = Math.max(1, Math.ceil(parsed.retryAfter));
      }
    } catch {
      /* non-JSON error body: keep raw text. */
    }
  }
  const err = new Error(detail || fallback) as Error & { code?: string; retryAfter?: number };
  if (code) err.code = code;
  if (retryAfter !== undefined) err.retryAfter = retryAfter;
  return err;
}

/** Server `code` → localized string; falls back to the server detail text. */
function errorText(e: unknown): string {
  const err = e as (Error & { code?: string }) | null;
  const code = err?.code;
  if (code) {
    const key = `err.${code}`;
    const localized = t(key);
    if (localized !== key) return localized;
  }
  return err?.message || t("err.unknown");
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
  sliderState.value = { ...sliderState.value, [entityId]: "armed" };
  slideX.value = { ...slideX.value, [entityId]: 0 };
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
  const ok = await unlock(entityId);
  if (ok) {
    sliderState.value = { ...sliderState.value, [entityId]: "opened" };
    window.clearTimeout(openedTimer.value[entityId]);
    openedTimer.value[entityId] = window.setTimeout(() => {
      sliderState.value = { ...sliderState.value, [entityId]: "idle" };
      slideX.value = { ...slideX.value, [entityId]: 0 };
    }, 3000);
  } else {
    sliderState.value = { ...sliderState.value, [entityId]: "idle" };
    slideX.value = { ...slideX.value, [entityId]: 0 };
  }
}

onMounted(async () => {
  const slug = props.slug || slugFromLocation();
  deviceKey.value = getDeviceKey(slug);
  try {
    await fetchAccess(slug, deviceKey.value);
    if (info.value?.hasGeo) void requestGeo();
  } catch {
    notFound.value = true;
  } finally {
    loading.value = false;
  }
});

const slug = computed(() => props.slug || "");
const showRevoked = computed(() => !loading.value && !notFound.value && info.value !== null && !info.value.active);
const showExpired = computed(
  () => !loading.value && !notFound.value && info.value !== null && info.value.active && !info.value.valid,
);
const showContent = computed(
  () => !loading.value && !notFound.value && info.value !== null && info.value.active && info.value.valid,
);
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
  () => showContent.value && !info.value!.linkable && !info.value!.deviceRegistered && !linkDone.value,
);

async function linkDevice(password?: string) {
  if (linkCooldownLeft.value > 0) return;
  linking.value = true;
  linkError.value = "";
  try {
    const res = await fetch(apiUrl(`/api/giltza/guests/${encodeURIComponent(slug.value)}/devices`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey: deviceKey.value, ...(password ? { password } : {}) }),
    });
    if (!res.ok) throw codedError(await res.text().catch(() => ""), `HTTP ${res.status}`);
    linkDone.value = true;
    multiPassword.value = "";
    await fetchAccess(slug.value, deviceKey.value);
  } catch (e) {
    const err = e as Error & { code?: string; retryAfter?: number };
    const code = err?.code;
    if (code === "device_already_registered") {
      // Lost the race: someone else bound first — refresh to taken state.
      linkError.value = "";
      await fetchAccess(slug.value, deviceKey.value);
    } else {
      if (code === "rate_limited") startLinkCooldown(err.retryAfter ?? 60);
      linkError.value =
        code === "invalid_password" || code === "password_required"
          ? t("g.multi.fail", { error: errorText(e) })
          : t("g.unlinked.fail", { error: errorText(e) });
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

async function unlock(entityId: string): Promise<boolean> {
  if (openCooldownLeft.value > 0) return false;
  opening.value = { ...opening.value, [entityId]: true };
  openMessage.value = "";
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
          openMessage.value = t("g.geo.denied");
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
    openMessage.value = t("g.opened");
    try {
      await fetchAccess(slug.value, deviceKey.value);
    } catch {
      /* counter refresh is best-effort. */
    }
    return true;
  } catch (e) {
    const code = (e as Error & { code?: string })?.code;
    if (code === "outside_area") {
      geoAlert.value = true;
    } else if (code === "entity_exhausted") {
      try {
        await fetchAccess(slug.value, deviceKey.value);
      } catch {
        /* refresh is best-effort. */
      }
      openMessage.value = errorText(e);
    } else if (code === "rate_limited") {
      startOpenCooldown(rateRetryAfter ?? 60);
      openMessage.value = t("g.openFail", { error: errorText(e) });
    } else {
      openMessage.value = t("g.openFail", { error: errorText(e) });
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
  return t(key, { n: entity.remaining ?? 0, max: entity.maxUses ?? 0 });
}

/** G08: etiqueta/icono/tono por dominio+estado desde el mapper centralizado. */
function entityPres(entity: GuestEntity): DevicePresentation {
  return presentDevice(entity);
}

const showEntities = computed(
  () => showContent.value && info.value !== null && (info.value.deviceRegistered || linkDone.value),
);

/** Aviso de fuera de área tras deslizar: nunca revela dónde hay que estar. */
const geoAlert = ref(false);
</script>

<template>
  <main class="guest-page">
    <header class="guest-header">
      <a class="brand" :href="apiUrl('/')"><img class="brand-logo brand-logo-light" :src="logoUrl" alt="giltza" width="32" height="32" /><img class="brand-logo brand-logo-dark" :src="apiUrl('/giltza-dark.svg')" alt="" aria-hidden="true" width="32" height="32" /><span>giltza<span class="brand-dot">.</span></span></a>
      <span class="secure-label"><Icon name="shield-check" :size="15" /> {{ t("g.demo") }}</span>
    </header>
    <section class="guest-content">
      <div v-if="loading" class="guest-card">
        <h1>{{ t("g.loading") }}</h1>
      </div>
      <div v-else-if="notFound" class="guest-card">
        <span class="guest-icon denied"><Icon name="link-2" :size="22" /></span>
        <h1>{{ t("g.notfound.title") }}</h1>
        <p>{{ t("g.notfound.body") }}</p>
      </div>
      <div v-else-if="showRevoked" class="guest-card">
        <span class="guest-icon denied"><Icon name="shield-off" :size="22" /></span>
        <h1>{{ t("g.revoked.title") }}</h1>
        <p>{{ t("g.revoked.body") }}</p>
      </div>
      <div v-else-if="showExpired" class="guest-card">
        <span class="guest-icon denied"><Icon name="clock-3" :size="22" /></span>
        <h1>{{ t("g.expired.title") }}</h1>
        <p>{{ t("g.expired.body") }}</p>
      </div>
      <div v-else-if="showTaken" class="guest-card">
        <span class="guest-icon denied"><Icon name="smartphone" :size="22" /></span>
        <h1>{{ t("g.taken.title") }}</h1>
        <p>{{ t("g.taken.body") }}</p>
      </div>
      <template v-else-if="showContent && info">
        <h1>{{ t("g.hello", { name: info.guestName }) }}</h1>
        <p class="guest-lead">{{ t("g.lead") }}</p>
        <div v-if="info.hasGeo" class="guest-geo" :class="`geo-${geoStatus}`">
          <span v-if="geoStatus === 'loading'" class="scan-indicator" aria-hidden="true" />
          <Icon v-else-if="geoStatus === 'granted'" name="check" :size="15" />
          <Icon v-else-if="geoStatus === 'denied'" name="x" :size="15" />
          <Icon v-else name="map-pin" :size="14" />
          <span>{{ geoBannerText }}</span>
          <button v-if="geoStatus === 'denied'" class="text-button" type="button" @click="requestGeo()">{{ t("g.geo.retry") }}</button>
        </div>
        <div v-if="showLinkWarning" class="guest-card">
          <div class="guest-card-head">
            <span class="guest-icon denied"><Icon name="shield-check" :size="21" /></span>
            <span><strong>{{ t("g.unlinked.title") }}</strong><small>{{ t("g.unlinked.body") }}</small></span>
          </div>
          <button class="unlock-button" type="button" :disabled="linking || linkCooldownLeft > 0" @click="linkDevice()">
            <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.unlinked.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.unlinked.link") }}
          </button>
          <div v-if="linkError" class="guest-expiry"><span>{{ linkError }}</span></div>
        </div>
        <div v-if="showMultiLink" class="guest-card">
          <div class="guest-card-head">
            <span class="guest-icon"><Icon name="key-round" :size="21" /></span>
            <span><strong>{{ t("g.multi.title") }}</strong><small>{{ t("g.multi.body") }}</small></span>
          </div>
          <label class="guest-pw-field">{{ t("g.multi.pwLabel") }}
            <input
              v-model="multiPassword"
              type="password"
              autocomplete="current-password"
              :placeholder="t('g.multi.pwPh')"
              @keyup.enter="linkDevice(multiPassword)"
            />
          </label>
          <button class="unlock-button" type="button" :disabled="linking || linkCooldownLeft > 0 || !multiPassword" @click="linkDevice(multiPassword)">
            <Icon name="key-round" :size="17" /> {{ linkCooldownLeft > 0 ? t("g.multi.wait", { n: linkCooldownLeft }) : linking ? t("g.pairing") : t("g.multi.link") }}
          </button>
          <div v-if="linkError" class="guest-expiry"><span>{{ linkError }}</span></div>
        </div>
        <template v-if="showEntities">
        <div v-for="entity in info!.entities" :key="entity.entity_id" class="guest-card">
          <div class="guest-card-head">
            <span class="guest-icon"><Icon :name="entityPres(entity).icon" :size="21" /></span>
            <span><strong>{{ entity.name }}</strong><span :class="`guest-ready tone-${entityPres(entity).tone}`"><span class="live-dot" :class="{ 'is-unknown': !entityPres(entity).knownState }" /> {{ t(entityPres(entity).labelKey) }}</span></span>
          </div>
          <div v-if="isExhausted(entity)" class="guest-expiry"><span>{{ exhaustedText(entity) }}</span></div>
          <div v-else-if="typeof entity.maxUses === 'number' && (entity.remaining ?? 0) > 0" class="guest-expiry"><span>{{ remainingText(entity) }}</span></div>
          <button
            v-if="sliderMode(entity.entity_id) === 'idle'"
            class="unlock-button"
            type="button"
            :disabled="!!opening[entity.entity_id] || (!info.deviceRegistered && !linkDone) || (info.hasGeo && geoStatus !== 'granted') || isExhausted(entity) || openCooldownLeft > 0"
            @click="armSlider(entity.entity_id)"
          >
            <Icon :name="entityPres(entity).icon" :size="17" /> {{ openCooldownLeft > 0 ? t("g.open.wait", { n: openCooldownLeft }) : t(entityPres(entity).actionLabelKey) }}
          </button>
          <div
            v-else-if="sliderMode(entity.entity_id) === 'armed' && !isExhausted(entity)"
            :ref="(el) => { sliderTrack[entity.entity_id] = el as HTMLElement | null }"
            class="slide-track"
            :class="{ sliding: !!sliding[entity.entity_id] }"
          >
            <div class="slide-fill" :style="{ width: `${(slideX[entity.entity_id] ?? 0) + 52}px` }"></div>
            <span class="slide-label">{{ t("g.slide") }}</span>
            <div
              class="slide-knob"
              :class="{ busy: !!opening[entity.entity_id] }"
              :style="{ transform: `translateX(${slideX[entity.entity_id] ?? 0}px)` }"
              @pointerdown="(e) => slideStart(entity.entity_id, e)"
              @pointermove="(e) => slideMove(entity.entity_id, e)"
              @pointerup="() => slideEnd(entity.entity_id)"
              @pointercancel="() => slideEnd(entity.entity_id)"
            >
              <span v-if="!!opening[entity.entity_id]" class="slide-spinner" aria-hidden="true" />
              <Icon v-else :name="entityPres(entity).icon" :size="18" />
            </div>
          </div>
          <button v-else class="unlock-button" type="button" disabled>
            <Icon name="check" :size="17" /> {{ t("g.openedBtn") }}
          </button>
          <div class="guest-expiry"><Icon name="clock-3" :size="14" /><span>{{ localizedExpiryLabel }}</span></div>
        </div>
        </template>
        <div v-if="openMessage" class="guest-expiry"><span>{{ openMessage }}</span></div>
        <div class="guest-trust">
          <span class="trust-mark"><Icon name="check" :size="14" /></span>
          <span
            ><strong>{{ info.deviceRegistered || linkDone ? t("g.paired") : t("g.pairing") }}</strong
            ><small>{{ linkDone ? t("g.unlinked.done") : t("g.pairNote") }}</small></span
          >
        </div>
      </template>
    </section>
    <div v-if="geoAlert" class="qr-overlay" @click.self="geoAlert = false">
      <div class="qr-dialog" role="alertdialog" aria-modal="true" :aria-label="t('g.geo.outsideTitle')">
        <div class="qr-heading">
          <div>
            <strong>{{ t("g.geo.outsideTitle") }}</strong>
            <p>{{ t("g.geo.outsideBody") }}</p>
          </div>
          <button class="close-button" type="button" :aria-label="t('g.geo.ok')" @click="geoAlert = false"><Icon name="x" :size="18" /></button>
        </div>
        <div class="qr-actions">
          <button class="primary-button" type="button" @click="geoAlert = false">{{ t("g.geo.ok") }}</button>
        </div>
      </div>
    </div>
    <footer class="guest-footer">
      <span>
        <button
          type="button"
          class="text-button"
          :title="t('g.lang.switch')"
          :aria-label="t('g.lang.switch')"
          @click="toggleLang"
        >
          {{ lang === "es" ? "EN" : "ES" }}
        </button>
      </span>
      <span>
        <span>Powered by <a href="https://github.com/mikelgmh/giltza" target="_blank" rel="noopener"><strong>giltza.</strong></a></span>
      </span>
    </footer>
  </main>
</template>
