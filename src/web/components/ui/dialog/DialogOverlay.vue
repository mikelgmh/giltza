<script setup lang="ts">
import { DialogOverlay, type DialogOverlayProps } from "reka-ui";
import { cn } from "@/web/lib/utils";
const props = defineProps<DialogOverlayProps & { class?: string }>();
</script>

<template>
  <DialogOverlay
    data-slot="dialog-overlay"
    :class="cn('data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50', props.class)"
  >
    <slot />
  </DialogOverlay>
</template>
