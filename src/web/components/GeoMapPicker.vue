<script setup lang="ts">
import { computed, defineComponent, onBeforeUnmount, ref, watch } from "vue";
import type { Map as MapLibreMap } from "maplibre-gl";
import { Map, MapControls, MapMarker, MarkerContent, useMap } from "./ui/map";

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

const mapRef = ref<{ map: { value: MapLibreMap | null } } | null>(null);

/** Center the view on a point (used after "use my location"). */
function flyTo(lat: number, lng: number): void {
  mapRef.value?.map?.value?.flyTo({ center: [lng, lat], zoom: 16, duration: 800 });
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
            paint: { "fill-color": "#2F4A63", "fill-opacity": 0.14 },
          });
          m.addLayer({
            id: LINE,
            type: "line",
            source: SRC,
            paint: { "line-color": "#2F4A63", "line-width": 2, "line-opacity": 0.7 },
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
  emit("move", {
    lat: Number(coords.latitude.toFixed(6)),
    lng: Number(coords.longitude.toFixed(6)),
  });
}
</script>

<template>
  <div class="geo-map">
    <Map
      ref="mapRef"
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
          <div class="geo-pin" />
        </MarkerContent>
      </MapMarker>
    </Map>
  </div>
</template>
