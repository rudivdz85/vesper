import { Database } from "bun:sqlite";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import * as schema from "./schema";

export type Db = BunSQLiteDatabase<typeof schema>;
export type { MailboxRow, ItemRow, MessageRow } from "./schema";

export function openDb(path: string, migrationsDir: string): Db {
  const db = drizzle({ client: new Database(path), schema });
  migrate(db, { migrationsFolder: migrationsDir });
  return db;
}
