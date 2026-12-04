import type { APIRoute } from "astro";
import { IS_ADDON, SUPERVISOR_TOKEN } from "@/env";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  if (!IS_ADDON) {
    return json(
      { error: "Restart the server manually to apply the new configuration", code: "manual_restart" },
      400,
    );
  }
  try {
    const res = await fetch("http://supervisor/addons/self/restart", {
      method: "POST",
      headers: { Authorization: `Bearer ${SUPERVISOR_TOKEN}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return json({ error: `Supervisor refused the restart (HTTP ${res.status})`, code: "restart_failed" }, 502);
    }
    return json({ ok: true });
  } catch (e) {
    return json({ error: `Could not reach the Supervisor: ${(e as Error)?.message || e}`, code: "restart_failed" }, 502);
  }
};
