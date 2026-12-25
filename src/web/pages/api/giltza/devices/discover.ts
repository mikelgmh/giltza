import type { APIRoute } from "astro";
import { getAllEntities } from "@/db";
import { DOMAIN_SERVICE_MAP } from "@/shared/ha-client";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { resolveHaConfig, fetchHaStates, json } from "@/shared/giltza";

// B09 contract: every candidate already carries `domain` + `service`;
// `total` and `domainCounts` are ADDED (additive — the default response
// shape is preserved) so the console can filter by domain with counts that
// the visible 5-row pagination cannot hide. Counts are over the RETURNED
// candidates (after excluding already-linked entities), so they always
// match the list the UI shows.
//
// Area grouping is deliberately NOT here: GET /api/states carries no area,
// and deriving it would need HA's entity registry — a different source we
// do not invent or call. Documented limitation, see block report.
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const { url, token } = await resolveHaConfig();
  const states = await fetchHaStates(url, token);
  if (!states) {
    return json({ candidates: [], haReachable: false, total: 0, domainCounts: {} });
  }

  const existing = await getAllEntities();
  const existingIds = new Set(existing.map((e) => e.entity_id));

  const candidates = states
    .filter((s) => {
      const domain = s.entity_id.split(".")[0];
      return !!domain && !!DOMAIN_SERVICE_MAP[domain] && !existingIds.has(s.entity_id);
    })
    .map((s) => {
      const domain = s.entity_id.split(".")[0]!;
      return {
        entity_id: s.entity_id,
        friendly_name: s.friendly_name ?? s.entity_id,
        domain,
        service: DOMAIN_SERVICE_MAP[domain]!,
        state: s.state,
      };
    })
    .sort((a, b) => {
      if (a.domain === "lock" && b.domain !== "lock") return -1;
      if (a.domain !== "lock" && b.domain === "lock") return 1;
      return a.entity_id.localeCompare(b.entity_id);
    });

  const domainCounts: Record<string, number> = {};
  for (const c of candidates) {
    domainCounts[c.domain] = (domainCounts[c.domain] ?? 0) + 1;
  }

  return json({ candidates, haReachable: true, total: candidates.length, domainCounts });
};
