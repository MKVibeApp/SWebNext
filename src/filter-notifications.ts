import type pg from "pg";
import { PostgresRepository } from "./database.js";
import { spotQuerySchema } from "./search-query.js";
import { ContentError } from "./content.js";
export class FilterNotifications {
  constructor(private pool: pg.Pool) {}
  async enable(userId: number, id: number, enabled: boolean) {
    const r = await this.pool.query(
      "UPDATE saved_filters SET notify=$3,checked_at=now() WHERE user_id=$1 AND id=$2",
      [userId, id, enabled],
    );
    if (!r.rowCount) throw new ContentError(404, "Filter not found");
  }
  async list(userId: number, offset = 0) {
    return {
      items: (
        await this.pool.query(
          'SELECT id,name,query,matches,read,mail_state AS "mailState",created_at AS "createdAt" FROM filter_notifications WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET $2',
          [userId, offset],
        )
      ).rows,
      unread: (
        await this.pool.query(
          "SELECT count(*)::int AS count FROM filter_notifications WHERE user_id=$1 AND NOT read",
          [userId],
        )
      ).rows[0].count,
    };
  }
  async read(userId: number, id?: number) {
    await this.pool.query(
      "UPDATE filter_notifications SET read=true WHERE user_id=$1 AND ($2::bigint IS NULL OR id=$2)",
      [userId, id ?? null],
    );
  }
  async run() {
    const c = await this.pool.connect();
    let locked = false;
    try {
      locked = (await c.query("SELECT pg_try_advisory_lock(734951) AS locked"))
        .rows[0].locked;
      if (!locked) return;
      const pending = (
        await c.query(
          "SELECT f.id FROM saved_filters f JOIN owner_account a ON a.id=f.user_id AND a.enabled LEFT JOIN security_groups sg ON sg.id=a.security_group WHERE (a.role='admin' OR a.security_group IS NULL OR (sg.permissions @> ARRAY['browse','filters']::text[])) AND f.notify AND f.checked_at<now()-interval '1 minute' ORDER BY f.checked_at,f.id LIMIT 100",
        )
      ).rows;
      for (const entry of pending) {
        await c.query("BEGIN");
        const f = (
          await c.query(
            "SELECT *,now() AS cutoff FROM saved_filters WHERE id=$1 AND notify FOR UPDATE",
            [entry.id],
          )
        ).rows[0];
        if (!f) {
          await c.query("ROLLBACK");
          continue;
        }
        const q = spotQuerySchema.parse(f.query);
        const result = await new PostgresRepository(this.pool).list({
          ...q,
          userId: f.user_id,
          indexedAfter: new Date(f.checked_at).toISOString(),
          indexedBefore: new Date(f.cutoff).toISOString(),
          limit: 1,
          offset: 0,
        });
        if (result.total)
          await c.query(
            "INSERT INTO filter_notifications(user_id,filter_id,name,query,matches,mail_state) VALUES($1,$2,$3,$4,$5,CASE WHEN EXISTS(SELECT 1 FROM notification_email WHERE user_id=$1 AND enabled) THEN 'pending' ELSE 'disabled' END)",
            [f.user_id, f.id, f.name, f.query, result.total],
          );
        await c.query("UPDATE saved_filters SET checked_at=$2 WHERE id=$1", [
          f.id,
          f.cutoff,
        ]);
        await c.query(
          "DELETE FROM filter_notifications WHERE user_id=$1 AND id IN (SELECT id FROM filter_notifications WHERE user_id=$1 ORDER BY created_at DESC,id DESC OFFSET 1000)",
          [f.user_id],
        );
        await c.query("COMMIT");
      }
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      try {
        if (locked) await c.query("SELECT pg_advisory_unlock(734951)");
      } finally {
        c.release();
      }
    }
  }
}
