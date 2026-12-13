import { classicSql } from "./classic-filters.js";
import { noticeVisible } from "./incoming-moderation.js";
import {
  saveIncoming,
  type IncomingReport,
  type IncomingNotice,
} from "./incoming-moderation.js";
import { centralVisible } from "./central-blocklist.js";
import {
  readExpression,
  adultExpression,
  visibleConditions,
} from "./library-sql.js";
import pg from "pg";
import type {
  Spot,
  SpotPage,
  SpotQuery,
  SpotRepository,
  RetrievalState,
  CommentHeader,
} from "./types.js";
import { schema } from "./schema.js";
import { categoryTree, normalizeSubcategories } from "./categories.js";

export function createPool(url: string) {
  return new pg.Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  });
}
export async function migrate(pool: pg.Pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Schema changes can rewrite large existing cache tables. Request queries retain their normal timeout.
    await client.query("SET LOCAL statement_timeout = '10min'");
    await client.query("SELECT pg_advisory_xact_lock(734921)");
    await client.query(schema);
    const genres = categoryTree.flatMap((category) =>
      category.facets
        .filter((facet) => facet.name === "Genre")
        .flatMap((facet) =>
          facet.options.map((option) => ({
            category: category.id,
            code: option.code,
            label: option.name,
          })),
        ),
    );
    await client.query(
      `INSERT INTO genre_labels(category,code,label) SELECT category,code,label FROM jsonb_to_recordset($1::jsonb) AS t(category smallint,code text,label text) ON CONFLICT(category,code) DO UPDATE SET label=EXCLUDED.label WHERE genre_labels.label<>EXCLUDED.label`,
      [JSON.stringify(genres)],
    );
    const normalized = await client.query(
      "SELECT 1 FROM schema_migrations WHERE name='categories-v1' OR name LIKE '%-categories-v1'",
    );
    if (!normalized.rowCount) {
      let after = "";
      for (;;) {
        const rows = await client.query<{
          message_id: string;
          category: number;
          subcategories: string[];
        }>(
          "SELECT message_id,category,subcategories FROM spots WHERE message_id>$1 ORDER BY message_id LIMIT 1000",
          [after],
        );
        if (!rows.rows.length) break;
        const data = rows.rows.map((row) => ({
          id: row.message_id,
          subcategories: normalizeSubcategories(
            row.category,
            row.subcategories,
          ),
        }));
        await client.query(
          `UPDATE spots s SET subcategories=b.subcategories FROM jsonb_to_recordset($1::jsonb) AS b(id text,subcategories text[]) WHERE s.message_id=b.id AND s.subcategories IS DISTINCT FROM b.subcategories`,
          [JSON.stringify(data)],
        );
        after = rows.rows.at(-1)!.message_id;
      }
      await client.query(
        "INSERT INTO schema_migrations(name) VALUES('categories-v1')",
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const columns = `message_id AS "messageId", title, poster, poster_key AS "posterKey",spotter_id AS "spotterId",category, subcategories, tag,
  size::text AS size, posted_at AS "postedAt", verification`;
function spot(row: Spot & { postedAt: string | Date }): Spot {
  return {
    ...row,
    postedAt: new Date(row.postedAt).toISOString(),
    ...(row.downloadedAt !== undefined
      ? {
          downloadedAt: row.downloadedAt
            ? new Date(row.downloadedAt).toISOString()
            : null,
        }
      : {}),
  };
}
export class PostgresRepository implements SpotRepository {
  constructor(readonly pool: pg.Pool) {}
  async health() {
    await this.pool.query("SELECT 1");
  }
  async retrievalSince(fallback: string) {
    return readRetrievalSince(this.pool, fallback);
  }
  async setRetrievalSince(since: string) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO retrieval_settings(id,since) VALUES(1,$1)
        ON CONFLICT(id) DO UPDATE SET since=EXCLUDED.since, updated_at=now()`,
        [since],
      );
      await client.query(
        "SELECT pg_notify('swebnext_retrieval_settings', 'changed')",
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async list(query: SpotQuery): Promise<SpotPage> {
    const parameters: unknown[] = [query.userId ?? 0];
    const source = `spots s
      LEFT JOIN LATERAL (SELECT string_agg(label, ', ' ORDER BY label) AS genre FROM genre_labels WHERE category=s.category AND code=ANY(s.subcategories)) g ON true
      LEFT JOIN LATERAL (SELECT count(*)::int AS comment_count FROM comment_headers WHERE spot_id=s.message_id) c ON true
      LEFT JOIN user_spot_state u ON u.message_id=s.message_id AND u.user_id=$1
      LEFT JOIN library_visits v ON v.user_id=$1`;
    const listColumns = `s.message_id AS "messageId",s.title,s.poster,s.category,s.subcategories,s.tag,s.size::text AS size,s.posted_at AS "postedAt",s.verification,s.poster_key AS "posterKey",s.spotter_id AS "spotterId",
      coalesce(g.genre,'') AS genre,c.comment_count AS "commentCount",coalesce(u.favorite,false) AS favorite,${readExpression} AS read,(s.indexed_at>coalesce(v.new_since,now())) AS "isNew",coalesce(u.downloaded,false) AS downloaded,u.downloaded_at AS "downloadedAt"`;
    // Notices are control messages, never ordinary discoveries. Keep existing
    // rows intact; processing authenticated removal commands is a separate task.
    const conditions = [...visibleConditions];
    if (query.classic)
      conditions.push(
        classicSql(query.classic, (v) => {
          parameters.push(v);
          return `$${parameters.length}`;
        }),
      );
    const adult = adultExpression;
    const eroticaSection =
      query.category === 0 && query.subcategories?.includes("z3");
    conditions.push(eroticaSection ? adult : `NOT ${adult}`);
    if (query.q) {
      parameters.push(query.q);
      conditions.push(
        `search_document @@ websearch_to_tsquery('simple', $${parameters.length})`,
      );
    }
    if (query.category !== undefined) {
      parameters.push(query.category);
      conditions.push(`category = $${parameters.length}`);
    }
    const subcategories = query.subcategories?.filter(
      (code) => !(eroticaSection && code === "z3"),
    );
    if (subcategories?.length) {
      parameters.push(subcategories);
      conditions.push(`subcategories @> $${parameters.length}::text[]`);
    }
    const add = (sql: string, value: unknown) => {
      parameters.push(value);
      conditions.push(sql.replace("?", `$${parameters.length}`));
    };
    if (query.indexedAfter)
      add("s.indexed_at > ?::timestamptz", query.indexedAfter);
    if (query.indexedBefore)
      add("s.indexed_at <= ?::timestamptz", query.indexedBefore);
    if (query.poster) add("strpos(lower(s.poster),lower(?))>0", query.poster);
    if (query.genre)
      add("strpos(lower(coalesce(g.genre,'')),lower(?))>0", query.genre);
    if (query.from)
      add("s.posted_at >= ?::date::timestamp AT TIME ZONE 'UTC'", query.from);
    if (query.until)
      add(
        "s.posted_at < (?::date + interval '1 day') AT TIME ZONE 'UTC'",
        query.until,
      );
    if (query.minSize !== undefined) add("s.size >= ?::bigint", query.minSize);
    if (query.maxSize !== undefined) add("s.size <= ?::bigint", query.maxSize);
    if (query.minComments !== undefined)
      add("c.comment_count >= ?", query.minComments);
    if (query.state === "favorites") conditions.push("u.favorite=true");
    if (query.state === "read") conditions.push(readExpression);
    if (query.state === "unread") conditions.push(`NOT ${readExpression}`);
    if (query.state === "new")
      conditions.push("s.indexed_at>coalesce(v.new_since,now())");
    if (query.state === "downloaded") conditions.push("u.downloaded=true");
    const orders = {
      title: "lower(s.title)",
      comments: "c.comment_count",
      genre: "lower(coalesce(g.genre,''))",
      poster: "lower(s.poster)",
      date: "s.posted_at",
      size: "s.size",
      downloaded: "u.downloaded_at",
    };
    const order = orders[query.sort ?? "date"] ?? orders.date;
    const direction = query.direction === "asc" ? "ASC" : "DESC";
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    // One snapshot keeps the count and page consistent while the worker imports.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const count = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM ${source} ${where}`,
        parameters,
      );
      const rows = await client.query(
        `SELECT ${listColumns} FROM ${source} ${where} ORDER BY ${order} ${direction} NULLS LAST, s.message_id DESC LIMIT $${parameters.length + 1} OFFSET $${parameters.length + 2}`,
        [...parameters, query.limit, query.offset],
      );
      await client.query("COMMIT");
      return {
        items: rows.rows.map(spot),
        total: Number(count.rows[0]!.total),
        limit: query.limit,
        offset: query.offset,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async get(messageId: string) {
    const result = await this.pool.query(
      `SELECT ${columns} FROM spots WHERE message_id = $1 AND ${centralVisible("spots")} AND ${noticeVisible("spots")} AND NOT EXISTS(SELECT 1 FROM moderated_spots WHERE moderated_spots.message_id=spots.message_id)`,
      [messageId],
    );
    return result.rows[0] ? spot(result.rows[0]) : null;
  }
  async setSpotsDownloaded(userId: number, ids: string[]) {
    await this.pool.query(
      `WITH retention_guard AS MATERIALIZED (SELECT pg_advisory_xact_lock_shared(734929)) INSERT INTO user_spot_state(user_id,message_id,downloaded,downloaded_at) SELECT $1,unnest($2::text[]),true,now() FROM retention_guard ON CONFLICT(user_id,message_id) DO UPDATE SET downloaded=true,downloaded_at=now()`,
      [userId, ids],
    );
  }
  async setSpotState(
    userId: number,
    messageId: string,
    state: { favorite?: boolean; read?: boolean; downloaded?: boolean },
  ) {
    await this.pool.query(
      `WITH retention_guard AS MATERIALIZED (SELECT pg_advisory_xact_lock_shared(734929))
      INSERT INTO user_spot_state(user_id,message_id,favorite,read,downloaded,read_set_at,downloaded_at)
      SELECT $1,$2,coalesce($3,false),coalesce($4,false),coalesce($5,false),CASE WHEN $4::boolean IS NOT NULL THEN now() END,CASE WHEN $5::boolean THEN now() END FROM retention_guard ON CONFLICT(user_id,message_id) DO UPDATE
      SET favorite=coalesce($3,user_spot_state.favorite),read=coalesce($4,user_spot_state.read),downloaded=coalesce($5,user_spot_state.downloaded),downloaded_at=CASE WHEN $5::boolean THEN now() WHEN $5::boolean=false THEN NULL ELSE user_spot_state.downloaded_at END,read_set_at=CASE WHEN $4::boolean IS NOT NULL THEN now() ELSE user_spot_state.read_set_at END`,
      [
        userId,
        messageId,
        state.favorite ?? null,
        state.read ?? null,
        state.downloaded ?? null,
      ],
    );
  }
  async syncStatus(): Promise<import("./types.js").SyncStatus> {
    const result = await this.pool.query(
      `SELECT CASE WHEN heartbeat<now()-interval '60 seconds' THEN 'offline' ELSE status END AS status,phase,heartbeat FROM worker_status WHERE id=1`,
    );
    const last = await this.pool.query(
      "SELECT max(updated_at) AS value FROM retrieval_state",
    );
    const row = result.rows[0];
    return {
      status: row?.status ?? "offline",
      phase: row?.phase ?? null,
      heartbeat: row?.heartbeat?.toISOString() ?? null,
      lastBatch: last.rows[0]?.value?.toISOString() ?? null,
    };
  }
  async states(): Promise<RetrievalState[]> {
    const result = await this.pool.query(
      'SELECT group_name AS "group", last_article::text AS "lastArticle", updated_at AS "updatedAt" FROM retrieval_state ORDER BY group_name',
    );
    return result.rows.map((row) => ({
      ...row,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }
}

export async function readRetrievalSince(
  database: pg.Pool | pg.PoolClient,
  fallback: string,
) {
  const result = await database.query<{ since: string }>(
    "SELECT since FROM retrieval_settings WHERE id=1",
  );
  return result.rows[0]?.since ?? fallback;
}

export async function saveBatch(
  client: pg.PoolClient,
  group: string,
  lastArticle: number,
  spots: Spot[],
  initialSince: string | null = null,
  comments?: CommentHeader[],
  reports: IncomingReport[] = [],
  notices: IncomingNotice[] = [],
) {
  await client.query("BEGIN");
  try {
    const retention =
      (
        await client.query<{ cutoff: Date | null }>(
          `SELECT CASE WHEN coalesce((data->>'days')::int,0)>0 THEN now()-((data->>'days')::int * interval '24 hours') ELSE NULL END AS cutoff FROM retention_settings WHERE id=1`,
        )
      ).rows[0]?.cutoff ?? null;
    if (comments?.length) {
      await client.query(
        `INSERT INTO comment_headers(message_id,spot_id,posted_at,rating)
        SELECT "messageId", "spotId", "postedAt", rating
        FROM jsonb_to_recordset($1::jsonb) AS batch("messageId" text, "spotId" text, "postedAt" timestamptz, rating smallint)
        WHERE $2::timestamptz IS NULL OR "postedAt">=$2 OR EXISTS(SELECT 1 FROM spots s WHERE s.message_id=batch."spotId")
        ON CONFLICT(message_id) DO NOTHING`,
        [JSON.stringify(comments), retention],
      );
    }
    if (spots.length) {
      await client.query(
        `INSERT INTO spots (message_id,title,poster,category,subcategories,tag,size,posted_at,verification,poster_key,spotter_id)
        SELECT DISTINCT ON ("messageId") "messageId", title, poster, category, subcategories, tag, size, "postedAt", verification,"posterKey","spotterId"
        FROM jsonb_to_recordset($1::jsonb) AS batch(
          "messageId" text, title text, poster text, category smallint,
          subcategories text[], tag text, size bigint, "postedAt" timestamptz, verification text,"posterKey" text,"spotterId" text
        ) WHERE $2::timestamptz IS NULL OR "postedAt">=$2 ON CONFLICT (message_id) DO UPDATE SET poster_key=EXCLUDED.poster_key,spotter_id=EXCLUDED.spotter_id WHERE spots.poster_key IS NULL AND EXCLUDED.poster_key IS NOT NULL AND spots.verification='signature' AND spots.title=EXCLUDED.title AND spots.poster=EXCLUDED.poster`,
        [JSON.stringify(spots), retention],
      );
    }
    await saveIncoming(client, reports, notices);
    await client.query(
      `INSERT INTO retrieval_state(group_name,last_article,initial_since) VALUES ($1,$2,$3)
      ON CONFLICT(group_name) DO UPDATE SET last_article = EXCLUDED.last_article,
        initial_since = EXCLUDED.initial_since, updated_at = now()`,
      [group, lastArticle, initialSince],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
