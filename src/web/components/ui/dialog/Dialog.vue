<script setup lang="ts">
import {DialogRoot, type DialogRootProps} from "reka-ui";
import { useModelValue } from "@/web/lib/use-model";
const props = defineProps<DialogRootProps>();
const emits = defineEmits<{ "update:open": [value: boolean] }>();
const open = useModelValue(props, "open", emits, undefined);
</script>

<template>
  <DialogRoot v-model:open="open"><slot /></DialogRoot>
</template>
