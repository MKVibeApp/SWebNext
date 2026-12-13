import type pg from "pg";
import { z } from "zod";
import { hashPassword } from "./installation.js";

// Local administration only. Never expose this operation as an HTTP route.
export async function resetAdminPassword(
  pool: pg.Pool,
  password: string,
  userId?: number,
) {
  const validated = z.string().min(16).max(1024).parse(password);
  const hash = await hashPassword(validated);
  const result = await pool.query<{ username: string }>(
    "UPDATE owner_account SET password_hash=$1,version=version+1 WHERE id=COALESCE($2,(SELECT min(id) FROM owner_account WHERE role='admin' AND enabled)) AND role='admin' AND enabled RETURNING username",
    [hash, userId ?? null],
  );
  if (!result.rows[0])
    throw new Error(
      "No administrator exists. Complete first-run setup in the browser.",
    );
  return result.rows[0].username;
}
