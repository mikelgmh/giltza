<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  shallowRef,
  useAttrs,
  useTemplateRef,
  watch,
} from "vue";
import * as MapLibreGL from "maplibre-gl";
import { setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { apiUrl } from "@/web/lib/api";
import type { MapOptions, ProjectionSpecification, StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import { useI18n } from "@/web/lib/i18n";
import { cn } from "./cn";
import { MapContextKey } from "./context";
import { useResolvedTheme } from "./composables/use-resolved-theme";
import { getViewport } from "./utils";
import type { MapViewport, Theme } from "./types";

type MapStyleOption = string | StyleSpecification;

type MapStyles = {
  light?: MapStyleOption;
  dark?: MapStyleOption;
};

/**
 * Wrapper-only props. Native MapLibre options (center, zoom, scrollZoom,
 * interactive, ...) are passed through `$attrs` and forwarded as-is to the
 * `new MapLibreGL.Map(...)` constructor. They aren't declared here on purpose:
 * Vue's type-based defineProps coerces every optional `boolean` declaration to
 * `false` when absent, which silently disables MapLibre interactions.
 */
type Props = {
  /** Additional CSS classes for the map container */
  class?: string;
  /**
   * Theme for the map. If not provided, automatically detects system preference
   * (and watches `.dark` / `.light` class on `<html>`).
   */
  theme?: Theme;
  /** Custom map styles for light and dark themes. Overrides default Carto styles. */
  styles?: MapStyles;
  /** Map projection type. Use `{ type: "globe" }` for 3D globe view. */
  projection?: ProjectionSpecification;
  /**
   * Controlled viewport. Combined with `update:viewport` event, the map
   * becomes controlled (use `v-model:viewport`).
   */
  viewport?: Partial<MapViewport>;
  /** Show a loading indicator on the map */
  loading?: boolean;
  /** Accessible name for the map region container (X04). */
  ariaLabel?: string;
};

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<Props>(), {
  loading: false,
});

const attrs = useAttrs();

const emit = defineEmits<{
  "update:viewport": [viewport: MapViewport];
}>();

const defaultStyles = {
  dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  light: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
};

const containerRef = useTemplateRef<HTMLDivElement>("container");
const mapInstance = shallowRef<MapLibreGL.Map | null>(null);
const isLoaded = ref(false);
const isStyleLoaded = ref(false);
const loadTimedOut = ref(false);
const mapError = ref<string | null>(null);
let loadTimer: ReturnType<typeof setTimeout> | null = null;
let styleFallbackDone = false;
const FALLBACK_STYLE = "https://demotiles.maplibre.org/style.json";

const { t } = useI18n();

const resolvedTheme = useResolvedTheme(() => props.theme);

const isControlled = computed(() => props.viewport !== undefined);

const mapStyles = computed<Required<MapStyles>>(() => ({
  dark: props.styles?.dark ?? defaultStyles.dark,
  light: props.styles?.light ?? defaultStyles.light,
}));

const containerClass = computed(() => cn("relative h-full w-full", props.class));

let currentStyle: MapStyleOption | null = null;
let styleTimeout: ReturnType<typeof setTimeout> | null = null;
let internalUpdate = false; // Re-entrancy flag for controlled-viewport sync.

const clearStyleTimeout = () => {
  if (styleTimeout) {
    clearTimeout(styleTimeout);
    styleTimeout = null;
  }
};

const isLoadedAndStyleLoaded = computed(() => isLoaded.value && isStyleLoaded.value);

provide(MapContextKey, {
  map: mapInstance,
  isLoaded: isLoadedAndStyleLoaded,
});

defineExpose({
  /** The underlying MapLibre map instance (null until mounted). */
  map: mapInstance,
});

const RESERVED_ATTR_KEYS = new Set(["class", "style", "container"]);

const collectMapOptions = (): Partial<MapOptions> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    // Skip Vue event listeners (e.g. onClick) — they aren't MapLibre options.
    if (/^on[A-Z]/.test(key)) continue;
    if (RESERVED_ATTR_KEYS.has(key)) continue;
    out[key] = value;
  }
  // Merge controlled viewport last so it overrides any duplicate attrs.
  for (const [key, value] of Object.entries(props.viewport ?? {})) {
    if (value !== undefined) out[key] = value;
  }
  return out as Partial<MapOptions>;
};

