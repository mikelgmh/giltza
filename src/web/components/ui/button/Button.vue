<script setup lang="ts">
import { Primitive, type PrimitiveProps } from "reka-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/web/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-[13px] font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground shadow-none hover:brightness-110",
        destructive:
          "bg-destructive text-white shadow-none hover:brightness-110 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline:
          "border border-border bg-transparent shadow-none hover:bg-muted hover:text-accent-foreground dark:border-input",
        secondary: "bg-secondary text-primary shadow-none hover:bg-secondary/80",
        ghost: "text-primary hover:bg-muted hover:text-primary dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "min-h-[42px] px-5 py-2 has-[>svg]:px-4",
        sm: "min-h-9 gap-1.5 px-3.5 py-1.5 has-[>svg]:px-3",
        lg: "min-h-[48px] px-6 py-2.5 has-[>svg]:px-5",
        icon: "size-9 rounded-full",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonVariants = VariantProps<typeof buttonVariants>;

interface Props extends /* @vue-ignore */ PrimitiveProps {
  variant?: ButtonVariants["variant"];
  size?: ButtonVariants["size"];
  class?: string;
  type?: "button" | "submit" | "reset";
}
const props = withDefaults(defineProps<Props>(), { as: "button", type: "button" });
import { ref } from "vue";
const rootRef = ref<HTMLElement | null>(null);
defineExpose({
  focus: (opts?: FocusOptions) => {
    const r: any = rootRef.value;
    const el = r?.$el ?? r;
    el?.focus?.(opts);
  },
  blur: () => {
    const r: any = rootRef.value;
    const el = r?.$el ?? r;
    el?.blur?.();
  },
  el: rootRef,
});
</script>

<template>
  <Primitive
    ref="rootRef"
    data-slot="button"
    :as="as || 'button'"
    :as-child="asChild"
    :type="(as || 'button') === 'button' ? (type ?? 'button') : undefined"
    :class="cn(buttonVariants({ variant, size }), props.class)"
  >
    <slot />
  </Primitive>
</template>
