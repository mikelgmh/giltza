import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as sqliteSchema from "@/db/schema-sqlite";
import * as pgSchema from "@/db/schema-pg";

// T20: schema <-> boot-DDL drift guard. Drizzle schemas
// (src/db/schema-sqlite.ts, src/db/schema-pg.ts) and the hand-written boot
// DDL in src/db/connection.ts must agree on every column DEFAULT, in both
// dialects, or installs diverge depending on which path created the column
// (CREATE TABLE vs boot ALTER vs a future Drizzle migration). This test
// parses the DDL out of connection.ts and compares normalized defaults
// against the Drizzle column defaults — no live database needed.
//
// Known catch on first run (fixed by aligning schemas to the DDL):
// guests.require_passkey_to_open was schema default 0 vs DDL DEFAULT 1.

const connectionSrc = readFileSync(join(import.meta.dir, "..", "..", "src", "db", "connection.ts"), "utf-8");

type Dialect = "sqlite" | "postgres";

// [tableName, schemaExportName]
const TABLES = [
  ["entities", "entities"],
  ["config", "config"],
  ["access_log", "accessLog"],
  ["guests", "guests"],
  ["guest_entities", "guestEntities"],
  ["guest_devices", "guestDevices"],
  ["guest_credentials", "guestCredentials"],
  ["local_accounts", "localAccounts"],
  ["admin_credentials", "adminCredentials"],
  ["api_tokens", "apiTokens"],
  ["open_requests", "openRequests"],
  ["open_request_approval_tokens", "openRequestApprovalTokens"],
  ["admin_audit_log", "adminAuditLog"],
] as const;

interface DdlColumn {
  /** Normalized default, "<autoincrement>" for SERIAL/AUTOINCREMENT, undefined for none. */
  def: string | undefined;
}

interface ParsedDdl {
  create: Map<string, Map<string, DdlColumn>>;
  alter: Map<string, string | undefined>;
}

/** Index just past the bracket/paren matching text[start] (a "("), quotes aware. */
function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inQuote = false;
  for (let i = start; i < text.length; i++) {
    const ch = text.charAt(i);
    if (inQuote) {
      if (ch === "'") {
        if (text.charAt(i + 1) === "'") i++;
        else inQuote = false;
      }
      continue;
    }
    if (ch === "'") inQuote = true;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

function wrapsWholeParens(s: string): boolean {
  return balancedEnd(s, 0) === s.length;
}

/**
 * Canonical form for default comparison: outer parens stripped, whitespace
 * removed and case folded outside string literals (quotes preserved).
 * undefined (no DEFAULT) stays undefined.
 */
function normalizeDefault(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let s = raw.trim();
  while (s.startsWith("(") && s.endsWith(")") && wrapsWholeParens(s)) {
    s = s.slice(1, -1).trim();
  }
  let out = "";
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (inQuote) {
      out += ch;
      if (ch === "'") {
        if (s.charAt(i + 1) === "'") out += s.charAt(++i);
        else inQuote = false;
      }
      continue;
    }
    if (ch === "'") {
      inQuote = true;
      out += ch;
      continue;
    }
    if (/\s/.test(ch)) continue;
    out += ch.toLowerCase();
  }
  return out;
}

/** Extract the DEFAULT expression from one column definition (or undefined). */
function extractDefault(definition: string): string | undefined {
  const m = /\bDEFAULT\b/i.exec(definition);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  while (i < definition.length && /\s/.test(definition.charAt(i))) i++;
  const rest = definition.slice(i);
  const ch = definition.charAt(i);
  if (ch === "(") return rest.slice(0, balancedEnd(rest, 0));
  if (ch === "'") {
    for (let j = 1; j < rest.length; j++) {
      if (rest.charAt(j) === "'") {
        if (rest.charAt(j + 1) === "'") {
          j++;
          continue;
        }
        return rest.slice(0, j + 1);
      }
    }
    return rest;
  }
  const ident = /^[A-Za-z_][\w.]*/.exec(rest);
  if (ident) {
    const after = rest.charAt(ident[0].length);
    if (after === "(") {
      return ident[0] + rest.slice(ident[0].length, ident[0].length + balancedEnd(rest, ident[0].length));
    }
    return ident[0];
  }
  const token = /^[^\s,]+/.exec(rest);
  return token?.[0];
}

/** Split a CREATE TABLE body on top-level commas. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body.charAt(i);
    if (inQuote) {
      if (ch === "'") {
        if (body.charAt(i + 1) === "'") i++;
        else inQuote = false;
      }
      continue;
    }
    if (ch === "'") inQuote = true;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

/**
 * Dialect of a DDL statement by the call wrapping it: sqlite boot code uses
 * `_db.run(sql\`…\`)`, postgres uses `_db.execute(sql\`…\`)`.
 */
function dialectBefore(index: number): Dialect {
  const before = connectionSrc.slice(Math.max(0, index - 200), index);
  return before.lastIndexOf("_db.execute") > before.lastIndexOf("_db.run") ? "postgres" : "sqlite";
}

