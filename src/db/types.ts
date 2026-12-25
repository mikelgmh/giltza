import type { sql } from "drizzle-orm";

export interface Entity {
  id: number;
  name: string;
  entity_id: string;
  domain: string;
  service: string;
  /** B10: optional service-call payload as JSON text; null = none. */
  payload: string | null;
  created_at: string;
}

export type Dialect = "sqlite" | "postgres";

export type NowSql = ReturnType<typeof sql>;
