<script setup lang="ts">
import { SelectSeparator } from "reka-ui";
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <SelectSeparator data-slot="select-separator" :class="cn('bg-border pointer-events-none -mx-1 my-1 h-px', props.class)" />
</template>
