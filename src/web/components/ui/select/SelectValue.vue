<script setup lang="ts">
import { SelectValue } from "reka-ui";
const props = defineProps({
  placeholder: { type: String, default: undefined },
});
</script>

<template>
  <SelectValue data-slot="select-value" :placeholder="props.placeholder" />
</template>
