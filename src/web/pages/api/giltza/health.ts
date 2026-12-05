import type { APIRoute } from "astro";
import { APP_VERSION } from "@/env";
import { buildHealthPayload, json } from "@/shared/giltza";
import { getEffectiveConfig } from "@/shared/setup";

/**
 * Public liveness probe (no auth by design): lets any browser — including
 * one outside the home LAN — verify that the public URL really reaches this
 * server. Exposes only the app name, version and public URL plus two
 * derived booleans. No secrets, hashes or tokens ever leave here.
 */
export const GET: APIRoute = async () => {
  const { externalUrl } = await getEffectiveConfig();
  return json(buildHealthPayload(externalUrl, APP_VERSION));
};
