<script setup lang="ts">
import { cn } from "@/web/lib/utils";

const props = defineProps<{ class?: string }>();
</script>

<template>
  <td data-slot="table-cell" :class="cn('p-2 align-middle [&:has([role=checkbox])]:pr-0', props.class)"><slot /></td>
</template>
