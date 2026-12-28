<script setup lang="ts">
import { computed } from "vue";
import { cn } from "@/web/lib/utils";
import { useCommand } from "./context";

const props = defineProps({ class: { type: String, default: undefined } });
const { filterState } = useCommand();
const visible = computed(() => Boolean(filterState.search) && filterState.filtered.count === 0);
</script>

<template>
  <div v-if="visible" data-slot="command-empty" role="presentation" :class="cn('py-6 text-center text-sm', props.class)">
    <slot />
  </div>
</template>
