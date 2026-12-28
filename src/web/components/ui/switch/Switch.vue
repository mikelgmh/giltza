<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from "reka-ui";
import { useModelValue } from "@/web/lib/use-model";
import { cn } from "@/web/lib/utils";

const props = defineProps({
  modelValue: { type: Boolean, default: undefined },
  defaultValue: { type: Boolean, default: undefined },
  disabled: { type: Boolean, default: false },
  required: { type: Boolean, default: false },
  name: { type: String, default: undefined },
  id: { type: String, default: undefined },
  class: { type: String, default: undefined },
});
const emits = defineEmits<{ (e: "update:modelValue", payload: boolean): void }>();
const modelValue = useModelValue(props as any, "modelValue", emits as any, props.defaultValue);
</script>

<template>
  <SwitchRoot
    :id="id"
    v-model="modelValue"
    data-slot="switch"
    :disabled="disabled"
    :required="required"
    :name="name"
    :class="
      cn(
        'peer data-[state=checked]:bg-primary data-[state=unchecked]:bg-input focus-visible:border-ring focus-visible:ring-ring/50 dark:data-[state=unchecked]:bg-input/80 inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50',
        props.class,
      )
    "
  >
    <SwitchThumb
      data-slot="switch-thumb"
      class="bg-background dark:data-[state=checked]:bg-primary-foreground dark:data-[state=unchecked]:bg-foreground pointer-events-none block size-4 rounded-full ring-0 transition-transform data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=unchecked]:translate-x-0"
    />
  </SwitchRoot>
</template>
