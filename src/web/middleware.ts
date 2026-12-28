import { defineMiddleware } from "astro:middleware";
import { isFromHa, isSameOriginRequest } from "@/shared/admin-auth";
import { isPayloadTooLarge, payloadTooLargeResponse } from "@/shared/body-limit";
import { applySecurityHeaders, effectiveHttps } from "@/shared/security-headers";

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function hasSessionCookie(request: Request): boolean {
  const cookie = request.headers.get("cookie") ?? "";
  return cookie.split(";").some((p) => p.trim().toLowerCase().startsWith("session="));
}

export const onRequest = defineMiddleware(async (context, next) => {
  const ingressPath = context.request.headers.get("X-Ingress-Path") || "";

  // T12/T13: security headers on EVERY response — HTML documents get the
  // full set (CSP anchored on frame-ancestors/object-src, X-Frame-Options,
  // nosniff, Referrer-Policy, Permissions-Policy); API responses get the
  // document-independent subset. HSTS follows the EFFECTIVE public URL
  // (env EXTERNAL_URL or the wizard/DB-saved one), resolved through a
  // 60s-TTL cache so this is not an 11-query config read per request.
  const finish = async (res: Response): Promise<Response> => {
    let https = false;
    try {
      https = await effectiveHttps.isHttps();
    } catch {
      https = false;
    }
    return applySecurityHeaders(res, {
      pathname: context.url.pathname,
      contentType: res.headers.get("content-type"),
      ingress: !!ingressPath,
      https,
    });
  };

  // T6: reject oversize API bodies by declared Content-Length before any
  // route parses JSON (normal fetch/browser clients always send the
  // header). The public open endpoint additionally streams its body
  // through readJsonBodyLimited, which also bounds chunked bodies.
  if (context.url.pathname.startsWith("/api/") && isPayloadTooLarge(context.request)) {
    return finish(payloadTooLargeResponse());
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
      return finish(
        new Response(JSON.stringify({ error: "Cross-site request rejected", code: "forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
  }

  const response = await next();
  await finish(response);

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
