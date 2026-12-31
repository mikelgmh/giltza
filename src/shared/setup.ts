import { IS_ADDON, explicitEntry } from "@/env";
import { validateLocalAccountFields } from "./local-account";
import { normalizeTrustedProxies } from "./trusted-proxies";
import { normalizeAdminTheme, isValidAdminTheme, type AdminThemeId } from "./admin-theme";
import { normalizeOidcIssuer, type OidcRelyingPartyConfig } from "./oidc";
import { HA_TIMEOUTS } from "./ha-client";
import { validateSmtpInput, type PublicSmtpSettings, type SmtpSettings } from "./email-settings";

export type ConfigSource = "env" | "options" | "db" | "none";

export interface ExplicitConfig {
  haUrl: string;
  haUrlSource: ConfigSource;
  haToken: string;
  haTokenSource: ConfigSource;
  externalUrl: string;
  externalUrlSource: ConfigSource;
  managedByAddon: boolean;
  /** OIDC (Pocket ID) explicit env values; optional for legacy callers/tests. */
  oidcEnabled?: boolean;
  oidcEnabledSource?: ConfigSource;
  oidcIssuerUrl?: string;
  oidcIssuerUrlSource?: ConfigSource;
  oidcClientId?: string;
  oidcClientIdSource?: ConfigSource;
  oidcClientSecret?: string;
  oidcClientSecretSource?: ConfigSource;
}

export interface EffectiveConfig {
  haUrl: string;
  haToken: string;
  externalUrl: string;
  trustedProxies: string;
  /** True once the operator saved through the wizard or Ajustes (even skipping the URL). */
  setupSeen: boolean;
  managedByAddon: boolean;
  sources: Record<"haUrl" | "haToken" | "externalUrl" | "trustedProxies" | "oidcEnabled" | "oidcIssuerUrl" | "oidcClientId" | "oidcClientSecret", ConfigSource>;
  /** OIDC (Pocket ID) relying-party config. The linked identity is DB-only:
   *  linking is a deliberate in-app action, never an env declaration. */
  oidcEnabled: boolean;
  oidcIssuerUrl: string;
  oidcClientId: string;
  oidcClientSecret: string;
  oidcLinkedSub: string;
  oidcLinkedEmail: string;
  /** Admin console colour theme (Ajustes → Apariencia); DB-only, normalized. */
  adminTheme: AdminThemeId;
}

/** Explicit operator config (environment variables), as resolved today. */
export function readExplicitConfig(): ExplicitConfig {
  const haUrl = explicitEntry("HA_URL");
  const haTokenEnv = explicitEntry("HA_TOKEN");
  const supervisor =
    typeof process.env.SUPERVISOR_TOKEN === "string" && process.env.SUPERVISOR_TOKEN
      ? { value: process.env.SUPERVISOR_TOKEN as string, source: "env" as const }
      : { value: "", source: "none" as const };
  const external = explicitEntry("EXTERNAL_URL");
  const oidcIssuer = explicitEntry("OIDC_ISSUER_URL");
  const oidcClientId = explicitEntry("OIDC_CLIENT_ID");
  const oidcSecret = explicitEntry("OIDC_CLIENT_SECRET");
  const oidcEnabledEnv = explicitEntry("OIDC_ENABLED");
  const oidcEnabled =
    oidcEnabledEnv.source === "env"
      ? ["1", "true", "yes"].includes(oidcEnabledEnv.value.trim().toLowerCase())
      : undefined;
  return {
    haUrl: haUrl.value,
    haUrlSource: haUrl.source,
    haToken: haTokenEnv.value || supervisor.value,
    haTokenSource: haTokenEnv.value ? haTokenEnv.source : supervisor.source,
    externalUrl: external.value.replace(/\/+$/, ""),
    externalUrlSource: external.source,
    managedByAddon: IS_ADDON,
    oidcEnabled,
    oidcEnabledSource: oidcEnabledEnv.source,
    oidcIssuerUrl: oidcIssuer.value,
    oidcIssuerUrlSource: oidcIssuer.source,
    oidcClientId: oidcClientId.value,
    oidcClientIdSource: oidcClientId.source,
    oidcClientSecret: oidcSecret.value,
    oidcClientSecretSource: oidcSecret.source,
  };
}

function pick(explicit: string, db: string | null): { value: string; fromDb: boolean } {
  if (explicit) return { value: explicit, fromDb: false };
  if (db) return { value: db, fromDb: true };
  return { value: "", fromDb: false };
}

