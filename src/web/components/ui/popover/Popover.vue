<script setup lang="ts">
import { PopoverRoot } from "reka-ui";
import { useModelValue } from "@/web/lib/use-model";

const props = defineProps({
  open: { type: Boolean, default: undefined },
  defaultOpen: { type: Boolean, default: false },
  modal: { type: Boolean, default: false },
});
const emits = defineEmits<{ "update:open": [value: boolean] }>();
const open = useModelValue(props as any, "open", emits as any, props.defaultOpen);
</script>

<template>
  <PopoverRoot v-model:open="open" :modal="modal"><slot /></PopoverRoot>
</template>
