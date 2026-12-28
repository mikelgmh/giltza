<script setup lang="ts">
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <div data-slot="select-label" :class="cn('px-2 py-1.5 text-sm font-medium', props.class)">
    <slot />
  </div>
</template>
