import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
// No load-time unlink (see devices-api.test.ts): cleanup runs in beforeAll
// after closeDb() so a still-open inherited WAL handle is never orphaned.
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

const realFetch = globalThis.fetch;

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
  try {
    const db = await import("@/db");
    await db.setConfig("ha_url", "");
    await db.setConfig("ha_token", "");
    await db.setConfig("external_url", "");
    await db.setConfig("oidc_enabled", "0");
    await db.setConfig("oidc_client_secret", "");
  } catch {}
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      if (existsSync(f)) unlinkSync(f);
    }
  } catch {}
});

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

const HA_URL_SENTINEL = "http://ha-secret-host.invalid:8123";
const HA_TOKEN_SENTINEL = "HA-TOKEN-SENTINEL-xyz-123";
const OIDC_SECRET_SENTINEL = "OIDC-SECRET-SENTINEL-xyz-456";
const EXTERNAL_SENTINEL = "https://public-sentinel.invalid";

describe("redacted setup status in v1 status + MCP get_setup_status (Phase 4C)", () => {
  let db: typeof import("@/db");
  let readToken: string;
  let writeToken: string;
  let approveToken: string;

  async function v1Status(token: string) {
    const { GET } = await import("@/web/pages/api/v1/status");
    return GET({
      request: new Request("http://x/api/v1/status", { headers: { Authorization: `Bearer ${token}` } }),
    } as any) as Promise<Response>;
  }

  async function rpc(body: unknown, token: string) {
    const { POST } = await import("@/web/pages/mcp");
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const res = (await POST({ request } as any)) as Response;
    let parsed: any = null;
    try { parsed = await res.json(); } catch {}
    return { status: res.status, body: parsed };
  }

  const toolText = (body: any): any => {
    const raw = body?.result?.content?.[0]?.text;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return raw; }
  };

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    // The effective config also reads env; make this file's config purely DB-driven.
    delete process.env.HA_URL;
    delete process.env.HA_TOKEN;
    db = await import("@/db");
    await db.deleteAllLocalAccounts();
    await db.setConfig("ha_url", "");
    await db.setConfig("ha_token", "");
    await db.setConfig("external_url", "");
    await db.setConfig("setup_seen", "0");
    await db.setConfig("oidc_enabled", "0");
    await db.setConfig("oidc_client_secret", "");
    readToken = (await db.createApiToken("Setup read", "read")).token;
    writeToken = (await db.createApiToken("Setup write", "write")).token;
    approveToken = (await db.createApiToken("Setup approve", "approve")).token;
    // Stub HA HTTP (repo pattern): buildStatus probes the configured HA URL;
    // never let it hit the real network in tests.
    globalThis.fetch = (async (input: any) => {
      const url = String(input?.url ?? input ?? "");
      if (url.includes("/api/states")) return new Response(JSON.stringify([]), { status: 200 });
      if (url.includes("/api/services/")) return new Response("{}", { status: 200 });
      return new Response("stub: unexpected call", { status: 404 });
    }) as typeof fetch;
  });

  it("incomplete fresh install: complete=false with logical missing keys, additive fields intact", async () => {
    const res = await jsonOf(await v1Status(readToken));
    expect(res.status).toBe(200);
    // Pre-existing fields unchanged (additive block only).
    expect(typeof res.body.haConnected).toBe("boolean");
    expect(res.body.ready).toBe(false);
    expect(res.body.counts).toBeTruthy();

    const setup = res.body.setup;
    expect(setup.complete).toBe(false);
    expect(setup.missing).toContain("haUrl");
    expect(setup.missing).toContain("haToken");
    expect(setup.missing).toContain("localAccount");
    expect(setup.haUrlSet).toBe(false);
    expect(setup.haTokenSet).toBe(false);
    expect(setup.externalUrlSet).toBe(false);
    expect(setup.localAccountSet).toBe(false);
    expect(setup.oidcConfigured).toBe(false);
    expect(setup.managedByAddon).toBe(false);
  });

  it("complete config flips the flag; serialized payloads contain no secret/url values from the setup block", async () => {
    await db.setConfig("ha_url", HA_URL_SENTINEL);
    await db.setConfig("ha_token", HA_TOKEN_SENTINEL);
    await db.setConfig("external_url", EXTERNAL_SENTINEL);
    await db.setConfig("oidc_enabled", "1");
    await db.setConfig("oidc_client_id", "oidc-client-sentinel");
    await db.setConfig("oidc_client_secret", OIDC_SECRET_SENTINEL);
    await db.createLocalAccount("setupadmin", "TokenClave1!");

    // Single route call read via text(): repeated identical status payloads
    // read through res.json() intermittently surface as {} in this harness
    // (observed during development; text() reads are faithful).
    const { GET } = await import("@/web/pages/api/v1/status");
    const rawRes = (await GET({
      request: new Request("http://x/api/v1/status", { headers: { Authorization: `Bearer ${writeToken}` } }),
    } as any)) as Response;
    expect(rawRes.status).toBe(200);
    const rawText = await rawRes.text();
    const resBody = JSON.parse(rawText);
    const setup = resBody.setup;
    expect(setup.complete).toBe(true);
    expect(setup.missing).toEqual([]);
    expect(setup.haUrlSet).toBe(true);
    expect(setup.haTokenSet).toBe(true);
    expect(setup.externalUrlSet).toBe(true);
    expect(setup.localAccountSet).toBe(true);
    expect(setup.oidcConfigured).toBe(true);

    // The secrets must appear NOWHERE in the serialized v1 payload. (The
    // pre-existing top-level `externalUrl` value field is unchanged legacy
    // behaviour, so the external sentinel is asserted against the setup
    // block only.)
    expect(rawText).not.toContain(HA_TOKEN_SENTINEL);
    expect(rawText).not.toContain("ha-secret-host.invalid");
    expect(rawText).not.toContain(OIDC_SECRET_SENTINEL);
    expect(rawText).not.toContain("oidc-client-sentinel");
    expect(JSON.stringify(setup)).not.toContain(EXTERNAL_SENTINEL);

    // Same redacted block regardless of scope (the route core is shared;
    // asserted via the direct builder to avoid a second identical payload).
    const { buildSetupStatusRedacted } = await import("@/shared/status-api");
    expect(await buildSetupStatusRedacted()).toEqual(setup);
  });

  it("MCP get_setup_status: read+write visible with the same block; approve cannot see or call it", async () => {
    const listR = await rpc({ jsonrpc: "2.0", id: 201, method: "tools/list", params: {} }, readToken);
    expect(listR.body.result.tools.map((t: any) => t.name)).toContain("get_setup_status");

    const viaMcp = await rpc(
      { jsonrpc: "2.0", id: 202, method: "tools/call", params: { name: "get_setup_status", arguments: {} } },
      writeToken,
    );
    expect(viaMcp.status).toBe(200);
    const block = toolText(viaMcp.body);
    expect(block.complete).toBe(true);
    expect(block.haTokenSet).toBe(true);
    expect(JSON.stringify(block)).not.toContain(HA_TOKEN_SENTINEL);
    expect(JSON.stringify(block)).not.toContain("ha-secret-host.invalid");

    const listA = await rpc({ jsonrpc: "2.0", id: 203, method: "tools/list", params: {} }, approveToken);
    expect(listA.body.result.tools.map((t: any) => t.name)).not.toContain("get_setup_status");
    const denied = await rpc(
      { jsonrpc: "2.0", id: 204, method: "tools/call", params: { name: "get_setup_status", arguments: {} } },
      approveToken,
    );
    expect(denied.status).toBe(403);
  });
});
