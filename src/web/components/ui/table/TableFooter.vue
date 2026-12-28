<script setup lang="ts">
import { cn } from "@/web/lib/utils";

const props = defineProps<{ class?: string }>();
</script>

<template>
  <tfoot data-slot="table-footer" :class="cn('border-t bg-muted/50 font-medium [&>tr]:last:border-b-0', props.class)"><slot /></tfoot>
</template>
