<script setup lang="ts">
import { TooltipProvider, TooltipRoot } from "reka-ui";

const props = defineProps({
  delayDuration: { type: Number, default: 0 },
  disableHoverableContent: { type: Boolean, default: false },
});
</script>

<template>
  <TooltipProvider :delay-duration="props.delayDuration" :disable-hoverable-content="props.disableHoverableContent">
    <TooltipRoot>
      <slot />
    </TooltipRoot>
  </TooltipProvider>
</template>
