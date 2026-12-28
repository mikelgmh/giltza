<script setup lang="ts">
import { DropdownMenuItem } from "reka-ui";
import { cn } from "@/web/lib/utils";
const props = defineProps({
  disabled: { type: Boolean, default: false },
  textValue: { type: String, default: undefined },
  class: { type: String, default: undefined },
  variant: { type: String, default: "default" },
});
</script>

<template>
  <DropdownMenuItem
    data-slot="dropdown-menu-item"
    :disabled="props.disabled"
    :text-value="props.textValue"
    :data-variant="props.variant"
    :class="
      cn(
        'focus:bg-accent focus:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:focus:text-destructive relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
        props.class,
      )
    "
  >
    <slot />
  </DropdownMenuItem>
</template>
