import { defineConfig } from "astro/config";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";

// Demo build (GitHub Pages): fully static output, no adapter, no server
// runtime. The whole API surface is simulated client-side by the demo
// fetch interceptor (src/demo/lib/mock.ts); production files are reused
// read-only (components, styles, public assets).
export default defineConfig({
  output: "static",
  site: "https://mikelgmh.github.io",
  base: "/giltza",
  srcDir: "src/demo",
  publicDir: "src/web/public",
  outDir: "dist-demo",
  integrations: [vue()],
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        "@": "/src",
      },
    },
  },
});
