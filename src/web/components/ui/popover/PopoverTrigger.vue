<script setup lang="ts">
import { PopoverTrigger } from "reka-ui";
const props = defineProps({
  asChild: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
});
</script>

<template>
  <PopoverTrigger :as-child="props.asChild" :disabled="props.disabled"><slot /></PopoverTrigger>
</template>
