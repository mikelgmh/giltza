<script setup lang="ts">
import { DropdownMenuSeparator } from "reka-ui";
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <DropdownMenuSeparator data-slot="dropdown-menu-separator" :class="cn('bg-border -mx-1 my-1 h-px', props.class)" />
</template>
