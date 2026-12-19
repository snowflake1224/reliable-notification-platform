import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

// One shared pool for the whole process.
const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL || "postgres://app:app@localhost:5432/notifications",
});

export async function migrate() {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = fs.readFileSync(path.join(dir, "..", "database", "schema.sql"), "utf8");
  await pool.query(sql);
}

export default pool;

/*
  Short description:
  Creates one shared PostgreSQL connection pool and a migrate() helper that runs
  database/schema.sql on startup. Every query in the app reuses this same pool.
*/
