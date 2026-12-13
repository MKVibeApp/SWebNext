import type pg from "pg";

const tables = [
  "spot_details",
  "spot_images",
  "spot_nzbs",
  "comment_bodies",
] as const;
type CacheTable = (typeof tables)[number];
const entries = tables
  .map(
    (table) =>
      `SELECT '${table}' AS kind,message_id,fetched_at,cache_bytes AS bytes FROM ${table}`,
  )
  .join(" UNION ALL ");

/** Serialize cache writes and pruning across web and worker processes. */
export async function cacheTransaction<T>(
  pool: pg.Pool,
  operation: (client: pg.PoolClient) => Promise<T>,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(734925)");
    const result = await operation(client);
    await trimCache(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function cacheBudget(client: pg.Pool | pg.PoolClient) {
  const result = await client.query<{ bytes: string }>(
    `SELECT (coalesce((SELECT (data->>'maxSizeMiB')::bigint FROM cache_settings WHERE id=1),1024)*1048576)::text AS bytes`,
  );
  return Number(result.rows[0]!.bytes);
}

export async function cacheUsage(pool: pg.Pool | pg.PoolClient) {
  const result = await pool.query<{ bytes: string }>(
    `SELECT coalesce(sum(bytes),0)::text AS bytes FROM (${entries}) c`,
  );
  return Number(result.rows[0]!.bytes);
}

export async function trimCache(client: pg.PoolClient) {
  const budget = await cacheBudget(client);
  if ((await cacheUsage(client)) <= budget) return;
  // Delete the oldest prefix sufficient to fit, including the boundary entry.
  const victims = await client.query<{ kind: CacheTable; message_id: string }>(
    `
    WITH ordered AS (SELECT *,sum(bytes) OVER () AS total,
      sum(bytes) OVER (ORDER BY fetched_at,kind,message_id ROWS UNBOUNDED PRECEDING) AS removed
      FROM (${entries}) c)
    SELECT kind,message_id FROM ordered WHERE total>$1 AND removed-bytes<total-$1`,
    [budget],
  );
  for (const table of tables) {
    const ids = victims.rows
      .filter((row) => row.kind === table)
      .map((row) => row.message_id);
    if (ids.length)
      await client.query(
        `DELETE FROM ${table} WHERE message_id=ANY($1::text[])`,
        [ids],
      );
  }
}

export async function writeCache(
  pool: pg.Pool,
  sql: string,
  parameters: unknown[],
) {
  await cacheTransaction(pool, async (client) => {
    const payload = parameters.at(-1);
    const size = Buffer.isBuffer(payload)
      ? payload.length
      : Number(
          (
            await client.query<{ bytes: number }>(
              "SELECT coalesce(octet_length($1::jsonb::text),0) AS bytes",
              [JSON.stringify(payload) ?? null],
            )
          ).rows[0]!.bytes,
        );
    if (size <= (await cacheBudget(client)))
      await client.query(sql, parameters);
  });
}
