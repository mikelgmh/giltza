<script setup lang="ts">
import { SelectRoot } from "reka-ui";
import { useModelValue } from "@/web/lib/use-model";

const props = defineProps({
  modelValue: { type: [String, Number], default: undefined },
  defaultValue: { type: [String, Number], default: undefined },
  disabled: { type: Boolean, default: false },
  name: { type: String, default: undefined },
  required: { type: Boolean, default: false },
  open: { type: Boolean, default: undefined },
});
const emits = defineEmits<{
  "update:modelValue": [value: string | number];
  "update:open": [value: boolean];
}>();
const modelValue = useModelValue(props as any, "modelValue", emits as any, props.defaultValue);
</script>

<template>
  <SelectRoot
    v-model="modelValue"
    :disabled="disabled"
    :name="name"
    :required="required"
    :open="props.open"
    @update:open="(v: boolean) => emits('update:open', v)"
  >
    <slot />
  </SelectRoot>
</template>
