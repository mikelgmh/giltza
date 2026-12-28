<script setup lang="ts">
import { DropdownMenuRoot } from "reka-ui";
import { useModelValue } from "@/web/lib/use-model";
const props = defineProps({
  open: { type: Boolean, default: undefined },
  defaultOpen: { type: Boolean, default: false },
  modal: { type: Boolean, default: true },
});
const emits = defineEmits<{ "update:open": [value: boolean] }>();
const open = useModelValue(props as any, "open", emits as any, props.defaultOpen);
</script>

<template>
  <DropdownMenuRoot v-model:open="open" :modal="modal"><slot /></DropdownMenuRoot>
</template>
