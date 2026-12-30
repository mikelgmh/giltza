import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  registerDevice,
  countGuestDevices,
  isDeviceRegistered,
  getGuestPasswordHash,
  verifyGuestPassword,
} from "@/db";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { notifyFirstDeviceBind } from "@/shared/admin-notify";
import { resolveRequestNotifyLang } from "@/shared/notify-i18n";
import { parseUserAgent } from "@/shared/user-agent";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { adminSessionActor, isFirstBindExpired, unlinkGuestDevicesCore } from "@/shared/guest-api";
import { isUniqueViolation, withGuestBindLock } from "@/shared/guest-bind-lock";
import { deviceBindRateLimiter, guestPasswordGlobalRateLimiter, guestPasswordRateLimiter } from "@/shared/rate-limit";

const limiter = deviceBindRateLimiter;
// Anti fuerza bruta para la contraseña multi-device: 10 intentos / 10 min por IP+slug.
const passwordLimiter = guestPasswordRateLimiter;
// Cross-IP twin: same 10/10 min budget per slug regardless of source IP,
// so a botnet rotating addresses cannot multiply guest-password guesses.
const passwordGlobalLimiter = guestPasswordGlobalRateLimiter;

/** Admin: bound devices (sin hashes) + cuándo fue el primer bind. */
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
    .select({
      id: guestDevicesTable.id,
      label: guestDevicesTable.label,
      ip: guestDevicesTable.ip,
      userAgent: guestDevicesTable.userAgent,
      createdAt: guestDevicesTable.createdAt,
    })
    .from(guestDevicesTable)
    .where(eq(guestDevicesTable.guestSlug, slug))
    .orderBy(asc(guestDevicesTable.createdAt));
  const { listGuestCredentials } = await import("@/db");
  const credentials = await listGuestCredentials(slug);
  // `count` = bound surfaces (devices + passkey credentials): the console's
  // first-bind waiting modal and bind-state indicators poll this number, and
  // in passkey mode enrollment creates a credential, not a device row.
  const firstBoundAt = [rows[0]?.createdAt ?? null, credentials[0]?.createdAt ?? null]
    .filter(Boolean)
    .sort()[0] ?? null;
  return json({
    count: rows.length + credentials.length,
    firstBoundAt,
    credentials: credentials.map((c) => ({
      id: c.id,
      credentialId: c.credentialId,
      label: c.label,
      deviceType: c.deviceType,
      backedUp: c.backedUp,
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt,
    })),
    devices: rows.map((r) => {
      const { browser, os } = parseUserAgent(r.userAgent ?? "");
      return {
        id: r.id,
        label: r.label,
        browser,
        os,
        ip: r.ip,
        createdAt: r.createdAt,
      };
    }),
  });
};

/** Admin recovery: remove ALL device bindings so the link can bind once again. */
export const DELETE: APIRoute = async ({ params, request, cookies, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));
  const result = await unlinkGuestDevicesCore(slug, { actor });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};

/**
 * PUBLIC endpoint (no admin auth): binds the guest link to this browser by
 * registering its `deviceKey`. The key itself is the secret — only its
 * SHA-256 hash is stored, never the raw value alongside other data.
 *
 * Single binding por defecto: el PRIMER device gana. Re-postear la misma key
 * es idempotente (success); otra key con 1+ bindings da 409 salvo que el
 * acceso tenga multi-device con contraseña y esta sea correcta, en cuyo caso
 * se permite un número ilimitado de devices (cada uno con password).
 * El admin puede desvincular desde la consola.
 */
const postDevices: APIRoute = async ({ params, request, clientAddress }) => {
  await ensureTrustedProxies();
  const ip = getClientIp(request, clientAddress);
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
  // Passkey-protected accesses enroll/assert credentials instead of binding
  // a deviceKey: the legacy bind path must never become a bypass around it.
  if (guest.requirePasskey) {
    return json({ error: "This access uses a passkey instead of a device key", code: "passkey_required" }, 403);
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
  const bound = await countGuestDevices(slug);
  // Security: the first device only auto-binds within 5 minutes of the link
  // being issued; after that an unbound link is dead until reissued.
  if (bound === 0 && (await isFirstBindExpired(guest))) {
    return json({ error: "Link activation window expired", code: "bind_window_expired" }, 403);
  }
  if (bound >= 1) {
    const allowMulti = Boolean((guest as any).allowMultiDevice);
    const storedHash = await getGuestPasswordHash(slug);
    if (!(allowMulti && storedHash)) {
      return json({ error: "This access is already linked to another device", code: "device_already_registered" }, 409);
    }
    // Multi-device con password: rate-limit específico anti fuerza bruta.
    const pwLimited = passwordLimiter.check(`guest-pw:${ip}:${slug}`);
    if (!pwLimited.allowed) {
      return json(
        { error: "Too many attempts", code: "rate_limited", retryAfter: pwLimited.retryAfter },
        429,
      );
    }
    const pwGlobal = passwordGlobalLimiter.check(`guest-pw-global:${slug}`);
    if (!pwGlobal.allowed) {
      return json(
        { error: "Too many attempts", code: "rate_limited", retryAfter: pwGlobal.retryAfter },
        429,
      );
    }
    const password =
      typeof (body as Record<string, unknown> | null)?.password === "string"
        ? ((body as Record<string, string>).password as string)
        : "";
    if (!password) {
      return json({ error: "password required", code: "password_required" }, 403);
    }
    if (!verifyGuestPassword(password, storedHash)) {
      return json({ error: "Invalid password", code: "invalid_password" }, 403);
    }
  }

  try {
    await registerDevice(slug, raw, {
      ip,
      userAgent: request.headers.get("user-agent"),
    });
  } catch (e) {
    // T3 backstop (cross-process twin outside the in-process lock): a
    // uniqueness loss on (guest_slug, device_hash) is already-bound, never
    // a 500 — same key reads back as idempotent success, anything else 409.
    if (!isUniqueViolation(e)) throw e;
    if (await isDeviceRegistered(slug, raw)) {
      return json({ success: true, already: true }, 200);
    }
    return json({ error: "This access is already linked to another device", code: "device_already_registered" }, 409);
  }
  // B08: first bind of this link (0 -> 1) notifies the admin exactly once;
  // repeat posts of the same key return earlier with `already: true`, and
  // multi-device additions (bound >= 1) never re-fire this event.
  if (bound === 0) {
    await notifyFirstDeviceBind({
      slug,
      guestName: guest.name,
      lang: resolveRequestNotifyLang(request.headers),
    });
  }
  return json({ success: true }, 201);
};

/**
 * T3: serialize the whole check+register section per slug. The twin re-reads
 * `bound` inside the lock, so exactly one concurrent first bind wins (201)
 * and the other gets the normal already-bound outcome (409, or idempotent
 * 200 `already: true` for the same key) instead of both registering.
 */
export const POST: APIRoute = async (ctx) => {
  const slug = (ctx as { params?: { slug?: string } }).params?.slug;
  if (!slug) return postDevices(ctx);
  return withGuestBindLock(slug, () => postDevices(ctx));
};
