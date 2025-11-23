import { Pool } from "pg";

const config = {
  host: process.env.PG_HOST || "localhost",
  port: Number(process.env.PG_PORT || 5432),
  database: process.env.PG_DATABASE || "temporal_social",
  user: process.env.PG_USER || "postgres",
  password: process.env.PG_PASSWORD || "4231",
  ssl: false,
  max: 10,
  idleTimeoutMillis: 30000,
};

const pool = new Pool(config);

export async function checkPostgres() {
  const client = await pool.connect();
  try {
    const res = await client.query("SELECT 1 as ok");
    return { ok: true, result: res.rows[0].ok === 1 };
  } finally {
    client.release();
  }
}

export { pool };
