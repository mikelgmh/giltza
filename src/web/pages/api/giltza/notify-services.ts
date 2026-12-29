import type { APIRoute } from "astro";
import { getConfig } from "@/db/config";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { resolveHaConfig, json } from "@/shared/giltza";
import { fetchHaServices, listNotifyTargets } from "@/shared/ha-client";
import { NOTIFY_DEFAULT_SERVICE } from "@/shared/admin-notify";
import type { HaServiceInfo } from "@/shared/ha-client";

/**
 * Admin-only picker data for the approval notify-device selector: HA
 * `notify` services from GET /api/services (mobile_app targets first,
 * persistent_notification always present as fallback). `defaultService`
 * is the currently effective global target (notify_domain/notify_service
 * config, else the persistent_notification default). Degrades to the
 * fallback-only list with haReachable=false when HA is unreachable; the
 * HA token is never exposed.
 */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let defaultService: HaServiceInfo = {
    domain: NOTIFY_DEFAULT_SERVICE.domain,
    service: NOTIFY_DEFAULT_SERVICE.service,
  };
  try {
    const domain = (await getConfig("notify_domain"))?.trim();
    const service = (await getConfig("notify_service"))?.trim();
    if (domain && service) defaultService = { domain, service };
  } catch {}

  const { url, token } = await resolveHaConfig();
  const services = url && token ? await fetchHaServices(url, token) : null;
  return json({
    services: listNotifyTargets(services),
    defaultService: `${defaultService.domain}/${defaultService.service}`,
    haReachable: services !== null,
  });
};
