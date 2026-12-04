import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  registerDevice,
  countGuestDevices,
  isDeviceRegistered,
  unlinkGuestDevices,
} from "@/db";
import { getClientIp, json } from "@/shared/giltza";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { createRateLimiter } from "@/shared/rate-limit";

const limiter = createRateLimiter(20, 60_000);

/** Admin: how many devices are bound (+ when the first bind happened). No hashes exposed. */
export const GET: APIRoute = async ({ params, request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }
  const { getDb, guestDevicesTable } = await import("@/db/connection");
  const { eq, asc } = await import("drizzle-orm");
  const db = await getDb();
  const rows = await db
    .select({ createdAt: guestDevicesTable.createdAt })
    .from(guestDevicesTable)
    .where(eq(guestDevicesTable.guestSlug, slug))
    .orderBy(asc(guestDevicesTable.createdAt));
  return json({ count: rows.length, firstBoundAt: rows[0]?.createdAt ?? null });
};

/** Admin recovery: remove ALL device bindings so the link can bind once again. */
export const DELETE: APIRoute = async ({ params, request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }
  const removed = await unlinkGuestDevices(slug);
  return json({ success: true, removed });
};

/**
 * PUBLIC endpoint (no admin auth): binds the guest link to this browser by
 * registering its `deviceKey`. The key itself is the secret — only its
 * SHA-256 hash is stored, never the raw value alongside other data.
 *
 * Single binding: the FIRST device wins. Re-posting the same key is
 * idempotent (success); a different key once bound gets 409 so the link
 * cannot be shared to more devices. The admin can unlink from the console
 * to allow a fresh first bind.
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

  if (await isDeviceRegistered(slug, raw)) {
    return json({ success: true, already: true }, 200);
  }
  if ((await countGuestDevices(slug)) >= 1) {
    return json({ error: "This access is already linked to another device", code: "device_already_registered" }, 409);
  }

  await registerDevice(slug, raw);
  return json({ success: true }, 201);
};