/**
 * Effective configuration: explicit operator config (environment variables)
 * wins; the SQLite `config` table fills the gaps.
 */
export async function getEffectiveConfig(
  explicit: ExplicitConfig = readExplicitConfig(),
): Promise<EffectiveConfig> {
  let db: Record<string, string | null> = {};
  try {
    const { getConfig } = await import("@/db/config");
    const [haUrl, haToken, externalUrl, trustedProxies, setupSeen, oidcEnabled, oidcIssuerUrl, oidcClientId, oidcClientSecret, oidcLinkedSub, oidcLinkedEmail, adminTheme] = await Promise.all([
      getConfig("ha_url"),
      getConfig("ha_token"),
      getConfig("external_url"),
      getConfig("trusted_proxies"),
      getConfig("setup_seen"),
      getConfig("oidc_enabled"),
      getConfig("oidc_issuer_url"),
      getConfig("oidc_client_id"),
      getConfig("oidc_client_secret"),
      getConfig("oidc_linked_sub"),
      getConfig("oidc_linked_email"),
      getConfig("admin_theme"),
    ]);
    db = { ha_url: haUrl, ha_token: haToken, external_url: externalUrl, trusted_proxies: trustedProxies, setup_seen: setupSeen, oidc_enabled: oidcEnabled, oidc_issuer_url: oidcIssuerUrl, oidc_client_id: oidcClientId, oidc_client_secret: oidcClientSecret, oidc_linked_sub: oidcLinkedSub, oidc_linked_email: oidcLinkedEmail, admin_theme: adminTheme };
  } catch {
    db = {};
  }

  const haU = pick(explicit.haUrl, db.ha_url ?? null);
  const haT = pick(explicit.haToken, db.ha_token ?? null);
  const extRaw = pick(explicit.externalUrl, db.external_url ?? null);

  // Implicit Supervisor defaults (add-on only): internal core URL when the
  // operator configured nothing, mirroring how env.ts resolves HA today.
  let haUrl = haU.value;
  let haUrlSource: ConfigSource = haU.fromDb ? "db" : explicit.haUrlSource === "none" ? "none" : explicit.haUrlSource;
  if (!haUrl && explicit.managedByAddon) {
    haUrl = "http://supervisor/core";
    haUrlSource = "env";
  }
  const haToken = haT.value;
  const haTokenSource: ConfigSource = haT.fromDb ? "db" : explicit.haTokenSource === "none" ? "none" : explicit.haTokenSource;

  const externalUrl = extRaw.value.replace(/\/+$/, "");
  const trustRaw = (db.trusted_proxies ?? "").trim();

  // OIDC (Pocket ID): env wins for issuer/client id/secret/enabled; the
  // DB fills the gaps (Ajustes). The linked identity is DB-only.
  const oidcIssuerRaw = pick(explicit.oidcIssuerUrl ?? "", db.oidc_issuer_url ?? null);
  const oidcClientIdRaw = pick(explicit.oidcClientId ?? "", db.oidc_client_id ?? null);
  const oidcSecretRaw = pick(explicit.oidcClientSecret ?? "", db.oidc_client_secret ?? null);
  const oidcEnabled =
    explicit.oidcEnabled !== undefined ? explicit.oidcEnabled : (db.oidc_enabled ?? null) === "1";

  return {
    haUrl,
    haToken,
    externalUrl,
    trustedProxies: trustRaw,
    setupSeen: (db.setup_seen ?? null) === "1",
    managedByAddon: explicit.managedByAddon,
    sources: {
      haUrl: haUrlSource,
      haToken: haTokenSource,
      externalUrl: extRaw.fromDb ? "db" : explicit.externalUrlSource === "none" ? "none" : explicit.externalUrlSource,
      trustedProxies: trustRaw ? "db" : "none",
      oidcEnabled: explicit.oidcEnabled !== undefined ? (explicit.oidcEnabledSource ?? "env") : (db.oidc_enabled ?? null) === "1" ? "db" : "none",
      oidcIssuerUrl: oidcIssuerRaw.fromDb ? "db" : explicit.oidcIssuerUrlSource === "none" || explicit.oidcIssuerUrlSource === undefined ? "none" : explicit.oidcIssuerUrlSource,
      oidcClientId: oidcClientIdRaw.fromDb ? "db" : explicit.oidcClientIdSource === "none" || explicit.oidcClientIdSource === undefined ? "none" : explicit.oidcClientIdSource,
      oidcClientSecret: oidcSecretRaw.fromDb ? "db" : explicit.oidcClientSecretSource === "none" || explicit.oidcClientSecretSource === undefined ? "none" : explicit.oidcClientSecretSource,
    },
    oidcEnabled,
    oidcIssuerUrl: normalizeOidcIssuer(oidcIssuerRaw.value),
    oidcClientId: oidcClientIdRaw.value.trim(),
    oidcClientSecret: oidcSecretRaw.value,
    oidcLinkedSub: (db.oidc_linked_sub ?? "").trim(),
    oidcLinkedEmail: (db.oidc_linked_email ?? "").trim(),
    adminTheme: normalizeAdminTheme(db.admin_theme ?? null),
  };
}

