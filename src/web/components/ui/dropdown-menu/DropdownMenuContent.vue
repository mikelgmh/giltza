<script setup lang="ts">
import { DropdownMenuContent, DropdownMenuPortal } from "reka-ui";
import { cn } from "@/web/lib/utils";
const props = defineProps({
  side: { type: String, default: "bottom" },
  align: { type: String, default: "center" },
  sideOffset: { type: Number, default: 4 },
  alignOffset: { type: Number, default: 0 },
  collisionPadding: { type: Number, default: 0 },
  avoidCollisions: { type: Boolean, default: true },
  sticky: { type: String, default: "partial" },
  class: { type: String, default: undefined },
});
</script>

<template>
  <DropdownMenuPortal>
    <DropdownMenuContent
      data-slot="dropdown-menu-content"
      :side="props.side as any"
      :align="props.align as any"
      :side-offset="props.sideOffset"
      :align-offset="props.alignOffset"
      :collision-padding="props.collisionPadding"
      :avoid-collisions="props.avoidCollisions"
      :sticky="props.sticky as any"
      :class="
        cn(
          'bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-[8rem] origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md border p-1 shadow-md',
          props.class,
        )
      "
    >
      <slot />
    </DropdownMenuContent>
  </DropdownMenuPortal>
</template>
