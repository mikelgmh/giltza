<script setup lang="ts">
import { ListboxItem, useId } from "reka-ui";
import { computed, onMounted, onUnmounted, ref } from "vue";
import { cn } from "@/web/lib/utils";
import { useCommand, useCommandGroup } from "./context";

const props = defineProps({
  value: { type: String, required: true },
  disabled: { type: Boolean, default: false },
  class: { type: String, default: undefined },
  /** Deterministic DOM id (must be unique within the palette). Lets the
   *  combobox input reference this option via aria-activedescendant. */
  itemId: { type: String, default: undefined },
});
const emits = defineEmits<{ select: [value: string] }>();

const generatedId = useId();
const id = props.itemId ?? generatedId;
const { filterState, allItems, allGroups } = useCommand();
const groupContext = useCommandGroup();

const isRender = computed(() => {
  if (!filterState.search) return true;
  const filteredCurrentItem = filterState.filtered.items.get(id);
  if (filteredCurrentItem === undefined) return true;
  return filteredCurrentItem > 0;
});

const itemRef = ref<any>(null);
onMounted(() => {
  const el: HTMLElement | undefined = itemRef.value?.$el ?? itemRef.value;
  if (!el || !(el instanceof HTMLElement)) return;
  allItems.value.set(id, el.textContent ?? props.value);
  const groupId = groupContext?.id;
  if (groupId) {
    if (!allGroups.value.has(groupId)) {
      allGroups.value.set(groupId, new Set([id]));
    } else {
      allGroups.value.get(groupId)?.add(id);
    }
  }
});
onUnmounted(() => {
  allItems.value.delete(id);
});
</script>

<template>
  <ListboxItem
    v-if="isRender"
    :id="id"
    ref="itemRef"
    :value="value"
    :disabled="disabled"
    data-slot="command-item"
    :class="cn('aria-selected:bg-accent aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none', props.class)"
    @select="() => { filterState.search = ''; emits('select', value); }"
  >
    <slot />
  </ListboxItem>
</template>
