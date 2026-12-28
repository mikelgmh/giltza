<script setup lang="ts">
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Map as MapLibreMap } from "maplibre-gl";
import { Map, MapControls, MapMarker, MarkerContent, useMap } from "./ui/map";
import Icon from "./Icon.vue";
import { useI18n } from "../lib/i18n";
import { motionDuration } from "../lib/reduced-motion";

/**
 * Geo-point picker built on mapcn-vue (MapLibre): click moves the marker,
 * the marker is draggable, and the editable radius renders as a circle.
 * Emits `move` with the new WGS84 point; the parent owns lat/lng/radius state.
 */

const props = defineProps<{
  lat: number | null;
  lng: number | null;
  radius: number;
}>();

const emit = defineEmits<{
  move: [point: { lat: number; lng: number }];
}>();

const MADRID: [number, number] = [-3.7038, 40.4168];

const hasPoint = computed(
  () =>
    typeof props.lat === "number" &&
    Number.isFinite(props.lat) &&
    typeof props.lng === "number" &&
    Number.isFinite(props.lng),
);

const markerLng = computed(() => (hasPoint.value ? (props.lng as number) : MADRID[0]));
const markerLat = computed(() => (hasPoint.value ? (props.lat as number) : MADRID[1]));
const initialCenter = computed<[number, number]>(() =>
  hasPoint.value ? [props.lng as number, props.lat as number] : MADRID,
);

const mapRef = ref<{ map?: MapLibreMap | null } | null>(null);
const { t } = useI18n();

/* ── Position announcement (X04): every path that fixes a point (search
 * pick, map click/drag, "use my location", or the parent's numeric inputs)
 * lands here via the lat/lng props, so one watcher announces all of them
 * in a polite live region. Debounced so typing coordinates in the numeric
 * inputs does not announce every intermediate value. ── */
const positionAnnouncement = ref("");
let announceTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  [() => props.lat, () => props.lng],
  ([lat, lng]) => {
    if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (announceTimer) clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      positionAnnouncement.value = t("c.form.geoFixed", {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
      });
    }, 600);
  },
);

/* ── Place search (Photon, no API key) ── */
interface PhotonProperties {
  osm_type?: string;
  osm_id?: number;
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  suburb?: string;
  state?: string;
  country?: string;
}
interface PhotonFeature {
  type: string;
  properties: PhotonProperties;
  geometry: { type: string; coordinates: [number, number] };
}

const searchWrapRef = ref<HTMLElement | null>(null);
const query = ref("");
const results = ref<PhotonFeature[]>([]);
const searching = ref(false);
const searchError = ref(false);
const showResults = ref(false);
const activeIndex = ref(-1);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchAbort: AbortController | null = null;

function placeTitle(p: PhotonProperties): string {
  const streetLine = [p.street, p.housenumber].filter(Boolean).join(" ");
  return p.name ?? streetLine ?? p.city ?? p.town ?? p.village ?? p.hamlet ?? p.state ?? "";
}

function placeSubtitle(p: PhotonProperties): string {
  const title = placeTitle(p);
  const streetLine = [p.street, p.housenumber].filter(Boolean).join(" ");
  const locality = p.city ?? p.town ?? p.village ?? p.hamlet ?? p.suburb ?? p.state ?? "";
  return [streetLine, locality, p.country ?? ""].filter((s) => s && s !== title).join(" · ");
}

function closeResults(): void {
  showResults.value = false;
  activeIndex.value = -1;
}

function clearSearch(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  searchAbort?.abort();
  searchAbort = null;
  query.value = "";
  results.value = [];
  searchError.value = false;
  searching.value = false;
  closeResults();
}