/** Map the effective config onto the OIDC relying-party shape (`@/shared/oidc`). */
export function toOidcRelyingPartyConfig(eff: EffectiveConfig): OidcRelyingPartyConfig {
  return {
    enabled: eff.oidcEnabled,
    issuerUrl: eff.oidcIssuerUrl,
    clientId: eff.oidcClientId,
    clientSecret: eff.oidcClientSecret,
    linkedSub: eff.oidcLinkedSub,
    linkedEmail: eff.oidcLinkedEmail,
  };
}

export interface SetupStatus {
  complete: boolean;
  missing: string[];
}

/** Shape of GET /api/giltza/setup `values` (never includes secrets). */
export interface SetupValues {
  haUrl: string;
  haTokenSet: boolean;
  externalUrl: string;
  trustedProxies: string;
  /** Untrusted peer most often seen with forwarding headers (suggestion only). */
  suggestedProxy: string | null;
  managedByAddon: boolean;
  /** Standalone only: whether a local administrator account exists yet. */
  localAccountSet: boolean;
  /** OIDC (Pocket ID) config for Ajustes. The client secret is never
   *  returned — only whether one is stored (`oidcClientSecretSet`). */
  oidcEnabled: boolean;
  oidcIssuerUrl: string;
  oidcClientId: string;
  oidcClientSecretSet: boolean;
  /** Whether a Pocket ID identity is linked to the local admin. */
  oidcLinked: boolean;
  oidcLinkedEmail: string;
  /** Admin console colour theme id (Ajustes → Apariencia). */
  adminTheme: AdminThemeId;
  /** SMTP settings for automatic access emails. Password is write-only:
   *  this is the public view (`hasPassword`, never the password itself). */
  smtp: PublicSmtpSettings;
}

/**
 * `complete` = Home Assistant is configured AND the operator went through
 * the first-run wizard once (or set a public URL another way). Inside the
 * add-on HA is Supervisor-managed, so only the wizard visit is pending;
 * standalone additionally needs `haUrl` + `haToken`. The public URL itself
 * stays optional: saving it empty (or skipping) still counts as seen.
 */
export function computeSetupStatus(cfg: {
  haUrl: string;
  haToken: string;
  managedByAddon: boolean;
  externalUrl: string;
  setupSeen: boolean;
  /** Standalone: false = no local administrator account yet. Undefined
   *  (legacy callers/tests) counts as set to keep old semantics. */
  localAccount?: boolean;
}): SetupStatus {
  const missing: string[] = [];
  if (!cfg.managedByAddon) {
    if (!cfg.haUrl) missing.push("haUrl");
    if (!cfg.haToken) missing.push("haToken");
    if (cfg.localAccount === false) missing.push("localAccount");
  }
  if (missing.length === 0 && !cfg.setupSeen && !cfg.externalUrl) missing.push("web");
  return { complete: missing.length === 0, missing };
}

// ── Input validation (pure: no I/O, safe to unit-test) ──

export interface SetupInput {
  haUrl?: string;
  haToken?: string;
  externalUrl?: string;
  trustedProxies?: string;
  /** OIDC (Pocket ID): write-only secret — present + non-empty replaces
   *  the stored one; absent keeps it. Linked identity is managed by the
   *  dedicated link/unlink endpoints, never here. */
  oidcEnabled?: boolean;
  oidcIssuerUrl?: string;
  oidcClientId?: string;
  oidcClientSecret?: string;
  /** Local administrator fields: validated here so malformed pairs get
   *  field-level errors, but the setup PUT itself refuses them — the
   *  account is created only by POST /auth/create-local-account
   *  (wizard step 1), never via this config save. */
  localUsername?: string;
  localPassword?: string;
  /** Admin console colour theme id; validated against the allowlist. */
  adminTheme?: AdminThemeId;
  /** SMTP settings patch (Ajustes → correo); password write-only, empty keeps stored. */
  smtp?: Partial<SmtpSettings>;
}

