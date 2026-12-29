import type { APIRoute } from "astro";

// Demo-only robots.txt (the shared production publicDir must not gain
// one): the static demo is a fictional-data preview, not indexable.
export const GET: APIRoute = () =>
  new Response("User-agent: *\nDisallow: /\n", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
