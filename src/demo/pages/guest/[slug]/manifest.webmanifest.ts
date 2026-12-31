import type { APIRoute } from "astro";

// Per-guest PWA manifest for the curated demo passes (same idea as the
// production endpoint, static JSON): the layout links here so the guest
// page install metadata resolves without 404s on the static host.
export function getStaticPaths() {
  return [
    { params: { slug: "ana-demo-00112233445566778899aabbccddeeff" } },
    { params: { slug: "nadia-demo-55556666777788889999aaaabbbbcccc" } },
  ];
}

export const GET: APIRoute = ({ params }) => {
  const base = import.meta.env.BASE_URL || "/";
  return new Response(
    JSON.stringify({
      name: "Giltza acceso invitado (DEMO)",
      short_name: "Giltza",
      description: "Acceso de invitada de demostración",
      start_url: `${base}guest/${params.slug ?? ""}/`,
      scope: `${base}guest/${params.slug ?? ""}/`,
      display: "standalone",
      background_color: "#171717",
      theme_color: "#171717",
      icons: [
        { src: `${base}icons/icon-192.png`, sizes: "192x192", type: "image/png" },
        { src: `${base}icons/icon-512.png`, sizes: "512x512", type: "image/png" },
      ],
    }),
    { headers: { "Content-Type": "application/manifest+json" } },
  );
};
