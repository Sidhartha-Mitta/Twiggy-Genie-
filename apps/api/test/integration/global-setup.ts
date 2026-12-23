/**
 * Creates a dedicated `twiggy_test` database next to the dev one, migrates and seeds it.
 * Requires the docker Postgres (`npm run db:up`) or TEST_DATABASE_URL.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { loadDataset, schema } from "@twiggy/db";

const ADMIN_URL = process.env.DATABASE_URL ?? "postgres://twiggy:twiggy@localhost:5433/twiggy";
export const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? ADMIN_URL.replace(/\/[^/?]+(\?|$)/, "/twiggy_test$1");

export default async function setup({ provide }: { provide: (k: string, v: unknown) => void }) {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  const dbName = new URL(TEST_DB_URL).pathname.slice(1);
  await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  const sql = postgres(TEST_DB_URL, { max: 1, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../../../packages/db/drizzle", import.meta.url)) });
  const { restaurants, dishes } = loadDataset();
  await db.insert(schema.restaurants).values(restaurants);
  for (let i = 0; i < dishes.length; i += 500) await db.insert(schema.dishes).values(dishes.slice(i, i + 500));
  await sql.end();

  provide("testDbUrl", TEST_DB_URL);
}

declare module "vitest" {
  export interface ProvidedContext {
    testDbUrl: string;
  }
}
