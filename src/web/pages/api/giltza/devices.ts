import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { getClientIp, json } from "@/shared/giltza";
import { ACTIVITY_TOTAL_HEADER } from "@/shared/activity-api";
import { createDeviceFromBody, listDevicesPage, listDevicesWithState } from "@/shared/device-api";
import { adminSessionActor, parseListParams } from "@/shared/guest-api";

async function requireAdmin(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<boolean> {
  return (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
}

// Thin session-authenticated wrapper over `@/shared/device-api` (also backs
// the token-authenticated `/api/v1/devices`).
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  // Phase 4A pass-through only when params are supplied (console default
  // full list unchanged otherwise).
  const parsed = parseListParams(new URL(request.url).searchParams, { allowActiveValid: false });
  if (!parsed.ok) {
    return json({ error: parsed.error, code: parsed.code }, 400);
  }
  if (!parsed.present) {
    return json(await listDevicesWithState());
  }
  const { rows, total } = await listDevicesPage(parsed.query);
  const res = json(rows);
  res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
  return res;
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await createDeviceFromBody(body, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
