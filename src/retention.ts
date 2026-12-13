import type pg from "pg";
import { z } from "zod";
export const retentionSchema = z
  .object({
    days: z.number().int().min(0).max(36500),
    preserveFavorites: z.boolean(),
  })
  .strict();
export type RetentionSettings = z.infer<typeof retentionSchema>;
export const defaultRetention: RetentionSettings = {
  days: 0,
  preserveFavorites: true,
};
const batchSize = 500;
const protectedSpot = `(EXISTS(SELECT 1 FROM spot_reports r WHERE r.message_id=s.message_id)
 OR EXISTS(SELECT 1 FROM moderated_spots m WHERE m.message_id=s.message_id)
 OR ($2 AND EXISTS(SELECT 1 FROM user_spot_state u WHERE u.message_id=s.message_id AND u.favorite)))`;
export interface RetentionPreview {
  cutoff: string | null;
  spots: number;
  comments: number;
  protectedSpots: number;
}
export interface RetentionStatus {
  settings: RetentionSettings;
  preview: RetentionPreview;
  lastRun: string | null;
  lastDeletedSpots: number;
  lastDeletedComments: number;
  databaseBytes: string;
}
export class RetentionStore {
  constructor(private pool: pg.Pool) {}
  async get(): Promise<RetentionSettings> {
    const result = await this.pool.query(
      "SELECT data FROM retention_settings WHERE id=1",
    );
    return retentionSchema.parse(result.rows[0]?.data ?? defaultRetention);
  }
  async save(input: RetentionSettings) {
    const value = retentionSchema.parse(input);
    await this.pool.query(
      `INSERT INTO retention_settings(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,last_run=NULL`,
      [value],
    );
    await this.pool.query("SELECT pg_notify('swebnext_retrieval_settings','')");
  }
  async preview(input: RetentionSettings): Promise<RetentionPreview> {
    const value = retentionSchema.parse(input);
    if (!value.days)
      return { cutoff: null, spots: 0, comments: 0, protectedSpots: 0 };
    const result = await this.pool.query(
      `WITH old AS (SELECT s.message_id,${protectedSpot} AS protected FROM spots s WHERE s.posted_at<now()-($1 * interval '24 hours'))
    SELECT now()-($1 * interval '24 hours') AS cutoff,
    (SELECT count(*)::int FROM old WHERE NOT protected) AS spots,
    (SELECT count(*)::int FROM old WHERE protected) AS "protectedSpots",
    (SELECT count(*)::int FROM comment_headers c WHERE c.spot_id IN (SELECT message_id FROM old WHERE NOT protected)
      OR (c.posted_at<now()-($1 * interval '24 hours') AND NOT EXISTS(SELECT 1 FROM spots s WHERE s.message_id=c.spot_id))) AS comments`,
      [value.days, value.preserveFavorites],
    );
    return result.rows[0];
  }
  async status(): Promise<RetentionStatus> {
    const settings = await this.get();
    const preview = await this.preview(settings);
    const r = await this.pool.query(
      `SELECT last_run AS "lastRun",coalesce(last_spots,0) AS "lastDeletedSpots",coalesce(last_comments,0) AS "lastDeletedComments",pg_database_size(current_database())::text AS "databaseBytes" FROM (SELECT 1) seed LEFT JOIN retention_settings ON id=1`,
    );
    return { ...r.rows[0], settings, preview };
  }
  async run(): Promise<{ spots: number; comments: number } | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query(
        "SELECT pg_try_advisory_xact_lock(734929) AS locked",
      );
      if (!lock.rows[0].locked) {
        await client.query("ROLLBACK");
        return null;
      }
      const row = (
        await client.query(
          "SELECT * FROM retention_settings WHERE id=1 FOR UPDATE",
        )
      ).rows[0];
      const settings = retentionSchema.parse(row?.data ?? defaultRetention);
      if (!settings.days) {
        await client.query("COMMIT");
        return null;
      }
      const due = await client.query(
        `SELECT $1::timestamptz IS NULL OR $1::timestamptz<now()-interval '1 hour' OR $2::int >= $4 OR $3::int >= $4 AS due`,
        [row.last_run, row.last_spots, row.last_comments, batchSize],
      );
      if (!due.rows[0].due) {
        await client.query("COMMIT");
        return null;
      }
      const ids = (
        await client.query<{ message_id: string }>(
          `SELECT s.message_id FROM spots s WHERE s.posted_at<now()-($1 * interval '24 hours') AND NOT ${protectedSpot} ORDER BY s.posted_at,s.message_id LIMIT $3 FOR UPDATE OF s`,
          [settings.days, settings.preserveFavorites, batchSize],
        )
      ).rows.map((r) => r.message_id);
      // Headers have no spot FK: they may arrive before the corresponding spot.
      // Delete their cached bodies through the header FK before removing the spots.
      const comments = await client.query(
        `DELETE FROM comment_headers WHERE message_id IN (
     SELECT c.message_id FROM comment_headers c WHERE c.spot_id=ANY($1::text[])
       OR (c.posted_at<now()-($2 * interval '24 hours') AND NOT EXISTS(SELECT 1 FROM spots s WHERE s.message_id=c.spot_id))
     ORDER BY c.posted_at,c.message_id LIMIT $3)`,
        [ids, settings.days, batchSize],
      );
      const spots = await client.query(
        "DELETE FROM spots s WHERE message_id=ANY($1::text[]) AND NOT EXISTS(SELECT 1 FROM comment_headers c WHERE c.spot_id=s.message_id)",
        [ids],
      );
      await client.query(
        "UPDATE retention_settings SET last_run=now(),last_spots=$1,last_comments=$2 WHERE id=1",
        [spots.rowCount, comments.rowCount],
      );
      await client.query("COMMIT");
      return { spots: spots.rowCount ?? 0, comments: comments.rowCount ?? 0 };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
