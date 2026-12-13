import type pg from "pg";
import {
  adultExpression,
  readExpression,
  visibleConditions,
} from "./library-sql.js";
export interface Statistics {
  generatedAt: string;
  days: number;
  total: number;
  unread: number;
  favorites: number;
  downloaded: number;
  totalSize: string;
  categories: { category: number; count: number }[];
  daily: { date: string; posted: number; indexed: number }[];
  hours: { hour: number; count: number }[];
  weekdays: { day: number; count: number }[];
}
export async function libraryStatistics(
  pool: pg.Pool,
  userId: number,
  days: number,
): Promise<Statistics> {
  const r = await pool.query(
    `WITH visible AS MATERIALIZED (
  SELECT s.category,s.size,s.posted_at,s.indexed_at,${readExpression} AS read,coalesce(u.favorite,false) AS favorite,coalesce(u.downloaded,false) AS downloaded
  FROM spots s LEFT JOIN user_spot_state u ON u.message_id=s.message_id AND u.user_id=$1
  LEFT JOIN library_visits v ON v.user_id=$1
  WHERE ${visibleConditions.join(" AND ")} AND NOT ${adultExpression}
 ), days AS (SELECT (date_trunc('day',now() AT TIME ZONE 'UTC')-make_interval(days=>$2-1)+n*interval '1 day')::date AS date FROM generate_series(0,$2-1) n),
 posted AS (SELECT (posted_at AT TIME ZONE 'UTC')::date AS date,count(*)::int AS count FROM visible WHERE posted_at >= ((SELECT min(date) FROM days)::timestamp AT TIME ZONE 'UTC') GROUP BY 1),
 indexed AS (SELECT (indexed_at AT TIME ZONE 'UTC')::date AS date,count(*)::int AS count FROM visible WHERE indexed_at >= ((SELECT min(date) FROM days)::timestamp AT TIME ZONE 'UTC') GROUP BY 1),
 recent AS (SELECT posted_at FROM visible WHERE posted_at>=((SELECT min(date) FROM days)::timestamp AT TIME ZONE 'UTC') AND posted_at<=now())
 SELECT now() AS "generatedAt",$2::int AS days,count(*)::int AS total,
 count(*) FILTER(WHERE NOT read)::int AS unread,count(*) FILTER(WHERE favorite)::int AS favorites,count(*) FILTER(WHERE downloaded)::int AS downloaded,
 coalesce(sum(size),0)::text AS "totalSize",
 coalesce((SELECT json_agg(c ORDER BY c.category) FROM (SELECT category,count(*)::int AS count FROM visible GROUP BY category)c),'[]') AS categories,
 (SELECT json_agg(d ORDER BY d.date) FROM (SELECT to_char(days.date,'YYYY-MM-DD') AS date,coalesce(posted.count,0) AS posted,coalesce(indexed.count,0) AS indexed FROM days LEFT JOIN posted USING(date) LEFT JOIN indexed USING(date))d) AS daily,
 (SELECT json_agg(h ORDER BY h.hour) FROM (SELECT hour,coalesce(count,0) AS count FROM generate_series(0,23) hour LEFT JOIN (SELECT extract(hour FROM posted_at AT TIME ZONE 'UTC')::int AS hour,count(*)::int AS count FROM recent GROUP BY 1) totals USING(hour))h) AS hours,
 (SELECT json_agg(d ORDER BY d.day) FROM (SELECT day,coalesce(count,0) AS count FROM generate_series(0,6) day LEFT JOIN (SELECT extract(dow FROM posted_at AT TIME ZONE 'UTC')::int AS day,count(*)::int AS count FROM recent GROUP BY 1) totals USING(day))d) AS weekdays
 FROM visible`,
    [userId, days],
  );
  return r.rows[0];
}