export interface SetupFieldError {
  field: string;
  message: string;
}

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeExternalUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Validate a PUT body. Only fields present are validated; returns the
 * normalized values to store. Never touches the network or the database.
 */
export function validateSetupInput(
  body: unknown,
): { ok: true; value: SetupInput } | { ok: false; errors: SetupFieldError[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: [{ field: "", message: "Invalid JSON body" }] };
  }
  const b = body as Record<string, unknown>;
  const errors: SetupFieldError[] = [];
  const value: SetupInput = {};
  const provided = ["haUrl", "haToken", "externalUrl", "trustedProxies", "oidcEnabled", "oidcIssuerUrl", "oidcClientId", "oidcClientSecret", "localUsername", "localPassword", "adminTheme", "smtp"].filter(
    (k) => b[k] !== undefined,
  );
  if (provided.length === 0) {
    return { ok: false, errors: [{ field: "", message: "Nothing to update" }] };
  }

  if (b.haUrl !== undefined) {
    if (typeof b.haUrl !== "string" || !b.haUrl.trim() || !isHttpUrl(b.haUrl.trim())) {
      errors.push({ field: "haUrl", message: "haUrl must be a valid http(s) URL" });
    } else {
      value.haUrl = b.haUrl.trim().replace(/\/+$/, "");
    }
  }
  if (b.haToken !== undefined) {
    if (typeof b.haToken !== "string" || !b.haToken.trim()) {
      errors.push({ field: "haToken", message: "haToken must be a non-empty string" });
    } else {
      value.haToken = b.haToken;
    }
  }
  if (b.externalUrl !== undefined) {
    if (typeof b.externalUrl !== "string") {
      errors.push({ field: "externalUrl", message: "externalUrl must be a string" });
    } else if (b.externalUrl.trim() !== "" && !isHttpUrl(b.externalUrl.trim())) {
      errors.push({ field: "externalUrl", message: "externalUrl must be a valid http(s) URL or empty" });
    } else {
      value.externalUrl = normalizeExternalUrl(b.externalUrl);
    }
  }
  if (b.localUsername !== undefined || b.localPassword !== undefined) {
    const accErrors = validateLocalAccountFields(b.localUsername, b.localPassword);
    for (const e of accErrors) errors.push(e);
    if (accErrors.length === 0) {
      value.localUsername = (b.localUsername as string).trim();
      value.localPassword = b.localPassword as string;
    }
  }
  if (b.oidcEnabled !== undefined) {
    if (typeof b.oidcEnabled !== "boolean") {
      errors.push({ field: "oidcEnabled", message: "oidcEnabled must be a boolean" });
    } else {
      value.oidcEnabled = b.oidcEnabled;
    }
  }
  if (b.oidcIssuerUrl !== undefined) {
    if (typeof b.oidcIssuerUrl !== "string") {
      errors.push({ field: "oidcIssuerUrl", message: "oidcIssuerUrl must be a string" });
    } else if (b.oidcIssuerUrl.trim() !== "" && !isHttpUrl(b.oidcIssuerUrl.trim())) {
      errors.push({ field: "oidcIssuerUrl", message: "oidcIssuerUrl must be a valid http(s) URL or empty" });
    } else {
      value.oidcIssuerUrl = normalizeOidcIssuer(b.oidcIssuerUrl);
    }
  }
  if (b.oidcClientId !== undefined) {
    if (typeof b.oidcClientId !== "string" || b.oidcClientId.trim().length > 256) {
      errors.push({ field: "oidcClientId", message: "oidcClientId must be a string up to 256 characters" });
    } else {
      value.oidcClientId = b.oidcClientId.trim();
    }
  }
  if (b.oidcClientSecret !== undefined) {
    // Write-only: an empty string means "keep the stored secret" (the
    // Ajustes form only sends a secret the operator actually typed).
    if (typeof b.oidcClientSecret !== "string" || b.oidcClientSecret.length > 1024) {
      errors.push({ field: "oidcClientSecret", message: "oidcClientSecret must be a string up to 1024 characters" });
    } else if (b.oidcClientSecret !== "") {
      value.oidcClientSecret = b.oidcClientSecret;
    }
  }
  if (b.adminTheme !== undefined) {
    if (!isValidAdminTheme(b.adminTheme)) {
      errors.push({ field: "adminTheme", message: "adminTheme must be one of: sage, ocean, violet, lagoon, amber" });
    } else {
      value.adminTheme = b.adminTheme;
    }
  }
  if (b.smtp !== undefined) {
    const checked = validateSmtpInput(b.smtp);
    if (!checked.ok) {
      errors.push({ field: "smtp", message: checked.error });
    } else {
      value.smtp = checked.value;
    }
  }
  if (b.trustedProxies !== undefined) {
    if (typeof b.trustedProxies !== "string") {
      errors.push({ field: "trustedProxies", message: "trustedProxies must be a string" });
    } else {
      const normalized = normalizeTrustedProxies(b.trustedProxies);
      if (normalized === null) {
        errors.push({ field: "trustedProxies", message: "trustedProxies must be comma-separated IPs/hostnames or empty" });
      } else {
        value.trustedProxies = normalized;
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value };
}

// ── Live probes (network; fetch is injectable for tests) ──

type FetchFn = typeof fetch;

export async function probeHa(
  url: string,
  token: string,
  fetchFn: FetchFn = fetch,
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  try {
    const res = await fetchFn(`${url.replace(/\/+$/, "")}/api/config`, {
      headers: { Authorization: `Bearer ${token}` },
      // B07: canonical /api/config timeout lives in ha-client (was a
      // divergent 15s here vs 10s in fetchHaVersion).
      signal: AbortSignal.timeout(HA_TIMEOUTS.configMs),
    });
    if (!res.ok) return { ok: false, error: `Home Assistant rejected the request (HTTP ${res.status})` };
    const data = (await res.json()) as any;
    if (typeof data?.version !== "string" || !data.version) {
      return { ok: false, error: "Home Assistant did not return a version" };
    }
    return { ok: true, version: data.version as string };
  } catch (e) {
    return { ok: false, error: `Could not reach Home Assistant: ${(e as Error)?.message || e}` };
  }
}

/**
 * Best-effort admin check over the HA websocket API (`auth/current_user`).
 * Returns `isAdmin: true/false` when the check could run, or `null` when the
 * environment has no websocket support for it (plain REST cannot tell admin
 * from non-admin users). Callers MUST treat `null` as "unknown, not denied":
 * the REST probe above already proved the caller holds a valid HA credential.
 *
 * `connectWs` is injectable for tests; by default it uses the global
 * WebSocket with a timeout.
 */
export async function probeHaAdmin(
  url: string,
  token: string,
  connectWs?: (wsUrl: string, token: string) => Promise<boolean | null>,
): Promise<{ ok: true; isAdmin: boolean | null } | { ok: false; error: string }> {
  const probe = await probeHa(url, token);
  if (!probe.ok) return probe;
  if (!connectWs) {
    if (typeof WebSocket === "undefined") return { ok: true, isAdmin: null };
    try {
      const isAdmin = await wsCurrentUserIsAdmin(url, token);
      return { ok: true, isAdmin };
    } catch {
      // HA reachable over REST but the websocket check failed (proxy
      // stripping Upgrade, timeout…): do not lock the owner out.
      return { ok: true, isAdmin: null };
    }
  }
  try {
    const wsUrl = url.replace(/\/+$/, "").replace(/^http/, "ws") + "/api/websocket";
    const isAdmin = await connectWs(wsUrl, token);
    return { ok: true, isAdmin };
  } catch (e) {
    return { ok: false, error: `Could not check HA admin role: ${(e as Error)?.message || e}` };
  }
}

function wsCurrentUserIsAdmin(url: string, token: string, timeoutMs = 10_000): Promise<boolean | null> {
  const wsUrl = url.replace(/\/+$/, "").replace(/^http/, "ws") + "/api/websocket";
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) {
      reject(e);
      return;
    }
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error("websocket timed out"));
    }, timeoutMs);
    let authed = false;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String((ev as MessageEvent).data));
        if (!authed && (msg.type === "auth_required" || msg.type === "auth_invalid")) {
          if (msg.type === "auth_invalid") {
            clearTimeout(timer);
            try { ws.close(); } catch {}
            reject(new Error("HA rejected the token"));
            return;
          }
          ws.send(JSON.stringify({ type: "auth", access_token: token }));
          return;
        }
        if (msg.type === "auth_ok") {
          authed = true;
          ws.send(JSON.stringify({ id: 1, type: "auth/current_user" }));
          return;
        }
        if (msg.type === "result" && msg.id === 1) {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          if (!msg.success) {
            // Old HA cores without `auth/current_user`: unknown, not denied.
            resolve(null);
            return;
          }
          resolve(msg.result?.is_admin === true);
          return;
        }
      } catch (e) {
        clearTimeout(timer);
        try { ws.close(); } catch {}
        reject(e);
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("websocket error"));
    };
  });
}
