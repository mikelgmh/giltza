<script setup lang="ts">
import { ToggleGroupItem } from "reka-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { inject, computed } from "vue";
import { cn } from "@/web/lib/utils";

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium hover:bg-muted hover:text-muted-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-accent data-[state=on]:text-accent-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0 focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] outline-none transition-[color,box-shadow] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive whitespace-nowrap",
  {
    variants: {
      variant: { default: "bg-transparent", outline: "border border-input bg-transparent shadow-xs hover:bg-accent hover:text-accent-foreground" },
      size: { default: "h-9 px-2 min-w-9", sm: "h-8 px-1.5 min-w-8", lg: "h-10 px-2.5 min-w-10" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);
export type ToggleVariants = VariantProps<typeof toggleVariants>;

const ctx = inject<any>("toggleGroup", null);
const props = defineProps({
  value: { type: String, required: true },
  disabled: { type: Boolean, default: false },
  class: { type: String, default: undefined },
  variant: { type: String, default: undefined },
  size: { type: String, default: undefined },
});
const variant = computed(() => props.variant ?? ctx?.variant?.value ?? "default");
const size = computed(() => props.size ?? ctx?.size?.value ?? "default");
</script>

<template>
  <ToggleGroupItem
    data-slot="toggle-group-item"
    :value="value"
    :disabled="disabled"
    :class="cn(toggleVariants({ variant: variant as any, size: size as any }), props.class)"
  >
    <slot />
  </ToggleGroupItem>
</template>
