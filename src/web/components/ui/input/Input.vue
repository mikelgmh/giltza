<script setup lang="ts">
import { ref } from "vue";
import { useModelValue } from "@/web/lib/use-model";
import { cn } from "@/web/lib/utils";

const props = defineProps<{
  defaultValue?: string | number;
  modelValue?: string | number;
  class?: string;
  type?: string;
}>();
const emits = defineEmits<{ (e: "update:modelValue", payload: string | number): void }>();
const modelValue = useModelValue(props, "modelValue", emits, props.defaultValue);
const inputRef = ref<HTMLInputElement | null>(null);
defineExpose({
  focus: (opts?: FocusOptions) => inputRef.value?.focus(opts),
  select: () => inputRef.value?.select(),
  blur: () => inputRef.value?.blur(),
  el: inputRef,
});
</script>

<template>
  <input
    ref="inputRef"
    v-model="modelValue"
    data-slot="input"
    :type="type"
    :class="
      cn(
        'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
        'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive',
        props.class,
      )
    "
  />
</template>
