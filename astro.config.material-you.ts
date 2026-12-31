import { defineConfig } from "astro/config";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";

// Local Material You preview: reuse Giltza's safe, interactive demo data and
// routes while serving at the domain root instead of the GitHub Pages base.
export default defineConfig({
  output: "static",
  site: "http://localhost:8099",
  srcDir: "src/demo",
  publicDir: "src/web/public",
  outDir: "dist-material-you",
  integrations: [vue()],
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
    server: {
      cors: {
        origin: [/^https?:\/\/localhost(?::\d+)?$/, /^https:\/\/[a-z0-9-]+\.v0\.build$/],
      },
    },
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
