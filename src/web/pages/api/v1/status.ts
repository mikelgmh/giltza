import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { buildStatus } from "@/shared/status-api";

/** Health/status payload for polls (scope `read`). */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const denied = await requireApiToken(request, "read", clientAddress);
  if (denied) return denied;

  return json(await buildStatus());
};
