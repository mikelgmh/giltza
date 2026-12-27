/**
 * Shared API error parsing for the guest page and the admin console.
 *
 * Parses a `{ error, code, field, retryAfter }` JSON body into an Error carrying
 * `code` (+ `field` when the server names the offending input,
 * `retryAfter` when the server sends one, e.g. rate limits, and
 * `status` when provided). Proxy/ingress failures come back as HTML pages:
 * those are never shown to the user.
 */
export interface CodedError extends Error {
  code?: string;
  field?: string;
  retryAfter?: number;
  status?: number;
}

export function codedError(raw: string, fallback: string, status?: number): CodedError {
  const looksHtml = /^\s*</.test(raw);
  let code: string | undefined;
  let field: string | undefined;
  let retryAfter: number | undefined;
  let detail = looksHtml ? "" : raw;
  if (!looksHtml) {
    try {
      const parsed = JSON.parse(raw) as { code?: unknown; error?: unknown; field?: unknown; retryAfter?: unknown };
      if (typeof parsed?.code === "string") code = parsed.code;
      if (typeof parsed?.field === "string") field = parsed.field;
      if (typeof parsed?.error === "string") detail = parsed.error;
      if (typeof parsed?.retryAfter === "number" && Number.isFinite(parsed.retryAfter)) {
        retryAfter = Math.max(1, Math.ceil(parsed.retryAfter));
      }
    } catch {
      /* non-JSON error body: keep raw text. */
    }
  }
  const err = new Error(detail || fallback) as CodedError;
  if (code) err.code = code;
  if (field) err.field = field;
  if (retryAfter !== undefined) err.retryAfter = retryAfter;
  if (status !== undefined) err.status = status;
  return err;
}

type Translator = (key: string, vars?: Record<string, string | number>) => string;

/** Server `code` → localized string; falls back to the server detail text. */
export function errorText(e: unknown, t: Translator): string {
  const err = e as (Error & { code?: string }) | null;
  const code = err?.code;
  if (code) {
    const key = `err.${code}`;
    const localized = t(key);
    if (localized !== key) return localized;
  }
  return err?.message || t("err.unknown");
}
