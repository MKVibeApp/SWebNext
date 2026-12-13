import { databaseUrl } from "./installation.js";
import { createPool, migrate } from "./database.js";
const pool = createPool(databaseUrl());
try {
  await migrate(pool);
} finally {
  await pool.end();
}
