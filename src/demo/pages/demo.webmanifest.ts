import type { APIRoute } from "astro";

// Demo-owned PWA manifest (the production manifest in the shared
// publicDir is not reused as-is): clearly marked DEMO, with icons and
// start_url/scope resolved under the /giltza base.
export const GET: APIRoute = () => {
  const base = "/giltza";
  return new Response(
    JSON.stringify({
      name: "Giltza DEMO",
      short_name: "Giltza DEMO",
      description: "Demo estática de Giltza con datos ficticios",
      id: `${base}/`,
      start_url: `${base}/`,
      scope: `${base}/`,
      display: "standalone",
      background_color: "#FAEEDA",
      theme_color: "#2F4A63",
      icons: [
        { src: `${base}/icons/icon-192.png`, sizes: "192x192", type: "image/png" },
        { src: `${base}/icons/icon-512.png`, sizes: "512x512", type: "image/png" },
        { src: `${base}/icons/maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    }),
    { headers: { "Content-Type": "application/manifest+json" } },
  );
};
