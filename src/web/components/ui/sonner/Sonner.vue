<script lang="ts" setup>
import "vue-sonner/style.css"
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon, XIcon } from "@lucide/vue"
import { cn } from "cn"
import { Toaster as Sonner } from "vue-sonner"

// Runtime prop declarations (same names/kinds as vue-sonner's ToasterProps)
// instead of the type-based defineProps<ToasterProps>() from upstream: the
// dev compiler cannot resolve imported types here ("No fs option provided
// to compileScript"), which breaks every page importing this wrapper in dev.
const props = defineProps({
  id: { type: String, default: undefined },
  invert: { type: Boolean, default: undefined },
  theme: { type: String, default: undefined },
  position: { type: String, default: undefined },
  closeButtonPosition: { type: String, default: undefined },
  hotkey: { type: Array, default: undefined },
  richColors: { type: Boolean, default: undefined },
  expand: { type: Boolean, default: undefined },
  duration: { type: Number, default: undefined },
  gap: { type: [Number, String], default: undefined },
  visibleToasts: { type: Number, default: undefined },
  closeButton: { type: Boolean, default: undefined },
  toastOptions: { type: Object, default: undefined },
  class: { type: String, default: undefined },
  style: { type: [String, Object], default: undefined },
  offset: { type: [String, Number, Object], default: undefined },
  mobileOffset: { type: [String, Number, Object], default: undefined },
  dir: { type: String, default: undefined },
  swipeDirections: { type: Array, default: undefined },
  icons: { type: Object, default: undefined },
  containerAriaLabel: { type: String, default: undefined },
})
</script>

<template>
  <Sonner
    :class="cn('toaster group', props.class)"
    :style="{
      '--normal-bg': 'var(--popover)',
      '--normal-text': 'var(--popover-foreground)',
      '--normal-border': 'var(--border)',
      '--border-radius': 'var(--radius)',
    }"
    v-bind="props"
  >
    <template #success-icon>
      <CircleCheckIcon class="size-4" />
    </template>
    <template #info-icon>
      <InfoIcon class="size-4" />
    </template>
    <template #warning-icon>
      <TriangleAlertIcon class="size-4" />
    </template>
    <template #error-icon>
      <OctagonXIcon class="size-4" />
    </template>
    <template #loading-icon>
      <div>
        <Loader2Icon class="size-4 animate-spin" />
      </div>
    </template>
    <template #close-icon>
      <XIcon class="size-4" />
    </template>
  </Sonner>
</template>
