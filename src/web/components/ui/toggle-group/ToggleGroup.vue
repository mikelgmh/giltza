<script setup lang="ts">
import { ToggleGroupRoot } from "reka-ui";
import { useModelValue } from "@/web/lib/use-model";
import { cn } from "@/web/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import { computed, provide } from "vue";

const toggleGroupVariants = cva("group/toggle-group flex w-fit items-center rounded-md", {
  variants: {
    variant: { default: "bg-transparent", outline: "border border-input bg-transparent shadow-xs" },
    size: { default: "h-9", sm: "h-8", lg: "h-10" },
  },
  defaultVariants: { variant: "default", size: "default" },
});
export type ToggleGroupVariants = VariantProps<typeof toggleGroupVariants>;

const props = defineProps({
  modelValue: { type: [String, Array] as any, default: undefined },
  defaultValue: { type: [String, Array] as any, default: undefined },
  type: { type: String, default: "single" },
  disabled: { type: Boolean, default: false },
  loop: { type: Boolean, default: true },
  orientation: { type: String, default: undefined },
  class: { type: String, default: undefined },
  variant: { type: String, default: undefined },
  size: { type: String, default: undefined },
});
const emits = defineEmits<{ (e: "update:modelValue", payload: any): void }>();
const modelValue = useModelValue(props as any, "modelValue", emits as any, props.defaultValue);

provide("toggleGroup", { variant: computed(() => props.variant ?? "default"), size: computed(() => props.size ?? "default") });
</script>

<template>
  <ToggleGroupRoot
    v-model="modelValue"
    data-slot="toggle-group"
    :type="props.type as any"
    :disabled="disabled"
    :loop="loop"
    :orientation="orientation as any"
    :class="cn(toggleGroupVariants({ variant: props.variant as any, size: props.size as any }), props.class)"
  >
    <slot />
  </ToggleGroupRoot>
</template>