onMounted(() => {
  if (!containerRef.value) return;

  loadTimedOut.value = false;
  if (loadTimer) clearTimeout(loadTimer);
  loadTimer = setTimeout(() => {
    loadTimedOut.value = true;
  }, 4000);

  const initialStyle = resolvedTheme.value === "dark" ? mapStyles.value.dark : mapStyles.value.light;
  currentStyle = initialStyle;

  let map: MapLibreGL.Map;
  try {
    // El worker debe empaquetarse explícito: sin esto Vite/Rolldown no emite
    // el worker y MapLibre falla con "Worker failed to load" (mapa negro).
    // La URL empaquetada es absoluta (/_astro/...): bajo ingress de HA hay
    // que prefijarla igual que apiUrl(), si no da 404 en producción.
    setWorkerUrl(apiUrl(maplibreWorkerUrl));
    map = new MapLibreGL.Map({
      container: containerRef.value,
      style: initialStyle,
      renderWorldCopies: false,
      attributionControl: { compact: true },
      ...collectMapOptions(),
    });
  } catch (e) {
    console.error("[map] WebGL/init failed:", e);
    mapError.value = "webgl";
    loadTimedOut.value = true;
    return;
  }

  const styleDataHandler = () => {
    clearStyleTimeout();
    styleTimeout = setTimeout(() => {
      isStyleLoaded.value = true;
      if (props.projection) {
        map.setProjection(props.projection);
      }
    }, 100);
  };
  const loadHandler = () => {
    isLoaded.value = true;
  };
  const handleMove = () => {
    if (internalUpdate) return;
    emit("update:viewport", getViewport(map));
  };

  map.on("load", loadHandler);
  map.on("styledata", styleDataHandler);
  map.on("move", handleMove);
  map.on("error", (e: unknown) => {
    console.error("[map] style/tile error:", e);
    const withStyle = e as { error?: unknown; sourceId?: unknown };
    if (!styleFallbackDone && currentStyle !== FALLBACK_STYLE) {
      styleFallbackDone = true;
      try {
        currentStyle = FALLBACK_STYLE;
        map.setStyle(FALLBACK_STYLE);
      } catch (err) {
        console.error("[map] fallback style failed:", err);
        mapError.value = "style";
      }
    } else if (withStyle?.error) {
      mapError.value = "tiles";
    }
  });
  mapInstance.value = map;
});

onBeforeUnmount(() => {
  clearStyleTimeout();
  if (loadTimer) {
    clearTimeout(loadTimer);
    loadTimer = null;
  }
  const map = mapInstance.value;
  if (map) {
    map.remove();
  }
  mapInstance.value = null;
  isLoaded.value = false;
  isStyleLoaded.value = false;
});

// Sync controlled viewport to map
watch(
  () => props.viewport,
  (next) => {
    const map = mapInstance.value;
    if (!map || !isControlled.value || !next) return;
    if (map.isMoving()) return;

    const current = getViewport(map);
    const target = {
      center: next.center ?? current.center,
      zoom: next.zoom ?? current.zoom,
      bearing: next.bearing ?? current.bearing,
      pitch: next.pitch ?? current.pitch,
    };

    if (
      target.center[0] === current.center[0] &&
      target.center[1] === current.center[1] &&
      target.zoom === current.zoom &&
      target.bearing === current.bearing &&
      target.pitch === current.pitch
    ) {
      return;
    }

    internalUpdate = true;
    map.jumpTo(target);
    internalUpdate = false;
  },
  { deep: true },
);

// Handle style change (theme switch / styles prop change)
watch([resolvedTheme, mapStyles], ([theme, styles]) => {
  const map = mapInstance.value;
  if (!map) return;

  const newStyle = theme === "dark" ? styles.dark : styles.light;
  if (currentStyle === newStyle) return;

  clearStyleTimeout();
  currentStyle = newStyle;
  isStyleLoaded.value = false;
  map.setStyle(newStyle, { diff: true });
});

// Sync projection if it changes after mount
watch(
  () => props.projection,
  (next) => {
    const map = mapInstance.value;
    if (!map || !next) return;
    map.setProjection(next);
  },
);
</script>

<template>
  <div ref="container" :class="containerClass" :role="ariaLabel ? 'region' : undefined" :aria-label="ariaLabel">
    <div
      v-if="(!isLoaded || loading) && !loadTimedOut"
      class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
    >
      <div class="bg-background/90 flex gap-1 rounded-full px-3 py-2 shadow">
        <span class="bg-muted-foreground/60 size-1.5 animate-pulse rounded-full" />
        <span class="bg-muted-foreground/60 size-1.5 animate-pulse rounded-full [animation-delay:150ms]" />
        <span class="bg-muted-foreground/60 size-1.5 animate-pulse rounded-full [animation-delay:300ms]" />
      </div>
    </div>
    <div
      v-if="mapError"
      class="pointer-events-none absolute inset-x-2 bottom-2 z-10 flex justify-center"
    >
      <div class="bg-background/95 rounded-md px-2 py-1 text-[10px] shadow">
        {{ t("c.map.error", { kind: mapError }) }}
      </div>
    </div>
    <slot v-if="mapInstance" />
  </div>
</template>
