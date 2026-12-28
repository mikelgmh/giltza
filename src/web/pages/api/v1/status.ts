import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { buildStatus } from "@/shared/status-api";

/** Health/status payload for polls (scope `read`). */
export const GET: APIRoute = async ({ request }) => {
  const denied = await requireApiToken(request, "read");
  if (denied) return denied;

  return json(await buildStatus());
};
