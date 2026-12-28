import { defineMiddleware } from "astro:middleware";
import { EXTERNAL_URL } from "@/env";
import { isFromHa, isSameOriginRequest } from "@/shared/admin-auth";
import { isPayloadTooLarge, payloadTooLargeResponse } from "@/shared/body-limit";

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function hasSessionCookie(request: Request): boolean {
  const cookie = request.headers.get("cookie") ?? "";
  return cookie.split(";").some((p) => p.trim().toLowerCase().startsWith("session="));
}

export const onRequest = defineMiddleware(async (context, next) => {
  const ingressPath = context.request.headers.get("X-Ingress-Path") || "";

  // T6: reject oversize API bodies by declared Content-Length before any
  // route parses JSON (normal fetch/browser clients always send the
  // header). The public open endpoint additionally streams its body
  // through readJsonBodyLimited, which also bounds chunked bodies.
  if (context.url.pathname.startsWith("/api/") && isPayloadTooLarge(context.request)) {
    return payloadTooLargeResponse();
  }

  // CSRF second layer (M4): session-cookie-authenticated state changes must
  // be same-origin. Ingress-authenticated requests skip it (the Supervisor
  // peer check in `isFromHa` already authenticates them, and there is no
  // session cookie involved). Public guest endpoints (open, device bind)
  // carry no `session` cookie, so they are unaffected.
  if (
    STATE_CHANGING.has(context.request.method.toUpperCase()) &&
    context.url.pathname.startsWith("/api/giltza/") &&
    hasSessionCookie(context.request) &&
    !(await isFromHa(context.request, context.clientAddress))
  ) {
    if (!isSameOriginRequest(context.request)) {
      return new Response(JSON.stringify({ error: "Cross-site request rejected", code: "forbidden" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  const response = await next();

  // HSTS (M9): only meaningful when the public URL is https (i.e. a
  // TLS-terminating proxy sits in front). Emitted on every response so
  // browsers pin https for future visits.
  try {
    if (EXTERNAL_URL.startsWith("https://")) {
      response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  } catch {
    /* header best-effort only */
  }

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
