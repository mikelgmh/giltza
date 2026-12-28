import { defineConfig } from "astro/config";
import vue from "@astrojs/vue";
import node from "@astrojs/node";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [vue()],
  // The overlay bar sits over the mobile drawer bottom in dev (blocking
  // clicks/e2e there); the app has its own UI, so keep it off entirely.
  devToolbar: { enabled: false },
  srcDir: "src/web",
  publicDir: "src/web/public",
  outDir: "dist",
  // The add-on is served through the Supervisor ingress proxy, which
  // rewrites Host while the browser sends Origin of the public HA URL.
  // Astro's Origin-vs-Host check would reject every POST/PATCH/DELETE.
  // CSRF is still layered: session-cookie-authenticated state changes get a
  // same-origin check in `src/web/middleware.ts` (admin-auth `isFromHa`
  // requests are peer-verified instead). Public guest endpoints carry no
  // session cookie, so they are unaffected.
  security: {
    checkOrigin: false,
  },
  server: {
    port: parseInt(process.env.PORT || "8099"),
    host: true,
  },
  vite: {
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        "@": "/src",
      },
    },
    server: {
      // DB files change on every request (WAL mode); without this, Vite
      // treats them as source changes and restarts the dev server in a loop
      // (killing in-flight transforms → hydration 504s in the browser).
      watch: {
        ignored: ["**/*.sqlite*", "**/dist/**", "**/.astro/**", "**/coverage/**"],
      },
    },
  },
});
