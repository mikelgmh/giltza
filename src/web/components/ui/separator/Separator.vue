<script setup lang="ts">
import { Separator } from "reka-ui";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  orientation: { type: String, default: "horizontal" },
  decorative: { type: Boolean, default: true },
  class: { type: String, default: undefined },
});
</script>

<template>
  <Separator
    data-slot="separator"
    :decorative="decorative"
    :orientation="orientation as any"
    :class="cn('bg-border shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px', props.class)"
  />
</template>
