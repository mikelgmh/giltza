/**
 * @deprecated Legacy HA-connection editing from before the setup wizard.
 * Kept functional for compatibility (no in-repo callers remain); new
 * integrations must use the setup wizard / Ajustes screens instead.
 * Do not remove without a migration note for external callers.
 */
import type { APIRoute } from "astro";
import { getConfig, setConfig } from "@/db";
import { HA_URL, HA_TOKEN, IS_ADDON } from "@/env";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

async function current() {
  const dbUrl = await getConfig("ha_url");
  const dbToken = await getConfig("ha_token");
  return {
    haUrl: dbUrl ?? HA_URL ?? "",
    haTokenSet: !!((dbToken ?? HA_TOKEN) || ""),
    managedByAddon: IS_ADDON,
  };
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }
  return json(await current());
};

export const PUT: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }
  if (IS_ADDON) {
    return json({ error: "HA connection is managed by the add-on", managedByAddon: true }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  if (body?.ha_url !== undefined) {
    if (typeof body.ha_url !== "string") {
      return json({ error: "ha_url must be a string" }, 400);
    }
    await setConfig("ha_url", body.ha_url.trim());
  }
  if (body?.ha_token !== undefined) {
    if (typeof body.ha_token !== "string") {
      return json({ error: "ha_token must be a string" }, 400);
    }
    if (body.ha_token) {
      await setConfig("ha_token", body.ha_token);
    }
  }

  return json({ success: true, ...(await current()) });
};
