<script setup lang="ts">
import { DropdownMenuLabel } from "reka-ui";
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <DropdownMenuLabel data-slot="dropdown-menu-label" :class="cn('px-2 py-1.5 text-sm font-medium', props.class)"><slot /></DropdownMenuLabel>
</template>
