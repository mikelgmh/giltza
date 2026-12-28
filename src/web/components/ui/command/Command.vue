<script setup lang="ts">
import { ListboxRoot, useFilter } from "reka-ui";
import { reactive, ref, watch } from "vue";
import { cn } from "@/web/lib/utils";
import { provideCommandContext, type CommandFilterState } from "./context";

const props = defineProps({
  class: { type: String, default: undefined },
  /** Controlled search text (syncs the internal filter state). */
  search: { type: String, default: undefined },
  /** Controlled highlighted/selected item value. */
  modelValue: { type: String, default: undefined },
});
const emits = defineEmits<{ "update:modelValue": [value: string] }>();

const allItems = ref<Map<string, string>>(new Map());
const allGroups = ref<Map<string, Set<string>>>(new Map());

const { contains } = useFilter({ sensitivity: "base" });
const filterState: CommandFilterState = reactive({
  search: "",
  filtered: {
    count: 0,
    items: new Map<string, number>(),
    groups: new Set<string>(),
  },
});

function filterItems() {
  if (!filterState.search) {
    filterState.filtered.count = allItems.value.size;
    return;
  }
  filterState.filtered.groups = new Set();
  let itemCount = 0;
  for (const [id, value] of allItems.value) {
    const score = contains(value, filterState.search);
    filterState.filtered.items.set(id, score ? 1 : 0);
    if (score) itemCount++;
  }
  for (const [groupId, group] of allGroups.value) {
    for (const itemId of group) {
      if (filterState.filtered.items.get(itemId)! > 0) {
        filterState.filtered.groups.add(groupId);
        break;
      }
    }
  }
  filterState.filtered.count = itemCount;
}

watch(() => filterState.search, () => {
  filterItems();
});

watch(
  () => props.search,
  (v) => {
    filterState.search = v ?? "";
  },
  { immediate: true },
);

provideCommandContext({ allItems, allGroups, filterState });
</script>

<template>
  <ListboxRoot
    data-slot="command"
    :multiple="false"
    :highlight-on-hover="true"
    :keep-focus-on-value-change="true"
    :model-value="props.modelValue"
    @update:model-value="(v: any) => emits('update:modelValue', v as string)"
    :class="cn('flex size-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground', props.class)"
  >
    <slot />
  </ListboxRoot>
</template>
