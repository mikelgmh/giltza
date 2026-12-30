<script setup lang="ts">
import { computed } from "vue";
import { Map, MapMarker, MarkerContent } from "./ui/map";
import { useI18n } from "../lib/i18n";

/**
 * Request context of a pending opening request (owner prototype): client
 * IP, browser/OS, linked device and — only when the access has geofencing
 * enabled — the GPS fix captured at request time, with its distance to the
 * access point and a map. With geofencing off the location row and the map
 * never render, whatever the payload carries; with geofencing on but no
 * fix stored, the row degrades to a plain "no GPS location" note and no
 * map is mounted. Every field is optional: legacy requests render what
 * exists and omit the rest.
 */
export interface RequestContextData {
  ip?: string | null;
  browser?: string | null;
  os?: string | null;
  deviceLabel?: string | null;
  hasGeo?: boolean | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoAccuracy?: number | null;
  distanceM?: number | null;
}

const props = withDefaults(defineProps<RequestContextData>(), {
  ip: null,
  browser: null,
  os: null,
  deviceLabel: null,
  hasGeo: false,
  geoLat: null,
  geoLng: null,
  geoAccuracy: null,
  distanceM: null,
});
const { t, lang } = useI18n();

const agentLabel = computed(() => [props.browser, props.os].filter(Boolean).join(" · ") || null);
const hasCoords = computed(
  () =>
    typeof props.geoLat === "number" && Number.isFinite(props.geoLat) &&
    typeof props.geoLng === "number" && Number.isFinite(props.geoLng),
);
const showLocation = computed(() => Boolean(props.hasGeo));

const locale = computed(() => {
  const map: Record<string, string> = { es: "es-ES", en: "en-US", pt: "pt-PT", it: "it-IT", fr: "fr-FR", de: "de-DE", eu: "eu-ES", zh: "zh-CN", ja: "ja-JP" };
  return map[lang.value] ?? "en-US";
});

function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  return `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(m / 1000)} km`;
}

const placeText = computed(() => {
  if (typeof props.distanceM === "number" && Number.isFinite(props.distanceM)) {
    return t("req.distanceFromDoor", { d: formatDistance(props.distanceM) });
  }
  if (hasCoords.value) return `${props.geoLat}, ${props.geoLng}`;
  return t("req.geoUnavailable");
});
const gpsText = computed(() => {
  if (!hasCoords.value) return t("req.geoUnavailable");
  return typeof props.geoAccuracy === "number" && Number.isFinite(props.geoAccuracy)
    ? t("req.gpsAccuracy", { n: Math.round(props.geoAccuracy) })
    : t("req.gpsNoAccuracy");
});
const hasAnyRow = computed(() =>
  Boolean(props.ip || agentLabel.value || props.deviceLabel || showLocation.value),
);
</script>

<template>
  <div v-if="hasAnyRow" class="grid gap-3">
    <dl class="m-0 grid grid-cols-2 gap-3 text-sm">
      <div v-if="ip">
        <dt class="text-xs text-muted-foreground">{{ t("req.ip") }}</dt>
        <dd class="m-0 font-mono">{{ ip }}</dd>
      </div>
      <div v-if="agentLabel">
        <dt class="text-xs text-muted-foreground">{{ t("req.browser") }}</dt>
        <dd class="m-0">{{ agentLabel }}</dd>
      </div>
      <div v-if="deviceLabel">
        <dt class="text-xs text-muted-foreground">{{ t("req.device") }}</dt>
        <dd class="m-0">{{ deviceLabel }}</dd>
      </div>
      <div v-if="showLocation" class="col-span-2">
        <dt class="text-xs text-muted-foreground">{{ t("req.location") }}</dt>
        <dd class="m-0">{{ placeText }}</dd>
        <dd class="m-0 text-xs" :class="hasCoords ? 'text-green-700' : 'text-amber-700'">{{ gpsText }}</dd>
      </div>
    </dl>
    <div v-if="showLocation && hasCoords" class="h-48 overflow-hidden rounded-lg border bg-muted">
      <Map theme="light" :center="[geoLng as number, geoLat as number]" :zoom="16" :scroll-zoom="false" :aria-label="t('req.location')">
        <MapMarker :longitude="geoLng as number" :latitude="geoLat as number">
          <MarkerContent>
            <span class="block size-4 rounded-full border-2 border-white bg-primary shadow-md" />
          </MarkerContent>
        </MapMarker>
      </Map>
    </div>
  </div>
</template>
