import type { APIRoute } from "astro";
import { deleteEntity } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/llave";

export const DELETE: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const id = Number(params.id);
  if (!Number.isInteger(id)) {
    return json({ error: "Invalid id", code: "invalid_body" }, 400);
  }

  await deleteEntity(id);
  return json({ success: true });
};
