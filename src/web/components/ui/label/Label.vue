<script setup lang="ts">
import { Label, type LabelProps } from "reka-ui";
import { cn } from "@/web/lib/utils";

const props = defineProps<LabelProps & { class?: string }>();
</script>

<template>
  <Label
    data-slot="label"
    :for="props.for"
    :class="cn('flex items-center gap-2 text-sm leading-none font-medium select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50', props.class)"
  >
    <slot />
  </Label>
</template>
