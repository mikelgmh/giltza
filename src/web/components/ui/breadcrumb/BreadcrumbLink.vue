<script setup lang="ts">
import { Primitive } from "reka-ui";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  as: { type: String, default: "a" },
  href: { type: String, default: undefined },
  class: { type: String, default: undefined },
});
</script>

<template>
  <Primitive
    data-slot="breadcrumb-link"
    :as="props.as"
    :href="props.as === 'a' ? props.href : undefined"
    :class="cn('hover:text-foreground transition-colors', props.class)"
  >
    <slot />
  </Primitive>
</template>
