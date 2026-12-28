<script setup lang="ts">
import { cn } from "@/web/lib/utils";
const props = defineProps<{ class?: string }>();
</script>

<template>
  <div data-slot="card-title" :class="cn('leading-none font-semibold', props.class)"><slot /></div>
</template>
