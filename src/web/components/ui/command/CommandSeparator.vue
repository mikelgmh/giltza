<script setup lang="ts">
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <div data-slot="command-separator" role="separator" :class="cn('bg-border -mx-1 h-px', props.class)" />
</template>
