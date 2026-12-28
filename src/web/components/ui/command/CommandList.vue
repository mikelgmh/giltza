<script setup lang="ts">
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined }, id: { type: String, default: undefined } });
</script>

<template>
  <div :id="props.id" data-slot="command-list" :class="cn('max-h-[300px] overflow-y-auto overflow-x-hidden p-1', props.class)">
    <slot />
  </div>
</template>