async function runSearch(q: string): Promise<void> {
  searchAbort?.abort();
  const ctrl = new AbortController();
  searchAbort = ctrl;
  searching.value = true;
  searchError.value = false;
  try {
    const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5`, {
      signal: ctrl.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { features?: PhotonFeature[] };
    results.value = Array.isArray(data.features) ? data.features.slice(0, 5) : [];
    showResults.value = true;
    activeIndex.value = -1;
  } catch (e) {
    if ((e as Error)?.name === "AbortError") return;
    searchError.value = true;
    results.value = [];
    showResults.value = true;
  } finally {
    if (searchAbort === ctrl) {
      searchAbort = null;
      searching.value = false;
    }
  }
}

function onSearchInput(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  searchError.value = false;
  const q = query.value.trim();
  if (q.length < 3) {
    searchAbort?.abort();
    searchAbort = null;
    results.value = [];
    searching.value = false;
    closeResults();
    return;
  }
  debounceTimer = setTimeout(() => void runSearch(q), 350);
}

function selectResult(f: PhotonFeature): void {
  const [lon, lat] = f.geometry.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const title = placeTitle(f.properties);
  if (title) query.value = title;
  results.value = [];
  closeResults();
  emit("move", { lat: Number(lat.toFixed(6)), lng: Number(lon.toFixed(6)) });
  flyTo(Number(lat.toFixed(6)), Number(lon.toFixed(6)));
}

function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key === "ArrowDown" && showResults.value && results.value.length > 0) {
    e.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % results.value.length;
  } else if (e.key === "ArrowUp" && showResults.value && results.value.length > 0) {
    e.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + results.value.length) % results.value.length;
  } else if (e.key === "Enter" && showResults.value && results.value.length > 0) {
    e.preventDefault();
    const pick = results.value[activeIndex.value] ?? results.value[0];
    if (pick) selectResult(pick);
  } else if (e.key === "Escape" && showResults.value) {
    // Escape consumido: cierra solo los resultados. stopPropagation
    // para que no burbujee hasta el trap del diálogo (que cerraría la
    // modal o abriría el confirm de descarte), y preventDefault para
    // que el UA no borre el texto del input type=search (su acción por
    // defecto al Escape es vaciar el campo). Sin resultados abiertos
    // no se intercepta: el Escape sigue su curso normal hacia el trap.
    e.preventDefault();
    e.stopPropagation();
    closeResults();
  }
}

function onDocumentClick(e: MouseEvent): void {
  const el = searchWrapRef.value;
  if (el && !el.contains(e.target as Node)) closeResults();
}

onMounted(() => document.addEventListener("click", onDocumentClick));
onBeforeUnmount(() => {
  document.removeEventListener("click", onDocumentClick);
  if (debounceTimer) clearTimeout(debounceTimer);
  if (announceTimer) clearTimeout(announceTimer);
  searchAbort?.abort();
});

/** Center the view on a point (used after search pick / "use my location"). */
function flyTo(lat: number, lng: number): void {
  // Map.vue exposes the raw instance via defineExpose (Vue unwraps the ref),
  // so mapRef.value.map is already the MapLibre map (or null/undefined).
  mapRef.value?.map?.flyTo({ center: [lng, lat], zoom: 16, duration: motionDuration(800) });
}

defineExpose({ flyTo });

/** Inner bridge (must render inside <Map>): click-to-move + radius circle. */
const GeoBridge = defineComponent({
  emits: {
    pick: (_p: { lat: number; lng: number }) => true,
  },
  setup(_, { emit: emitBridge }) {
    const { map, isLoaded } = useMap();
    let cleanup: (() => void) | null = null;

    const SRC = "giltza-geo-radius";
    const FILL = "giltza-geo-radius-fill";
    const LINE = "giltza-geo-radius-line";

    /** Destination point on a sphere: small-radius circle, no extra deps. */
    function ring(lat: number, lng: number, radiusM: number): Array<[number, number]> {
      const R = 6371000;
      const latR = (lat * Math.PI) / 180;
      const lngR = (lng * Math.PI) / 180;
      const ang = radiusM / R;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < 64; i++) {
        const b = (i / 64) * 2 * Math.PI;
        const la2 = Math.asin(
          Math.sin(latR) * Math.cos(ang) + Math.cos(latR) * Math.sin(ang) * Math.cos(b),
        );
        const lo2 =
          lngR +
          Math.atan2(
            Math.sin(b) * Math.sin(ang) * Math.cos(latR),
            Math.cos(ang) - Math.sin(latR) * Math.sin(la2),
          );
        pts.push([(lo2 * 180) / Math.PI, (la2 * 180) / Math.PI]);
      }
      pts.push(pts[0] as [number, number]);
      return pts;
    }

    function syncRadius(m: MapLibreMap): void {
      const { lat, lng, radius } = props as unknown as {
        lat: number | null;
        lng: number | null;
        radius: number;
      };
      const ok =
        typeof lat === "number" &&
        Number.isFinite(lat) &&
        typeof lng === "number" &&
        Number.isFinite(lng) &&
        typeof radius === "number" &&
        Number.isFinite(radius) &&
        radius > 0;
      const data = {
        type: "FeatureCollection",
        features: ok
          ? [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "Polygon", coordinates: [ring(lat as number, lng as number, radius)] },
              },
            ]
          : [],
      } as unknown as GeoJSON.FeatureCollection;
      try {
        const src = m.getSource(SRC) as unknown as { setData(d: unknown): void } | undefined;
        if (!src) {
          m.addSource(SRC, { type: "geojson", data });
          m.addLayer({
            id: FILL,
            type: "fill",
            source: SRC,
            paint: { "fill-color": "#171717", "fill-opacity": 0.08 },
          });
          m.addLayer({
            id: LINE,
            type: "line",
            source: SRC,
            paint: { "line-color": "#171717", "line-width": 1.5 },
          });
        } else {
          src.setData(data);
        }
      } catch {
        // Style not ready yet (e.g. theme switch): retried on next sync.
      }
    }

    watch(
      [map, isLoaded, () => props.lat, () => props.lng, () => props.radius],
      ([m, loaded]) => {
        cleanup?.();
        cleanup = null;
        if (!m || !loaded) return;
        const mm = m as MapLibreMap;
        syncRadius(mm);
        const onClick = (e: { lngLat: { lng: number; lat: number } }) => {
          emitBridge("pick", {
            lat: Number(e.lngLat.lat.toFixed(6)),
            lng: Number(e.lngLat.lng.toFixed(6)),
          });
        };
        mm.on("click", onClick as never);
        cleanup = () => {
          try {
            mm.off("click", onClick as never);
            if (mm.getLayer(LINE)) mm.removeLayer(LINE);
            if (mm.getLayer(FILL)) mm.removeLayer(FILL);
            if (mm.getSource(SRC)) mm.removeSource(SRC);
          } catch {
            // Already removed with the style/map teardown.
          }
        };
      },
    );

    onBeforeUnmount(() => {
      cleanup?.();
      cleanup = null;
    });

    return () => null;
  },
});

function onPick(p: { lat: number; lng: number }): void {
  emit("move", p);
}

function onDragEnd(p: { lng: number; lat: number }): void {
  emit("move", { lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) });
}

function onLocate(coords: { longitude: number; latitude: number }): void {
  const lat = Number(coords.latitude.toFixed(6));
  const lng = Number(coords.longitude.toFixed(6));
  emit("move", { lat, lng });
  flyTo(lat, lng);
}
</script>

<template>
  <div ref="searchWrapRef" class="geo-search-wrap">
    <div class="geo-search">
      <Icon name="search" :size="15" />
      <input
        v-model="query"
        type="search"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('c.form.geoSearchPh')"
        :aria-label="t('c.form.geoSearchLabel')"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="showResults ? 'true' : 'false'"
        aria-controls="geo-search-listbox"
        :aria-activedescendant="showResults && activeIndex >= 0 && results[activeIndex] ? `geo-search-option-${activeIndex}` : undefined"
        @input="onSearchInput"
        @focus="query.trim().length >= 3 && (results.length > 0 || searchError) ? (showResults = true) : undefined"
        @keydown="onSearchKeydown"
      />
      <span v-if="searching" class="scan-indicator geo-search-spinner" aria-hidden="true" />
      <button
        v-else-if="query"
        type="button"
        class="geo-search-clear"
        :aria-label="t('c.form.geoClear')"
        :title="t('c.form.geoClear')"
        @click="clearSearch"
      >
        <Icon name="x" :size="14" />
      </button>
    </div>
    <ul
      v-if="showResults"
      id="geo-search-listbox"
      class="geo-search-results"
      role="listbox"
      :aria-label="t('c.form.geoSearchLabel')"
    >
      <li v-if="searching" class="geo-search-state" role="option" aria-selected="false">
        {{ t("c.form.geoSearching") }}
      </li>
      <li v-else-if="searchError" class="geo-search-state geo-search-error" role="option" aria-selected="false">
        {{ t("c.form.geoSearchError") }}
      </li>
      <li v-else-if="results.length === 0" class="geo-search-state" role="option" aria-selected="false">
        {{ t("c.form.geoNoResults") }}
      </li>
      <li v-for="(f, i) in results" :key="`${f.properties.osm_type ?? ''}-${f.properties.osm_id ?? ''}-${i}`">
        <button
          :id="`geo-search-option-${i}`"
          type="button"
          role="option"
          tabindex="-1"
          :aria-selected="i === activeIndex ? 'true' : 'false'"
          :class="i === activeIndex ? 'geo-search-option active' : 'geo-search-option'"
          @mousedown.prevent="selectResult(f)"
          @mousemove="activeIndex = i"
        >
          <strong>{{ placeTitle(f.properties) || "—" }}</strong>
          <small v-if="placeSubtitle(f.properties)">{{ placeSubtitle(f.properties) }}</small>
        </button>
      </li>
      <li class="geo-search-attrib">{{ t("c.form.geoAttribution") }}</li>
    </ul>
  </div>
  <div class="geo-map">
    <Map
      ref="mapRef"
      :aria-label="t('c.form.geoMapLabel')"
      theme="light"
      :center="initialCenter"
      :zoom="hasPoint ? 16 : 12"
      :scroll-zoom="true"
    >
      <MapControls position="top-right" :show-locate="true" @locate="onLocate" />
      <GeoBridge @pick="onPick" />
      <MapMarker
        v-if="hasPoint"
        :longitude="markerLng"
        :latitude="markerLat"
        :draggable="true"
        @dragend="onDragEnd"
      >
        <MarkerContent>
          <div class="geo-pin" role="img" :aria-label="t('c.form.geoFixed', { lat: markerLat, lng: markerLng })" />
        </MarkerContent>
      </MapMarker>
    </Map>
  </div>
  <p class="sr-only" role="status">{{ positionAnnouncement }}</p>
</template>
