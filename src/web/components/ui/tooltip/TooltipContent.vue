<script setup lang="ts">
import { TooltipContent, TooltipPortal } from "reka-ui";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  side: { type: String, default: "top" },
  align: { type: String, default: "center" },
  sideOffset: { type: Number, default: 0 },
  alignOffset: { type: Number, default: 0 },
  class: { type: String, default: undefined },
});
</script>

<template>
  <TooltipPortal>
    <TooltipContent
      data-slot="tooltip-content"
      :side="props.side as any"
      :align="props.align as any"
      :side-offset="props.sideOffset"
      :align-offset="props.alignOffset"
      :class="cn('bg-primary text-primary-foreground data-[state=delayed-open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=delayed-open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 w-fit origin-(--reka-tooltip-content-transform-origin) rounded-md px-3 py-1.5 text-xs text-balance shadow-md', props.class)"
    >
      <slot />
    </TooltipContent>
  </TooltipPortal>
</template>
