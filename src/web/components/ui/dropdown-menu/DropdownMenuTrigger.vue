<script setup lang="ts">
import { DropdownMenuTrigger } from "reka-ui";
const props = defineProps({
  asChild: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
});
</script>

<template>
  <DropdownMenuTrigger data-slot="dropdown-menu-trigger" :as-child="props.asChild" :disabled="props.disabled"><slot /></DropdownMenuTrigger>
</template>
