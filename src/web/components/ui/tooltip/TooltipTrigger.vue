<script setup lang="ts">
import { TooltipTrigger } from "reka-ui";
const props = defineProps({
  asChild: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
});
</script>

<template>
  <TooltipTrigger :as-child="props.asChild" :disabled="props.disabled"><slot /></TooltipTrigger>
</template>
