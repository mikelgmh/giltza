import { describe, expect, test, afterAll } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// B02 acceptance: boot on a FRESH database and boot over a PRE-B01 database
// (old access_log schema, one legacy row) — columns must appear/show up in
// both engines' SQLite path without losing the legacy row. Postgres mirrors
// the same CREATE + ADD COLUMN IF NOT EXISTS list in connection.ts (no live
// PG in this environment; see report).
//
// The DB connection in src/db/connection.ts is a process-wide singleton bound
// to env at import time, so each scenario runs in a child `bun` process with
// its own DATABASE_URL. The child script lives briefly at the repo root (so
// tsconfig path aliases resolve) and is always removed.

const repoRoot = join(import.meta.dir, "..", "..");
const scriptPath = join(repoRoot, ".audit-migration-check.ts");
const stamp = `${Date.now()}-${process.pid}`;
const oldDbPath = join(tmpdir(), `giltza-old-${stamp}.sqlite`);
const freshDbPath = join(tmpdir(), `giltza-fresh-${stamp}.sqlite`);

const SCRIPT = `
const mode = process.argv[2];
if (mode === "seed-old") {
  const { Database } = await import("bun:sqlite");
  const db = new Database(process.env.DATABASE_URL!);
  // Pre-B01 access_log schema (exactly the old CREATE TABLE).
  db.run(\`CREATE TABLE access_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    pin_hash TEXT,
    entity_id TEXT NOT NULL,
    success INTEGER NOT NULL,
    ip TEXT,
    guest_slug TEXT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )\`);
  db.run(\`INSERT INTO access_log (entity_id, success, guest_slug) VALUES ('lock.legacy', 1, 'legacy-guest')\`);
  db.close();
  console.log("OLD_DB_SEEDED");
} else {
  const { logGuestAccess, getRecentLogs } = await import("./src/db/index.ts");
  const { closeDb } = await import("./src/db/connection.ts");
  await logGuestAccess({
    guestSlug: "legacy-guest",
    entityId: "lock.legacy",
    success: false,
    ip: "127.0.0.1",
    errorCode: "outside_area",
    deviceLabel: "old-phone",
  });
  const rows = await getRecentLogs(10);
  console.log("ROWS_JSON=" + JSON.stringify(rows));
  await closeDb();
}
`;

function runChild(mode: "seed-old" | "check", dbPath: string): { stdout: string; stderr: string; exitCode: number } {
  const proc = Bun.spawnSync([process.execPath, "run", scriptPath, mode], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DATABASE_PROVIDER: "sqlite",
      DATABASE_URL: dbPath,
      HA_URL: "",
      HA_TOKEN: "",
      SUPERVISOR_TOKEN: "",
    },
  });
  return {
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
    exitCode: proc.exitCode ?? -1,
  };
}

function parseRows(stdout: string): any[] {
  const line = stdout.split("\n").find((l) => l.startsWith("ROWS_JSON="));
  expect(line, `child did not print ROWS_JSON; stdout=${stdout}`).toBeDefined();
  return JSON.parse(line!.slice("ROWS_JSON=".length));
}

afterAll(() => {
  for (const p of [scriptPath, oldDbPath, freshDbPath]) {
    try {
      if (existsSync(p)) rmSync(p, { force: true });
    } catch {}
  }
  // WAL sidecars, if any.
  for (const p of [`${oldDbPath}-wal`, `${oldDbPath}-shm`, `${freshDbPath}-wal`, `${freshDbPath}-shm`]) {
    try {
      if (existsSync(p)) rmSync(p, { force: true });
    } catch {}
  }
});

describe("access_log audit columns migration (B02, SQLite)", () => {
  test("boot over a pre-B01 database: columns added, legacy row preserved, new writes carry motive+label", () => {
    writeFileSync(scriptPath, SCRIPT);
    const seed = runChild("seed-old", oldDbPath);
    expect(seed.exitCode).toBe(0);
    expect(seed.stdout).toContain("OLD_DB_SEEDED");

    const check = runChild("check", oldDbPath);
    expect(check.exitCode).toBe(0);
    const rows = parseRows(check.stdout);
    expect(rows).toHaveLength(2);

    const legacy = rows.find((r) => r.id === 1);
    expect(legacy).toBeDefined();
    expect(legacy.entityId).toBe("lock.legacy");
    expect(legacy.success).toBe(1);
    expect(legacy.guestSlug).toBe("legacy-guest");
    expect(legacy.errorCode).toBeNull();
    expect(legacy.deviceLabel).toBeNull();

    const fresh = rows.find((r) => r.id === 2);
    expect(fresh).toBeDefined();
    expect(fresh.success).toBe(0);
    expect(fresh.errorCode).toBe("outside_area");
    expect(fresh.deviceLabel).toBe("old-phone");
  }, 60_000);

  test("boot on a fresh database: tables created with audit columns, writes round-trip", () => {
    writeFileSync(scriptPath, SCRIPT);
    const check = runChild("check", freshDbPath);
    expect(check.exitCode).toBe(0);
    const rows = parseRows(check.stdout);
    expect(rows).toHaveLength(1);
    expect(rows[0].errorCode).toBe("outside_area");
    expect(rows[0].deviceLabel).toBe("old-phone");
  }, 60_000);
});
