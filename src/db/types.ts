import type { sql } from "drizzle-orm";

export interface Entity {
  id: number;
  name: string;
  entity_id: string;
  domain: string;
  service: string;
  created_at: string;
}

export type Dialect = "sqlite" | "postgres";

export type NowSql = ReturnType<typeof sql>;
