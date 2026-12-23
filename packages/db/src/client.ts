import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;

export const DEFAULT_DATABASE_URL = "postgres://twiggy:twiggy@localhost:5433/twiggy";

export function createDb(url = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, opts: { max?: number } = {}) {
  const sql = postgres(url, { max: opts.max ?? 10, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  return { db, sql, close: () => sql.end({ timeout: 5 }) };
}
