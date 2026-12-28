<script setup lang="ts">
import { cn } from "@/web/lib/utils";

const props = defineProps<{ class?: string }>();
</script>

<template>
  <th data-slot="table-head" :class="cn('h-10 px-2 text-left align-middle font-medium text-muted-foreground [&:has([role=checkbox])]:pr-0', props.class)"><slot /></th>
</template>
