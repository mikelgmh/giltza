import { describe, expect, test, afterAll } from "bun:test";
import { existsSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// T5 acceptance: a failed init (strict migration failure or a readonly
// database) must surface through getDb() instead of handing out the handle
// assigned before the failure — that handle is a half-migrated schema.
// The connection is a process-wide singleton bound to env at import time,
// so each scenario runs in a child `bun` process with its own
// DATABASE_URL (same pattern as tests/giltza/audit-migration.test.ts).

const repoRoot = join(import.meta.dir, "..", "..");
const scriptPath = join(repoRoot, ".connection-init-check.ts");
const stamp = `${Date.now()}-${process.pid}`;
const viewDbPath = join(tmpdir(), `giltza-t5-view-${stamp}.sqlite`);
const guestsViewDbPath = join(tmpdir(), `giltza-t5-guests-view-${stamp}.sqlite`);
const freshDbPath = join(tmpdir(), `giltza-t5-fresh-${stamp}.sqlite`);
const readonlyDbPath = join(tmpdir(), `giltza-t5-ro-${stamp}.sqlite`);

const SCRIPT = `
const mode = process.argv[2];
if (mode === "seed-view") {
  const { Database } = await import("bun:sqlite");
  const db = new Database(process.env.DATABASE_URL!);
  // A VIEW named entities makes the strict entities.payload migration fail
  // with "Cannot add a column to a view" AFTER _db was already assigned.
  db.run(\`CREATE VIEW entities AS SELECT 1 AS id, 'x' AS name\`);
  db.close();
  console.log("VIEW_SEEDED");
} else if (mode === "seed-guests-view") {
  const { Database } = await import("bun:sqlite");
  const db = new Database(process.env.DATABASE_URL!);
  // A VIEW named guests makes the (formerly warn-and-continue)
  // guests.expiry_preset ALTER fail with "Cannot add a column to a view".
  // T20: that ALTER is now strict too, so init must fail fast on it.
  db.run(\`CREATE VIEW guests AS SELECT 'x' AS slug, 'X' AS name\`);
  db.close();
  console.log("GUESTS_VIEW_SEEDED");
} else {
  const { getDb, closeDb } = await import("./src/db/connection.ts");
  try {
    const db: any = await getDb();
    console.log("GETDB_OK");
    const rows = await db.all(\`PRAGMA busy_timeout\`);
    console.log("BUSY_TIMEOUT=" + rows[0].timeout);
  } catch (e) {
    console.log("GETDB_ERROR=" + (e instanceof Error ? e.message : String(e)));
  }
  try { await closeDb(); } catch {}
}
`;

function runChild(mode: "seed-view" | "seed-guests-view" | "check", dbPath: string): {
  stdout: string;
  stderr: string;
  exitCode: number;
} {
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

function cleanupFile(p: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      chmodSync(p + suffix, 0o644);
    } catch {}
    try {
      if (existsSync(p + suffix)) rmSync(p + suffix, { force: true });
    } catch {}
  }
}

afterAll(() => {
  try {
    if (existsSync(scriptPath)) rmSync(scriptPath, { force: true });
  } catch {}
  cleanupFile(viewDbPath);
  cleanupFile(guestsViewDbPath);
  cleanupFile(freshDbPath);
  cleanupFile(readonlyDbPath);
});

describe("DB init fail-fast (T5)", () => {
  test("failed strict migration: getDb surfaces _initError, never the half-migrated handle", () => {
    writeFileSync(scriptPath, SCRIPT);
    const seed = runChild("seed-view", viewDbPath);
    expect(seed.exitCode).toBe(0);
    expect(seed.stdout).toContain("VIEW_SEEDED");

    const check = runChild("check", viewDbPath);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("GETDB_ERROR=");
    expect(check.stdout).not.toContain("GETDB_OK");
    expect(check.stderr).toContain('required schema migration "entities.payload" failed');
  }, 60_000);

  test("non-audit boot ALTER failure is fatal too (T20): guests.expiry_preset strict", () => {
    writeFileSync(scriptPath, SCRIPT);
    const seed = runChild("seed-guests-view", guestsViewDbPath);
    expect(seed.exitCode).toBe(0);
    expect(seed.stdout).toContain("GUESTS_VIEW_SEEDED");

    const check = runChild("check", guestsViewDbPath);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("GETDB_ERROR=");
    expect(check.stdout).not.toContain("GETDB_OK");
    expect(check.stderr).toContain('required schema migration "guests.expiry_preset" failed');
  }, 60_000);

  test("healthy fresh database: getDb serves and busy_timeout is 5000", () => {
    writeFileSync(scriptPath, SCRIPT);
    const check = runChild("check", freshDbPath);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("GETDB_OK");
    expect(check.stdout).toContain("BUSY_TIMEOUT=5000");
  }, 60_000);

  // chmod-based readonly is meaningless on Windows and for root (uid 0
  // ignores file modes); the strict-migration test above covers the same
  // getDb contract deterministically everywhere.
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  test.skipIf(process.platform === "win32" || isRoot)(
    "readonly fully-migrated database: getDb refuses instead of serving",
    () => {
      writeFileSync(scriptPath, SCRIPT);
      // First boot writable so the schema is complete; closeDb in the
      // child checkpoints WAL. Then remove write permission everywhere.
      const boot = runChild("check", readonlyDbPath);
      expect(boot.stdout).toContain("GETDB_OK");
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          chmodSync(readonlyDbPath + suffix, 0o444);
        } catch {}
      }
      try {
        const check = runChild("check", readonlyDbPath);
        expect(check.exitCode).toBe(0);
        expect(check.stdout).toContain("GETDB_ERROR=");
        expect(check.stdout).not.toContain("GETDB_OK");
        // Exact failing step (probeWritable write vs earlier WAL pragma)
        // depends on the SQLite build; the refusal is the contract.
        expect(check.stdout + check.stderr).toMatch(/readonly|user_version|busy|WRITE|SQLITE_/i);
      } finally {
        for (const suffix of ["", "-wal", "-shm"]) {
          try {
            chmodSync(readonlyDbPath + suffix, 0o644);
          } catch {}
        }
      }
    },
    60_000,
  );
});
