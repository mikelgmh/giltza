<script setup lang="ts">
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <span data-slot="breadcrumb-page" role="link" aria-current="page" aria-disabled="true" :class="cn('text-foreground font-normal', props.class)">
    <slot />
  </span>
</template>
