<script setup lang="ts">
import { PopoverContent, PopoverPortal } from "reka-ui";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  side: { type: String, default: "bottom" },
  align: { type: String, default: "center" },
  sideOffset: { type: Number, default: 4 },
  alignOffset: { type: Number, default: 0 },
  collisionPadding: { type: Number, default: 0 },
  avoidCollisions: { type: Boolean, default: true },
  lockFocus: { type: Boolean, default: false },
  class: { type: String, default: undefined },
});
</script>

<template>
  <PopoverPortal>
    <PopoverContent
      @open-auto-focus.prevent
      data-slot="popover-content"
      :side="props.side as any"
      :align="props.align as any"
      :side-offset="props.sideOffset"
      :align-offset="props.alignOffset"
      :collision-padding="props.collisionPadding"
      :avoid-collisions="props.avoidCollisions"
      :lock-focus="props.lockFocus"
      :class="cn('bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 w-72 rounded-md border p-0 shadow-md outline-none', props.class)"
    >
      <slot />
    </PopoverContent>
  </PopoverPortal>
</template>
