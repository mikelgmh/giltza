import { describe, expect, test, afterAll } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatDatabaseTarget, redactDatabaseUrl } from "@/env";

// T11: boot/dev logs must never print DATABASE_URL credentials. These
// canaries stand in for a real PG password, username and query secret;
// none of them may appear in the redacted rendering or in a captured
// log line built from it. The child-process case additionally proves the
// init-failure logger scrubs driver errors without a live PG (connection
// refused on 127.0.0.1:1).

const CANARY_PASSWORD = "CANARY_PW_7c41-secret";
const CANARY_USER = "canaryuser";
const CANARY_QUERY_SECRET = "CANARY_QUERY_9d02";
const PG_URL = `postgres://${CANARY_USER}:${CANARY_PASSWORD}@db.internal:5433/giltza?password=${CANARY_QUERY_SECRET}&sslmode=require`;

function expectNoCanary(text: string): void {
  expect(text).not.toContain(CANARY_PASSWORD);
  expect(text).not.toContain(CANARY_USER);
  expect(text).not.toContain(CANARY_QUERY_SECRET);
}

describe("database URL redaction (T11)", () => {
  test("postgres: only host:port/dbname survives (no userinfo, password, query or fragment)", () => {
    const out = redactDatabaseUrl(`${PG_URL}#canary-fragment`);
    expect(out).toBe("db.internal:5433/giltza");
    expectNoCanary(out);
    expect(out).not.toContain("@");
    expect(out).not.toContain("?");
    expect(out).not.toContain("#");
    expect(out).not.toContain("canary-fragment");
  });

  test("canary password never appears in captured log output", () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    try {
      console.log(`🗄️  Database: ${formatDatabaseTarget("postgres", PG_URL)}`);
    } finally {
      console.log = original;
    }
    const captured = lines.join("\n");
    expectNoCanary(captured);
    expect(captured).toContain("postgres");
    expect(captured).toContain("db.internal:5433/giltza");
  });

  test("postgresql scheme and percent-encoded password are redacted too", () => {
    const out = redactDatabaseUrl(`postgresql://${CANARY_USER}:CANARY%3APW%40x@db.example:5432/giltza`);
    expect(out).toBe("db.example:5432/giltza");
    expect(out).not.toContain("CANARY");
    expectNoCanary(out);
  });

  test("postgres without explicit port keeps host/dbname only", () => {
    expect(redactDatabaseUrl(`postgres://${CANARY_USER}:${CANARY_PASSWORD}@db.example/giltza`)).toBe("db.example/giltza");
  });

  test("sqlite paths and :memory: pass through (no credentials possible)", () => {
    expect(redactDatabaseUrl("/data/bot.sqlite")).toBe("/data/bot.sqlite");
    expect(redactDatabaseUrl("bot.sqlite")).toBe("bot.sqlite");
    expect(redactDatabaseUrl(":memory:")).toBe(":memory:");
    expect(redactDatabaseUrl("file:/tmp/giltza.sqlite?mode=rwc")).toBe("/tmp/giltza.sqlite");
    expect(formatDatabaseTarget("sqlite", "/data/bot.sqlite")).toBe("sqlite — /data/bot.sqlite");
  });

  test("unparseable URL-shaped input is never echoed", () => {
    const out = redactDatabaseUrl(`postgres://${CANARY_USER}:${CANARY_PASSWORD}@`);
    expect(out).toBe("(unparseable database url)");
    expectNoCanary(out);
  });
});

// --- Child-process boot with an unreachable PG --------------------------------

const repoRoot = join(import.meta.dir, "..", "..");
const scriptPath = join(repoRoot, ".db-redaction-check.ts");

const SCRIPT = `
const { getDb, closeDb } = await import("./src/db/connection.ts");
try {
  await getDb();
  console.log("GETDB_OK");
} catch (e) {
  console.log("GETDB_ERROR=" + (e instanceof Error ? e.message : String(e)));
}
try { await closeDb(); } catch {}
`;

afterAll(() => {
  try {
    if (existsSync(scriptPath)) rmSync(scriptPath, { force: true });
  } catch {}
});

describe("database URL redaction in boot logs (T11, child process)", () => {
  test("unreachable PG: init failure log contains no canary secret", () => {
    writeFileSync(scriptPath, SCRIPT);
    const proc = Bun.spawnSync([process.execPath, "run", scriptPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        DATABASE_PROVIDER: "postgres",
        DATABASE_URL: PG_URL,
        HA_URL: "",
        HA_TOKEN: "",
        SUPERVISOR_TOKEN: "",
      },
    });
    const stdout = proc.stdout.toString();
    const stderr = proc.stderr.toString();
    expect(stdout).toContain("GETDB_ERROR=");
    expect(stdout).not.toContain("GETDB_OK");
    expect(stderr).toContain("Database init failed:");
    expectNoCanary(stdout);
    expectNoCanary(stderr);
    expect(stdout + stderr).not.toContain("Database: postgres — postgres://");
  }, 60_000);
});
