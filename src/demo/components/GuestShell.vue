<script setup lang="ts">
import { onMounted, ref } from "vue";
import GuestView from "../../web/components/GuestView.vue";

// Demo 404 shell: the static host serves this page for any unknown
// /guest/<slug> path. The slug comes from the URL pathname (path segment
// after /guest/, mirroring GuestView's own derivation) and is passed as a
// real prop so every GuestView flow (bind/open) uses it. It is set in
// onMounted so the SSR/prerender output (empty) matches the client's
// first render and hydration stays clean.
const slug = ref("");

onMounted(() => {
  const parts = window.location.pathname.split("/").filter(Boolean);
  const idx = parts.indexOf("guest");
  slug.value = idx === -1 || idx + 1 >= parts.length ? "" : decodeURIComponent(parts[idx + 1] ?? "");
});
</script>

<template>
  <GuestView v-if="slug" :slug="slug" />
</template>
