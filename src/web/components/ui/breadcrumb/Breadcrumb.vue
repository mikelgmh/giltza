<script setup lang="ts">
import { Primitive } from "reka-ui";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  as: { type: String, default: "nav" },
  class: { type: String, default: undefined },
});
</script>

<template>
  <Primitive data-slot="breadcrumb" :as="props.as" :aria-label="props.as === 'nav' ? 'breadcrumb' : undefined" :class="cn('', props.class)">
    <slot />
  </Primitive>
</template>
