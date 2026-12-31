<script setup lang="ts">
import { onMounted, ref } from "vue";
import { createApiReference } from "@scalar/api-reference";
// Scalar ships its CSS separately from the JS entry: compiled utilities
// plus the scoped component styles. Without these the reference renders
// unstyled (giant client-library icons, full-height sidebar, ...).
import "@scalar/api-reference/style.css";
import "@scalar/api-reference/vue-styles.css";
import { apiUrl } from "../lib/api";

// Scalar standalone entry, bundled with the app (no CDN): the spec is
// served by this same instance, so ingress-prefixed installs work via
// apiUrl(). Mounted imperatively because the Vue component alone does
// not trigger document loading in @scalar/api-reference 1.89.
const host = ref<HTMLElement | null>(null);

onMounted(() => {
  if (!host.value) return;
  // Scalar shows a one-off "Deploy your API on Scalar" promo dialog on local
  // development pages only; pre-mark it as seen (its own cookie/localStorage
  // mechanism) so our docs never open with advertising. No config flag exists.
  try {
    document.cookie = "scalar-api-hosting-beta-prompt-seen=true; Max-Age=34560000; Path=/; SameSite=Lax";
    localStorage.setItem("scalar-api-hosting-beta-prompt-seen", "true");
  } catch {
    /* storage unavailable: the prompt may still appear on localhost dev */
  }
  createApiReference(host.value, {
    url: apiUrl("/api/v1/openapi.json"),
    theme: "default",
    authentication: { preferredSecurityScheme: "bearerAuth" },
    customCss: `:root{--scalar-font:'DM Sans',sans-serif;--scalar-headings-font:'Manrope',sans-serif;--scalar-color-accent:var(--primary);--scalar-background-1:var(--card);--scalar-background-2:var(--muted);--scalar-background-3:var(--secondary);--scalar-color-1:var(--foreground);--scalar-color-2:var(--muted-foreground);--scalar-color-3:var(--muted-foreground);--scalar-border-color:var(--border);--scalar-radius:12px;}`,
  } as any);
});
</script>

<template>
  <div ref="host" class="h-dvh w-full"></div>
</template>
