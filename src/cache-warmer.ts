import { cacheBudget, cacheUsage } from "./cache-storage.js";
import type pg from "pg";
import type { SpotContentProvider } from "./types.js";

/** One bounded pass, shared by the Docker scheduler and external cron. */
export async function warmCache(
  pool: pg.Pool,
  content: SpotContentProvider | SpotContentProvider[],
  signal: AbortSignal,
  limit = 25,
  report: (message: string) => void = console.log,
) {
  const client = await pool.connect();
  let locked = false;
  let completed = 0,
    failed = 0;
  try {
    locked = (
      await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(734923) AS locked",
      )
    ).rows[0]!.locked;
    if (!locked) return { completed, failed };
    if ((await cacheUsage(client)) >= (await cacheBudget(client)) * 0.9)
      return { completed, failed };
    const jobs = await client.query<{
      message_id: string;
      comment_offset: number;
    }>(
      `
      SELECT s.message_id,coalesce(w.comment_offset,0) AS comment_offset
      FROM spots s LEFT JOIN content_warming w ON w.message_id=s.message_id
      WHERE s.title !~* '^(dispose|delete|remove)[[:space:]]+[^[:space:]<>]+@[^[:space:]<>]+'
        AND (w.next_attempt IS NULL OR w.next_attempt <= now())
        AND (w.completed IS DISTINCT FROM true OR EXISTS (
          SELECT 1 FROM comment_headers h LEFT JOIN comment_bodies b ON b.message_id=h.message_id
          WHERE (h.spot_id=s.message_id OR h.spot_id IN (
            SELECT jsonb_array_elements_text(d.data->'previousMessageIds') FROM spot_details d WHERE d.message_id=s.message_id
          )) AND (b.message_id IS NULL OR (b.data IS NULL AND b.fetched_at < now()-interval '1 hour'))
        ))
      ORDER BY (w.message_id IS NULL) DESC, s.posted_at DESC,s.message_id DESC LIMIT $1`,
      [limit],
    );
    const providers = Array.isArray(content) ? content : [content];
    if (!providers.length || providers.length > 500)
      throw new Error("Invalid cache connection count");
    let next = 0;
    const outcomes = await Promise.allSettled(
      providers.map(async (content) => {
        for (;;) {
          const job = jobs.rows[next++];
          if (!job || signal.aborted) break;
          let error = false;
          let offset: number | null = job.comment_offset;
          // A missing image must not prevent comments from being cached.
          for (const operation of [
            () => content.details(job.message_id),
            () => content.image(job.message_id),
          ]) {
            if (signal.aborted) break;
            try {
              await operation();
            } catch {
              error = true;
            }
          }
          for (
            let page = 0;
            page < 5 && offset !== null && !signal.aborted;
            page++
          ) {
            try {
              offset = (await content.comments(job.message_id, offset))
                .nextOffset;
            } catch {
              error = true;
              break;
            }
          }
          if (signal.aborted) break;
          const done = !error && offset === null;
          await pool.query(
            `INSERT INTO content_warming(message_id,completed,comment_offset,next_attempt)
        VALUES($1,$2,$3,now()+$4::interval)
        ON CONFLICT(message_id) DO UPDATE SET completed=EXCLUDED.completed,
          comment_offset=EXCLUDED.comment_offset,next_attempt=EXCLUDED.next_attempt`,
            [
              job.message_id,
              done,
              offset ?? 0,
              error ? "1 hour" : done ? "1 minute" : "0 seconds",
            ],
          );
          if (error) failed++;
          else completed++;
        }
      }),
    );
    const rejected = outcomes.find((result) => result.status === "rejected");
    if (rejected?.status === "rejected") throw rejected.reason;
    report(
      `Content cache: ${completed} posts processed, ${failed} deferred for retry`,
    );
    return { completed, failed };
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(734923)");
    client.release();
  }
}
