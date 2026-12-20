import { fileURLToPath } from "node:url";
import { openDb, type Db } from "./open";

export function testDb(): Db {
  return openDb(":memory:", fileURLToPath(new URL("../../drizzle", import.meta.url)));
}