function parseBootDdl(): Record<Dialect, ParsedDdl> {
  const out: Record<Dialect, ParsedDdl> = {
    sqlite: { create: new Map(), alter: new Map() },
    postgres: { create: new Map(), alter: new Map() },
  };

  const createRe = /CREATE TABLE IF NOT EXISTS (\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = createRe.exec(connectionSrc)) !== null) {
    const table = m[1]!;
    const openParen = m.index + m[0].length - 1;
    const end = balancedEnd(connectionSrc, openParen);
    const body = connectionSrc.slice(openParen + 1, end - 1);
    const dialect = dialectBefore(m.index);
    const cols = new Map<string, DdlColumn>();
    for (const entry of splitTopLevel(body)) {
      const trimmed = entry.trim();
      const first = /^(\w+)/.exec(trimmed)?.[1] ?? "";
      if (/^(PRIMARY|UNIQUE|CONSTRAINT|FOREIGN|CHECK)$/i.test(first)) continue;
      const isAuto = /\bAUTOINCREMENT\b/i.test(trimmed) || /\bSERIAL\b/i.test(trimmed);
      cols.set(first.toLowerCase(), {
        def: isAuto && extractDefault(trimmed) === undefined ? "<autoincrement>" : normalizeDefault(extractDefault(trimmed)),
      });
    }
    out[dialect].create.set(table, cols);
  }

  const alterRe = /ALTER TABLE (\w+) ADD COLUMN (?:IF NOT EXISTS )?(\w+)\s+([^`]*)/g;
  while ((m = alterRe.exec(connectionSrc)) !== null) {
    const [, table, column, rest] = m;
    const dialect = dialectBefore(m.index);
    out[dialect].alter.set(`${table}.${column}`, normalizeDefault(extractDefault(rest!.trim())));
  }

  return out;
}

/** Normalized default of a Drizzle column (mirror of normalizeDefault). */
function schemaDefault(col: any): string | undefined {
  if (!col.hasDefault) return undefined;
  const d = col.default;
  if (d === undefined) return "<autoincrement>";
  if (typeof d === "string") return normalizeDefault(`'${d.replace(/'/g, "''")}'`);
  if (typeof d === "number" || typeof d === "boolean" || typeof d === "bigint") return normalizeDefault(String(d));
  const chunks = (d as any)?.queryChunks;
  if (Array.isArray(chunks)) {
    const text = chunks
      .map((c: any) => {
        const v = c?.value;
        if (Array.isArray(v)) return v.join("");
        return typeof v === "string" ? v : "";
      })
      .join("");
    return normalizeDefault(text);
  }
  return normalizeDefault(String(d));
}

function schemaColumns(table: any): any[] {
  return Object.values(table).filter(
    (c: any) => c !== null && typeof c === "object" && typeof c.name === "string" && "columnType" in c,
  );
}

const ddl = parseBootDdl();

describe("schema <-> boot DDL default drift (T20)", () => {
  for (const dialect of ["sqlite", "postgres"] as Dialect[]) {
    test(`${dialect}: every column default in both Drizzle schema and boot DDL agrees`, () => {
      const schemaMod: any = dialect === "sqlite" ? sqliteSchema : pgSchema;
      const mismatches: string[] = [];

      for (const [tableName, exportName] of TABLES) {
        const schemaTable = schemaMod[exportName];
        const createCols = ddl[dialect].create.get(tableName);
        if (!createCols) {
          mismatches.push(`${tableName}: no ${dialect} CREATE TABLE in connection.ts`);
          continue;
        }
        const cols = schemaColumns(schemaTable);
        const schemaColNames = new Set<string>();

        for (const col of cols) {
          schemaColNames.add(col.name);
          const ddlCol = createCols.get(col.name);
          if (!ddlCol) {
            mismatches.push(`${tableName}.${col.name}: in Drizzle schema but missing from ${dialect} CREATE TABLE`);
            continue;
          }
          const sDef = schemaDefault(col);
          if (sDef !== ddlCol.def) {
            mismatches.push(
              `${tableName}.${col.name}: schema default ${sDef ?? "(none)"} != ${dialect} DDL default ${ddlCol.def ?? "(none)"}`,
            );
          }
          const alterKey = `${tableName}.${col.name}`;
          if (ddl[dialect].alter.has(alterKey)) {
            const aDef = ddl[dialect].alter.get(alterKey);
            if (aDef !== ddlCol.def) {
              mismatches.push(
                `${alterKey}: boot ALTER default ${aDef ?? "(none)"} != ${dialect} CREATE default ${ddlCol.def ?? "(none)"}`,
              );
            }
          }
        }

        for (const ddlColName of createCols.keys()) {
          if (!schemaColNames.has(ddlColName)) {
            mismatches.push(`${tableName}.${ddlColName}: in ${dialect} CREATE TABLE but missing from Drizzle schema`);
          }
        }
      }

      expect(mismatches).toEqual([]);
    });
  }

  // Regression pin for the drift that motivated T20: the DDL has always
  // defaulted require_passkey_to_open to 1 (per-open verification for
  // pre-existing passkey guests; app-level createGuest defaults the same
  // way and row mapping ANDs it with require_passkey). The schemas said 0.
  test("guests.require_passkey_to_open defaults to 1 in both schemas", () => {
    expect((sqliteSchema.guests.requirePasskeyToOpen as any).default).toBe(1);
    expect((pgSchema.guests.requirePasskeyToOpen as any).default).toBe(1);
    expect(ddl.sqlite.create.get("guests")?.get("require_passkey_to_open")?.def).toBe("1");
    expect(ddl.postgres.create.get("guests")?.get("require_passkey_to_open")?.def).toBe("1");
    expect(ddl.sqlite.alter.get("guests.require_passkey_to_open")).toBe("1");
    expect(ddl.postgres.alter.get("guests.require_passkey_to_open")).toBe("1");
  });
});
