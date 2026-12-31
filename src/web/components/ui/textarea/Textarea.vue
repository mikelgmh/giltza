<script setup lang="ts">
import { useModelValue } from "@/web/lib/use-model";
import { cn } from "@/web/lib/utils";

const props = defineProps<{
  defaultValue?: string;
  modelValue?: string;
  class?: string;
}>();
const emits = defineEmits<{ (e: "update:modelValue", payload: string): void }>();
const modelValue = useModelValue(props, "modelValue", emits, props.defaultValue);
</script>

<template>
  <textarea
    v-model="modelValue"
    data-slot="textarea"
    :class="
      cn(
        'border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex field-sizing-content min-h-16 w-full rounded-[12px] border bg-card px-[13px] py-2 text-base shadow-none transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        props.class,
      )
    "
  />
</template>
