<script setup lang="ts">
import { useModelValue } from "@/web/lib/use-model";
import { cn } from "@/web/lib/utils";

const props = defineProps<{
  defaultValue?: string;
  modelValue?: string;
  class?: string;
  id?: string;
  disabled?: boolean;
  ariaLabel?: string;
}>();
const emits = defineEmits<{ (e: "update:modelValue", payload: string): void }>();
const modelValue = useModelValue(props, "modelValue", emits, props.defaultValue);
</script>

<template>
  <select
    :id="id"
    v-model="modelValue"
    :disabled="disabled"
    :aria-label="ariaLabel"
    data-slot="native-select"
    :class="
      cn(
        'border-input dark:bg-input/30 flex h-9 w-full items-center rounded-md border bg-transparent px-3 py-1 text-sm shadow-xs transition-[color,box-shadow] outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive',
        props.class,
      )
    "
  >
    <slot />
  </select>
</template>
