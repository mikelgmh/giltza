<script setup lang="ts">
import { ListboxFilter } from "reka-ui";
import { Search } from "lucide-vue-next";
import { cn } from "@/web/lib/utils";
import { useCommand } from "./context";

defineOptions({ inheritAttrs: false });

const props = defineProps({
  class: { type: String, default: undefined },
});

const { filterState } = useCommand();
</script>

<template>
  <div data-slot="command-input-wrapper" class="flex items-center border-b px-3">
    <Search class="mr-2 size-4 shrink-0 opacity-50" />
    <ListboxFilter
      v-bind="$attrs"
      v-model="filterState.search"
      data-slot="command-input"
      :class="cn('placeholder:text-muted-foreground flex h-11 w-full rounded-md bg-transparent py-3 text-sm outline-none disabled:cursor-not-allowed disabled:opacity-50', props.class)"
    />
  </div>
</template>
