import type { APIRoute } from "astro";
import { getGuestBySlug } from "@/db";

/**
 * Per-guest PWA manifest: install prompts (Share → Add to Home Screen)
 * must launch THIS invitation URL, not the site root — the shared root
 * manifest's start_url "." would send home-screen shortcuts to `/`.
 * Scope is narrowed to the invitation itself.
 */
export const GET: APIRoute = async ({ params }) => {
  const slug = params.slug;
  if (!slug) {
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  const start = `/guest/${encodeURIComponent(slug)}`;
  return new Response(
    JSON.stringify({
      name: "Giltza",
      short_name: "Giltza",
      id: start,
      start_url: start,
      scope: start,
      display: "standalone",
      background_color: "#FAEEDA",
      theme_color: "#2F4A63",
      icons: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    }),
    { headers: { "Content-Type": "application/manifest+json" } },
  );
};
