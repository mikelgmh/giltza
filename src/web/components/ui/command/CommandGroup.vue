<script setup lang="ts">
import { computed, ref } from "vue";
import { useId } from "reka-ui";
import { cn } from "@/web/lib/utils";
import { provideCommandGroupContext, useCommand } from "./context";

const props = defineProps({
  heading: { type: String, default: undefined },
  class: { type: String, default: undefined },
});

const id = useId();
provideCommandGroupContext({ id });

const { filterState } = useCommand();
const visible = computed(() => !filterState.search || filterState.filtered.groups.has(id));
const itemsRef = ref<HTMLElement | null>(null);
void itemsRef;
</script>

<template>
  <div v-if="visible" data-slot="command-group" role="presentation" :class="cn('[&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium', props.class)">
    <div v-if="heading" cmdk-group-heading="">{{ heading }}</div>
    <div role="group">
      <slot />
    </div>
  </div>
</template>
