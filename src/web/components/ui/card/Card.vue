<script setup lang="ts">
import { cn } from "@/web/lib/utils";
const props = defineProps<{ class?: string }>();
</script>

<template>
  <div data-slot="card" :class="cn('bg-card text-card-foreground flex flex-col gap-4 rounded-[21px] border py-5 shadow-none', props.class)"><slot /></div>
</template>
