import type { APIRoute } from "astro";
import { getGuestBySlug, registerDevice } from "@/db";
import { getClientIp, json } from "@/shared/llave";
import { createRateLimiter } from "@/shared/rate-limit";

const limiter = createRateLimiter(20, 60_000);

/**
 * PUBLIC endpoint (no admin auth): binds the guest link to this browser by
 * registering its `deviceKey`. The key itself is the secret — only its
 * SHA-256 hash is stored, never the raw value alongside other data.
 */
export const POST: APIRoute = async ({ params, request }) => {
  const ip = getClientIp(request);
  const limited = limiter.check(`guest-device:${ip}`);
  if (!limited.allowed) {
    return json(
      { error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter },
      429,
    );
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const raw =
    typeof (body as Record<string, unknown> | null)?.deviceKey === "string"
      ? ((body as Record<string, string>).deviceKey as string)
      : typeof (body as Record<string, unknown> | null)?.device_key === "string"
        ? ((body as Record<string, string>).device_key as string)
        : "";

  if (!raw || raw.length < 8 || raw.length > 512) {
    return json({ error: "deviceKey required", code: "invalid_body" }, 400);
  }

  await registerDevice(slug, raw);
  return json({ success: true }, 201);
};
