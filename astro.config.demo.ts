import { defineConfig } from "astro/config";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";

// Demo build (GitHub Pages): fully static output, no adapter, no server
// runtime. The whole API surface is simulated client-side by the demo
// fetch interceptor (src/demo/lib/mock.ts); production files are reused
// read-only (components, styles, public assets). One demo-only Vite
// alias swaps src/web/lib/api for src/demo/lib/api-shim.ts so prerendered
// asset URLs fall back to import.meta.env.BASE_URL (no DOM <base> exists
// at prerender time) — production code and behavior stay unchanged.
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
      alias: [
        {
          find: /^(?:\.\/api|\.\.\/lib\/api|@\/web\/lib\/api)$/,
          replacement: new URL("./src/demo/lib/api-shim.ts", import.meta.url).pathname,
        },
        { find: "@", replacement: "/src" },
      ],
    },
  },
});
