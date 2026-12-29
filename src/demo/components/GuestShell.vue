<script setup lang="ts">
import { computed } from "vue";
import GuestView from "../../web/components/GuestView.vue";

// Demo 404 shell: the static host serves this page for any unknown
// /guest/<slug> path. The slug comes from the URL pathname (path segment
// after /guest/, mirroring GuestView's own derivation) and is passed as a
// real prop so every GuestView flow (bind/open) uses it.
const slug = computed(() => {
  if (typeof window === "undefined") return "";
  const parts = window.location.pathname.split("/").filter(Boolean);
  const idx = parts.indexOf("guest");
  if (idx === -1 || idx + 1 >= parts.length) return "";
  return decodeURIComponent(parts[idx + 1] ?? "");
});
</script>

<template>
  <GuestView v-if="slug" :slug="slug" />
</template>
