import { libraryStatistics } from "./statistics.js";
import {
  readExpression,
  adultExpression,
  visibleConditions,
} from "./library-sql.js";
import type { UnreadCounts } from "./types.js";
import type pg from "pg";
import { ContentError } from "./content.js";

export class LibraryStore {
  constructor(private pool: pg.Pool) {}
  async statistics(userId: number, days: number) {
    return libraryStatistics(this.pool, userId, days);
  }
  async unreadCounts(userId: number): Promise<UnreadCounts> {
    const result = await this.pool.query<{
      category: number | null;
      type: string | null;
      count: number;
    }>(
      `
      WITH unread AS MATERIALIZED (
        SELECT s.category,s.subcategories,${adultExpression} AS adult FROM spots s
        LEFT JOIN user_spot_state u ON u.message_id=s.message_id AND u.user_id=$1
        LEFT JOIN library_visits v ON v.user_id=$1
        WHERE ${visibleConditions.join(" AND ")} AND NOT ${readExpression}
      )
      SELECT NULL::int AS category,NULL::text AS type,count(*)::int AS count FROM unread WHERE NOT adult
      UNION ALL
      SELECT category,NULL::text,count(*)::int FROM unread WHERE NOT adult GROUP BY category
      UNION ALL
      SELECT category,code,count(*)::int FROM unread
      CROSS JOIN LATERAL (SELECT DISTINCT code FROM unnest(CASE WHEN adult THEN ARRAY['z3']::text[] ELSE subcategories END) AS codes(code) WHERE code ~ '^z[0-9]+$') types
      GROUP BY category,code`,
      [userId],
    );
    const counts: UnreadCounts = { total: 0, categories: {}, types: {} };
    for (const row of result.rows) {
      if (row.category === null) counts.total = row.count;
      else if (row.type === null) counts.categories[row.category] = row.count;
      else counts.types[`${row.category}:${row.type}`] = row.count;
    }
    return counts;
  }
  async filters(userId: number) {
    return (
      await this.pool.query(
        "SELECT id,name,query,notify FROM saved_filters WHERE user_id=$1 ORDER BY lower(name),id",
        [userId],
      )
    ).rows;
  }
  async saveFilter(userId: number, name: string, query: unknown, id?: number) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM owner_account WHERE id=$1 FOR UPDATE",
        [userId],
      );
      if (id !== undefined) {
        const result = await client.query(
          "UPDATE saved_filters SET name=$3,query=$4,checked_at=now() WHERE user_id=$1 AND id=$2 RETURNING id,name,query",
          [userId, id, name, JSON.stringify(query)],
        );
        if (!result.rowCount) throw new ContentError(404, "Filter not found");
        await client.query("COMMIT");
        return result.rows[0];
      }
      const count = await client.query(
        "SELECT count(*)::int AS n FROM saved_filters WHERE user_id=$1",
        [userId],
      );
      if (count.rows[0].n >= 100)
        throw new ContentError(409, "Maximum 100 saved filters");
      const result = await client.query(
        "INSERT INTO saved_filters(user_id,name,query) VALUES($1,$2,$3) RETURNING id,name,query",
        [userId, name, JSON.stringify(query)],
      );
      await client.query("COMMIT");
      return result.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async importFilters(
    userId: number,
    items: { name: string; query: unknown }[],
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM owner_account WHERE id=$1 FOR UPDATE",
        [userId],
      );
      let added = 0;
      for (const item of items) {
        const result = await client.query(
          `INSERT INTO saved_filters(user_id,name,query) SELECT $1,$2,$3
          WHERE NOT EXISTS(SELECT 1 FROM saved_filters WHERE user_id=$1 AND name=$2 AND query=$3::jsonb)`,
          [userId, item.name, JSON.stringify(item.query)],
        );
        added += result.rowCount ?? 0;
      }
      const count = await client.query(
        "SELECT count(*)::int AS n FROM saved_filters WHERE user_id=$1",
        [userId],
      );
      if (count.rows[0].n > 100)
        throw new ContentError(409, "Maximum 100 saved filters");
      await client.query("COMMIT");
      return { added, skipped: items.length - added };
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async deleteFilter(userId: number, id: number) {
    const result = await this.pool.query(
      "DELETE FROM saved_filters WHERE user_id=$1 AND id=$2",
      [userId, id],
    );
    if (!result.rowCount) throw new ContentError(404, "Filter not found");
  }
  // A visit lasts until 30 minutes of inactivity. Returning from a post never
  // advances the boundary. Row locking makes multiple tabs share one boundary.
  async visit(userId: number) {
    return (
      await this.pool.query(
        `INSERT INTO library_visits(user_id) VALUES($1)
      ON CONFLICT(user_id) DO UPDATE SET
      new_since=CASE WHEN library_visits.last_active<now()-interval '30 minutes' THEN library_visits.last_active ELSE library_visits.new_since END,
      last_active=now() RETURNING new_since AS "newSince"`,
        [userId],
      )
    ).rows[0];
  }
  async action(userId: number, action: "read-all" | "clear-downloads") {
    if (action === "clear-downloads") {
      await this.pool.query(
        "UPDATE user_spot_state SET downloaded=false,downloaded_at=NULL WHERE user_id=$1 AND downloaded",
        [userId],
      );
    } else {
      await this.pool.query(
        `INSERT INTO library_visits(user_id,read_before) VALUES($1,now())
        ON CONFLICT(user_id) DO UPDATE SET read_before=now()`,
        [userId],
      );
    }
  }
  async identityBlocks(userId: number) {
    return (
      await this.pool.query(
        'SELECT poster_key AS "posterKey",spotter_id AS "spotterId",poster FROM blocked_identities WHERE user_id=$1 ORDER BY lower(poster),poster_key',
        [userId],
      )
    ).rows;
  }
  async blockIdentity(userId: number, messageId: string) {
    const result = await this.pool.query(
      `INSERT INTO blocked_identities(user_id,poster_key,spotter_id,poster)
      SELECT $1,poster_key,spotter_id,poster FROM spots WHERE message_id=$2 AND verification='signature' AND poster_key IS NOT NULL AND spotter_id IS NOT NULL
      ON CONFLICT(user_id,poster_key) DO UPDATE SET poster=EXCLUDED.poster RETURNING poster_key`,
      [userId, messageId],
    );
    if (!result.rowCount)
      throw new ContentError(
        409,
        "This spot has no verified sender identity. Retrieve its header again to check for one.",
      );
  }
  async unblockIdentity(userId: number, key: string) {
    await this.pool.query(
      "DELETE FROM blocked_identities WHERE user_id=$1 AND poster_key=$2",
      [userId, key],
    );
  }
  async blocks(userId: number) {
    return (
      await this.pool.query(
        "SELECT poster FROM blocked_posters WHERE user_id=$1 ORDER BY poster",
        [userId],
      )
    ).rows;
  }
  async block(userId: number, poster: string, blocked: boolean) {
    if (blocked)
      await this.pool.query(
        "INSERT INTO blocked_posters(user_id,poster) VALUES($1,lower($2)) ON CONFLICT DO NOTHING",
        [userId, poster],
      );
    else
      await this.pool.query(
        "DELETE FROM blocked_posters WHERE user_id=$1 AND poster=lower($2)",
        [userId, poster],
      );
  }
  async report(userId: number, id: string, reason: string) {
    const result = await this.pool.query(
      `WITH retention_guard AS MATERIALIZED (SELECT pg_advisory_xact_lock_shared(734929))
      INSERT INTO spot_reports(user_id,message_id,reason) SELECT $1,$2,$3 FROM retention_guard
      ON CONFLICT(user_id,message_id) DO UPDATE SET reason=EXCLUDED.reason WHERE spot_reports.status='open'`,
      [userId, id, reason],
    );
    if (!result.rowCount)
      throw new ContentError(
        409,
        "Je melding is al afgehandeld door de beheerder.",
      );
  }
  async reports(status: string, offset: number) {
    return (
      await this.pool.query(
        `SELECT r.id,r.message_id AS "messageId",r.reason,r.status,r.created_at AS "createdAt",s.title,s.poster,a.username AS reporter,
      EXISTS(SELECT 1 FROM moderated_spots m WHERE m.message_id=r.message_id) AS hidden
      FROM spot_reports r JOIN spots s ON s.message_id=r.message_id JOIN owner_account a ON a.id=r.user_id
      WHERE r.status=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 50 OFFSET $2`,
        [status, offset],
      )
    ).rows;
  }
  async moderationLog(offset: number, action?: string) {
    const result = await this.pool.query(
      `SELECT l.id::text,l.action,l.created_at AS "createdAt",a.username AS administrator,r.message_id AS "messageId",s.title,r.reason
      FROM moderation_log l JOIN owner_account a ON a.id=l.admin_id JOIN spot_reports r ON r.id=l.report_id JOIN spots s ON s.message_id=r.message_id
      WHERE ($1::text IS NULL OR l.action=$1) ORDER BY l.created_at DESC,l.id DESC LIMIT 51 OFFSET $2`,
      [action ?? null, offset],
    );
    return {
      items: result.rows.slice(0, 50),
      hasMore: result.rows.length > 50,
    };
  }
  async resolve(
    adminId: number,
    id: number,
    action: "hide" | "dismiss" | "restore",
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const row = (
        await client.query(
          "SELECT message_id FROM spot_reports WHERE id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (!row) throw new ContentError(404, "Report not found");
      // Serialize decisions for the same spot, including reports from other users.
      await client.query(
        "SELECT message_id FROM spots WHERE message_id=$1 FOR UPDATE",
        [row.message_id],
      );
      if (action === "hide")
        await client.query(
          `INSERT INTO moderated_spots(message_id,admin_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
          [row.message_id, adminId],
        );
      if (action === "restore")
        await client.query("DELETE FROM moderated_spots WHERE message_id=$1", [
          row.message_id,
        ]);
      await client.query(
        "UPDATE spot_reports SET status='resolved',resolved_by=$2,resolution=$3 WHERE id=$1",
        [id, adminId, action],
      );
      await client.query(
        "INSERT INTO moderation_log(report_id,admin_id,action) VALUES($1,$2,$3)",
        [id, adminId, action],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
