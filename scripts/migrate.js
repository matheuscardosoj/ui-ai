import dotenv from "dotenv";
dotenv.config();
import { runMigrations } from "../src/db/migrate.js";

runMigrations()
  .then(() => {
    console.log("Migrations finished");
    process.exit(0);
  })
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
