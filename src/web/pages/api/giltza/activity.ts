import type { APIRoute } from "astro";
import { getRecentLogsWithUsers, listGuests } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }

  const url = new URL(request.url);
  const raw = Number(url.searchParams.get("limit") || "100");
  const limit = Number.isFinite(raw) ? Math.min(Math.max(1, Math.floor(raw)), 100) : 100;

  const logs = await getRecentLogsWithUsers(limit);
  const guests = await listGuests();
  const names = new Map(guests.map((g) => [g.slug, g.name]));

  return json(
    logs.map((l) => {
      const guestName = l.guestSlug ? (names.get(l.guestSlug) ?? null) : null;
      const who = guestName ?? "—";
      const label = `${l.success ? "Apertura correcta" : "Intento fallido"} · ${l.entityId} · ${who}`;
      // B01: motive code + device label ride along per row (null on legacy
      // rows predating the migration). B03 will surface them in the UI.
      return { ...l, guestName, errorCode: l.errorCode ?? null, deviceLabel: l.deviceLabel ?? null, label };
    }),
  );
};
