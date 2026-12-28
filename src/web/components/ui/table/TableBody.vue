<script setup lang="ts">
import { cn } from "@/web/lib/utils";

const props = defineProps<{ class?: string }>();
</script>

<template>
  <tbody data-slot="table-body" :class="cn('[&_tr:last-child]:border-0', props.class)"><slot /></tbody>
</template>
