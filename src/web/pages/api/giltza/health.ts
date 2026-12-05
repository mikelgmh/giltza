import type { APIRoute } from "astro";
import { APP_VERSION } from "@/env";
import { buildHealthPayload } from "@/shared/giltza";
import { getEffectiveConfig } from "@/shared/setup";

/**
 * Public liveness probe (no auth by design): lets any browser — including
 * one outside the home LAN — verify that the public URL really reaches this
 * server. Exposes only the app name, version and public URL plus two
 * derived booleans. No secrets, hashes or tokens ever leave here.
 *
 * Credentialless on purpose (`fetch` sends no cookies here), so cross-origin
 * reads are safe: `Access-Control-Allow-Origin: *` lets the admin console
 * (often served from another origin, e.g. home.*) check the public URL.
 */
export const GET: APIRoute = async () => {
  const { externalUrl } = await getEffectiveConfig();
  return new Response(JSON.stringify(buildHealthPayload(externalUrl, APP_VERSION)), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
};
