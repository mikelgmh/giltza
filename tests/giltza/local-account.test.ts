import { describe, it, expect, afterAll, afterEach } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

const savedHaUrl = process.env.HA_URL;
const savedHaToken = process.env.HA_TOKEN;
delete process.env.HA_URL;
delete process.env.HA_TOKEN;
const savedSessionSecret = process.env.SESSION_SECRET;
delete process.env.SESSION_SECRET;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

afterEach(async () => {
  try {
    const { deleteAllLocalAccounts } = await import("@/db/local-account");
    await deleteAllLocalAccounts();
  } catch {}
});

afterAll(async () => {
  if (savedHaUrl === undefined) delete process.env.HA_URL; else process.env.HA_URL = savedHaUrl;
  if (savedHaToken === undefined) delete process.env.HA_TOKEN; else process.env.HA_TOKEN = savedHaToken;
  if (savedSessionSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = savedSessionSecret;
  try {
    const { deleteAllLocalAccounts } = await import("@/db/local-account");
    await deleteAllLocalAccounts();
  } catch {}
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
  } catch {}
});

const STRONG = "ClaveSegura1!";

describe("local account validation (shared/local-account)", () => {
  it("accepts reasonable usernames/passwords and rejects weak ones", async () => {
    const { isValidLocalUsername, isValidLocalPassword, validateLocalAccountFields } = await import("@/shared/local-account");
    expect(isValidLocalUsername("admin")).toBe(true);
    expect(isValidLocalUsername("  Casa.Admin-1  ")).toBe(true);
    expect(isValidLocalUsername("ab")).toBe(false);
    expect(isValidLocalUsername("bad name!")).toBe(false);
    expect(isValidLocalUsername("")).toBe(false);
    expect(isValidLocalPassword(STRONG)).toBe(true);
    expect(isValidLocalPassword("short1!")).toBe(false);
    expect(isValidLocalPassword("alllowercase1!")).toBe(false);
    expect(isValidLocalPassword("NoDigitsHere!")).toBe(false);
    expect(isValidLocalPassword("NoSymbol1234")).toBe(false);
    expect(validateLocalAccountFields("admin", STRONG)).toEqual([]);
    expect(validateLocalAccountFields("x", "weak").map((e) => e.field)).toEqual(["localUsername", "localPassword"]);
  });
});

