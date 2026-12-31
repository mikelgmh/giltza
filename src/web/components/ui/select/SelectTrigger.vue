<script setup lang="ts">
import { SelectIcon, SelectTrigger } from "reka-ui";
import { ChevronDown } from "lucide-vue-next";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  disabled: { type: Boolean, default: false },
  class: { type: String, default: undefined },
});
</script>

<template>
  <SelectTrigger
    data-slot="select-trigger"
    :disabled="props.disabled"
    :class="cn('border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*=&quot;text-&quot;])]:text-muted-foreground focus:border-ring focus:ring-ring/50 flex h-[44px] w-full items-center justify-between gap-2 rounded-[12px] border bg-card px-[13px] py-2 text-sm whitespace-nowrap shadow-none transition-[color,box-shadow] outline-none focus:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 dark:bg-input/30 dark:hover:bg-input/50', props.class)"
  >
    <slot />
    <SelectIcon as-child>
      <ChevronDown class="size-4 opacity-50" />
    </SelectIcon>
  </SelectTrigger>
</template>
