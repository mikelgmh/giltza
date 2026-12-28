<script setup lang="ts">
import { ChevronRight } from "lucide-vue-next";
import { cn } from "@/web/lib/utils";
const props = defineProps({ class: { type: String, default: undefined } });
</script>

<template>
  <li data-slot="breadcrumb-separator" role="presentation" aria-hidden="true" :class="cn('[&>svg]:size-3.5', props.class)">
    <slot><ChevronRight /></slot>
  </li>
</template>