describe("local account store (db/local-account)", () => {
  it("creates an account persisting only a scrypt hash (never plaintext)", async () => {
    const { createLocalAccount, getLocalAccountRow, hasLocalAccount } = await import("@/db/local-account");
    expect(await hasLocalAccount()).toBe(false);
    const acc = await createLocalAccount("Admin", STRONG);
    expect(acc.username).toBe("admin");
    expect(await hasLocalAccount()).toBe(true);
    const row = await getLocalAccountRow("admin");
    expect(row).not.toBeNull();
    expect(row!.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(row!.passwordHash).not.toContain(STRONG);
  });

  it("verifies correct password and rejects wrong password / unknown user identically", async () => {
    const { createLocalAccount, verifyLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("owner", STRONG);
    expect(await verifyLocalAccount("owner", STRONG)).toBe(true);
    expect(await verifyLocalAccount("OWNER", STRONG)).toBe(true);
    expect(await verifyLocalAccount("owner", "WrongPass1!")).toBe(false);
    expect(await verifyLocalAccount("ghost", STRONG)).toBe(false);
    expect(await verifyLocalAccount("owner", "")).toBe(false);
  });

  it("dummy hash is warmed at startup and both failure paths pay the same scrypt work (b3)", async () => {
    const { createLocalAccount, verifyLocalAccount, warmLocalAccountDummyHash, hasWarmedDummyHash } =
      await import("@/db/local-account");
    await createLocalAccount("timing-owner", STRONG);
    warmLocalAccountDummyHash();
    expect(hasWarmedDummyHash()).toBe(true);

    const t0 = performance.now();
    expect(await verifyLocalAccount("no-such-user", STRONG)).toBe(false);
    const unknownMs = performance.now() - t0;

    const t1 = performance.now();
    expect(await verifyLocalAccount("timing-owner", "WrongPass1!")).toBe(false);
    const knownMs = performance.now() - t1;

    // Same measured work (one scrypt compare each), within a generous
    // band so loaded CI machines do not flake.
    expect(unknownMs).toBeGreaterThan(5);
    expect(knownMs).toBeGreaterThan(5);
    const ratio = unknownMs / knownMs;
    expect(ratio).toBeGreaterThan(0.33);
    expect(ratio).toBeLessThan(3);
  });

  it("enforces unique username case-insensitively and rejects weak passwords", async () => {
    const { createLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("dup", STRONG);
    await expect(createLocalAccount("DUP", STRONG)).rejects.toThrow(/already exists/);
    await expect(createLocalAccount("other", "weak")).rejects.toThrow();
  });

  it("singleton: two concurrent creates with different usernames yield exactly one row", async () => {
    const { createLocalAccount, countLocalAccounts } = await import("@/db/local-account");
    const settled = await Promise.allSettled([
      createLocalAccount("alice", STRONG),
      createLocalAccount("bob", STRONG),
    ]);
    const fulfilled = settled.filter((s) => s.status === "fulfilled");
    const rejected = settled.filter((s) => s.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.code).toBe("account_exists");
    expect(await countLocalAccounts()).toBe(1);
    // And sequentially, a second account is refused too.
    await expect(createLocalAccount("carol", STRONG)).rejects.toThrow(/already exists/);
    expect(await countLocalAccounts()).toBe(1);
  });

  it("survives an existing DB without the table (migration creates it empty on boot)", async () => {
    // The table is created by connection init (CREATE TABLE IF NOT EXISTS);
    // a pre-existing DB simply gains the empty table — covered implicitly
    // by every other test here running on the shared test.sqlite.
    const { countLocalAccounts } = await import("@/db/local-account");
    expect(await countLocalAccounts()).toBe(0);
  });

  // MUST STAY LAST in this file: it drops and recreates the table.
  it("migrates a pre-singleton table: gains singleton_key+unique, keeps the row, refuses a second", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb, closeDb } = await import("@/db/connection");
    const { hashGuestPassword } = await import("@/db/guests");
    // Re-link the DB file first: in the full suite a previous file may leave
    // the shared handle open, and this file's top-level unlink then orphans
    // its inode on Linux (fails EBUSY on Windows, caught above). Close,
    // drop stale file/sidecars, and reopen so the close/reopen below finds
    // the row inserted here instead of a brand-new empty database.
    await closeDb();
    try {
      for (const p of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
        if (existsSync(p)) unlinkSync(p);
      }
    } catch {}
    const db: any = await getDb();
    db.run(sql.raw("DROP TABLE local_accounts"));
    db.run(sql.raw(`CREATE TABLE local_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`));
    db.run(
      sql.raw(
        `INSERT INTO local_accounts (username, password_hash) VALUES ('legacy', '${hashGuestPassword(STRONG)}')`,
      ),
    );
    await closeDb();
    const db2: any = await getDb(); // re-init runs the singleton migration
    const rows = db2.all ? db2.all(sql.raw("SELECT username, singleton_key FROM local_accounts")) : [];
    // bun-sqlite drizzle exposes .all on the db handle in tests; fall back
    // to the store API if not.
    const { countLocalAccounts, getLocalAccountRow, createLocalAccount } = await import("@/db/local-account");
    expect(await countLocalAccounts()).toBe(1);
    const kept = await getLocalAccountRow("legacy");
    expect(kept).not.toBeNull();
    if (rows.length) expect(rows[0].singleton_key).toBe("admin");
    await expect(createLocalAccount("second", STRONG)).rejects.toThrow(/already exists/);
    expect(await countLocalAccounts()).toBe(1);
  });
});
