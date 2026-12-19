import { readFile } from "node:fs/promises";
import pg from "pg";

const ADMIN_URL = "postgres://notify:notify@localhost:55433/notifications";
export const TEST_DATABASE = "notifications_test";

/** Integration tests get their own fresh database so a running stack is never touched. */
export default async function setup(): Promise<void> {
  if (process.argv.some((arg) => arg.includes("tests/unit"))) return;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  await admin.end();

  const db = new pg.Client({ connectionString: ADMIN_URL.replace(/\/notifications$/, `/${TEST_DATABASE}`) });
  await db.connect();
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
  await db.end();
}
