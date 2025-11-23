import { pool } from "./postgres.js";
import fs from "fs";
import path from "path";

export async function runMigrations() {
  const dir = path.resolve(process.cwd(), "migrations");
  if (!fs.existsSync(dir)) {
    console.log("[migrations] directory not found, skipping");
    return;
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const full = path.join(dir, file);
    const sql = fs.readFileSync(full, "utf-8");
    console.log(`[migrations] applying ${file}`);
    await pool.query(sql);
  }
  console.log("[migrations] done");
}
