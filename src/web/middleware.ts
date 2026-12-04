import { defineMiddleware } from "astro:middleware";

export const onRequest = defineMiddleware(async (context, next) => {
  const ingressPath = context.request.headers.get("X-Ingress-Path") || "";

  const response = await next();

  if (!ingressPath) return response;

  const ct = response.headers.get("content-type") || "";
  if (!ct.includes("text/html")) return response;

  const text = await response.text();
  const p = ingressPath;

  let modified = text
    .replace(/fetch\(\s*["']\//g, (m) => m.replace("/", `${p}/`))
    .replace(/location\.href\s*=\s*["']\//g, (m) => m.replace(/["']\//, `"${p}/`))
    // Astro hydration uses component-url/renderer-url (not just href/src);
    // all must be ingress-prefixed (root-absolute URLs ignore <base href>).
    .replace(/(?<=\s)(href|src|component-url|renderer-url)="\//g, `$1="${p}/`)
    .replace("</head>", `<base href="${p}/">\n</head>`);

  return new Response(modified, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
});
