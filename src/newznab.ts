import { noticeVisible } from "./incoming-moderation.js";
import { centralVisible } from "./central-blocklist.js";
import { metadataIds, type MetadataResolver } from "./metadata.js";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Spot, SpotContentProvider } from "./types.js";
import type { ApiKeyProvider } from "./api-keys.js";
import { ContentError } from "./content.js";
const xml = (value: unknown) =>
  String(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
export const newznabCategories = [
  { id: 1000, name: "Console", sub: [] },
  {
    id: 2000,
    name: "Movies",
    sub: [
      [2030, "SD"],
      [2040, "HD"],
      [2045, "UHD"],
      [2050, "BluRay"],
    ],
  },
  {
    id: 3000,
    name: "Audio",
    sub: [
      [3010, "MP3"],
      [3040, "Lossless"],
    ],
  },
  { id: 4000, name: "PC", sub: [[4050, "Games"]] },
  {
    id: 5000,
    name: "TV",
    sub: [
      [5030, "SD"],
      [5040, "HD"],
      [5045, "UHD"],
    ],
  },
  { id: 6000, name: "XXX", sub: [] },
  { id: 7000, name: "Books", sub: [[7020, "EBook"]] },
  { id: 8000, name: "Other", sub: [] },
];
const notice =
  "title ~* '^(dispose|delete|remove)[[:space:]]+[^[:space:]<>]+@[^[:space:]<>]+'";
const adult =
  "category=0 AND (subcategories @> ARRAY['z3']::text[] OR tag ~* '(^|[^a-z])(erotic|erotica|xxx|porn|porno|pornography|adult)([^a-z]|$)')";
const mapped = `CASE
 WHEN ${adult} THEN 6000
 WHEN category=0 AND 'z2'=ANY(subcategories) THEN 7020
 WHEN category=0 AND 'z4'=ANY(subcategories) THEN 8000
 WHEN category=0 AND 'z1'=ANY(subcategories) THEN
  CASE WHEN 'a15'=ANY(subcategories) OR title ~* '(2160p|UHD)' THEN 5045 WHEN subcategories && ARRAY['a4','a6','a7','a8','a9'] OR title ~* '(720p|1080[pi])' THEN 5040 ELSE 5030 END
 WHEN category=0 THEN
  CASE WHEN 'a15'=ANY(subcategories) OR title ~* '(2160p|UHD)' THEN 2045 WHEN 'a6'=ANY(subcategories) THEN 2050 WHEN subcategories && ARRAY['a4','a7','a8','a9'] OR title ~* '(720p|1080[pi])' THEN 2040 ELSE 2030 END
 WHEN category=1 THEN CASE WHEN subcategories && ARRAY['a2','a4','a7','a8'] THEN 3040 ELSE 3010 END
 WHEN category=2 THEN CASE WHEN subcategories && ARRAY['a0','a1','a2'] THEN 4050 ELSE 1000 END
 WHEN category=3 THEN 4000 ELSE 8000 END`;
const params = z
  .object({
    t: z.string().max(30),
    apikey: z.string().max(128).optional(),
    o: z.literal("xml").default("xml"),
    q: z.string().trim().max(200).optional(),
    cat: z
      .string()
      .max(500)
      .regex(/^\d+(,\d+)*$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
    maxage: z.coerce.number().int().min(0).max(365000).optional(),
    year: z
      .string()
      .regex(/^\d{4}$/)
      .optional(),
    season: z
      .string()
      .regex(/^[sS]?\d{1,4}$/)
      .optional(),
    ep: z
      .string()
      .regex(/^[eE]?\d{1,4}$/)
      .optional(),
    id: z
      .string()
      .min(3)
      .max(998)
      .regex(/^[^\s<>]+@[^\s<>]+$/)
      .optional(),
    extended: z.enum(["0", "1"]).optional(),
    attrs: z.string().max(500).optional(),
    imdbid: z
      .string()
      .regex(/^(?:tt)?\d{1,12}$/)
      .optional(),
    tvdbid: z
      .string()
      .regex(/^[1-9]\d{0,11}$/)
      .optional(),
    tvmazeid: z
      .string()
      .regex(/^[1-9]\d{0,11}$/)
      .optional(),
    rid: z
      .string()
      .regex(/^[1-9]\d{0,11}$/)
      .optional(),
    tmdbid: z
      .string()
      .regex(/^[1-9]\d{0,11}$/)
      .optional(),
  })
  .strict();
export type NewznabQuery = z.infer<typeof params> & {
  resolvedTitles?: string[];
};
export interface NewznabSpot extends Spot {
  externalIds?: Record<string, string>;
  newznabCategory: number;
}
export interface NewznabRepository {
  exactIds?: boolean;
  search(
    query: NewznabQuery,
    userId?: number,
  ): Promise<{ items: NewznabSpot[]; total: number }>;
  get(id: string, userId?: number): Promise<NewznabSpot | null>;
}
const columns = `message_id AS "messageId",title,poster,category,subcategories,tag,size::text AS size,posted_at AS "postedAt",verification,nzcat AS "newznabCategory",coalesce((SELECT jsonb_object_agg(provider,external_id) FROM spot_metadata m WHERE m.spot_id=message_id AND m.family=CASE WHEN nzcat BETWEEN 2000 AND 2999 THEN 'movie' ELSE 'tv' END),'{}'::jsonb) AS "externalIds"`;
function row(value: NewznabSpot) {
  return { ...value, postedAt: new Date(value.postedAt).toISOString() };
}
export class NewznabSearch implements NewznabRepository {
  readonly exactIds = true;
  constructor(private pool: pg.Pool) {}
  async get(id: string, userId = 0) {
    const result = await this.pool.query<NewznabSpot>(
      `WITH indexed AS (SELECT *,${mapped} AS nzcat FROM spots WHERE NOT (${notice}) AND ${centralVisible("spots")} AND ${noticeVisible("spots")} AND NOT EXISTS(SELECT 1 FROM moderated_spots m WHERE m.message_id=spots.message_id)) SELECT ${columns} FROM indexed WHERE message_id=$1 AND NOT EXISTS(SELECT 1 FROM blocked_posters b WHERE b.user_id=$2 AND b.poster=lower(indexed.poster)) AND NOT EXISTS(SELECT 1 FROM blocked_identities b WHERE b.user_id=$2 AND b.poster_key=indexed.poster_key)`,
      [id, userId],
    );
    return result.rows[0] ? row(result.rows[0]) : null;
  }
  async search(query: NewznabQuery, userId = 0) {
    const values: unknown[] = [userId],
      conditions: string[] = [
        "NOT EXISTS(SELECT 1 FROM blocked_identities b WHERE b.user_id=$1 AND b.poster_key=indexed.poster_key)",
        "NOT EXISTS(SELECT 1 FROM blocked_posters b WHERE b.user_id=$1 AND b.poster=lower(indexed.poster))",
      ];
    const bind = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    const categories = query.cat?.split(",").map(Number) ?? [];
    if (!categories.some((id) => id >= 6000 && id < 7000))
      conditions.push("nzcat<>6000");
    if (categories.length) {
      const p = bind(categories);
      conditions.push(
        `(nzcat=ANY(${p}::int[]) OR (nzcat/1000)*1000=ANY(${p}::int[]))`,
      );
    }
    const family: Record<string, number> = {
      movie: 2000,
      tvsearch: 5000,
      music: 3000,
      book: 7000,
    };
    if (family[query.t])
      conditions.push(`(nzcat/1000)*1000=${bind(family[query.t])}`);
    if (query.q)
      conditions.push(
        `to_tsvector('simple',regexp_replace(title,'[^[:alnum:]]',' ','g')) @@ plainto_tsquery('simple',regexp_replace(${bind(query.q)}::text,'[^[:alnum:]]',' ','g'))`,
      );
    const requested = metadataIds.filter((id) => query[id] !== undefined);
    if (requested.length) {
      const familyValue = bind(query.t === "movie" ? "movie" : "tv");
      const checks = requested.map((provider) => {
        const p = bind(provider),
          v = bind(query[provider]!.replace(/^tt/, ""));
        return {
          match: `(m.provider=${p} AND m.external_id=${v})`,
          conflict: `(m.provider=${p} AND m.external_id<>${v})`,
        };
      });
      const exact = `EXISTS(SELECT 1 FROM spot_metadata m WHERE m.spot_id=indexed.message_id AND m.family=${familyValue} AND (${checks.map((c) => c.match).join(" OR ")})) AND NOT EXISTS(SELECT 1 FROM spot_metadata m WHERE m.spot_id=indexed.message_id AND m.family=${familyValue} AND (${checks.map((c) => c.conflict).join(" OR ")}))`;
      const titles = (query.resolvedTitles ?? []).map(
        (title) =>
          `to_tsvector('simple',regexp_replace(title,'[^[:alnum:]]',' ','g')) @@ phraseto_tsquery('simple',regexp_replace(${bind(title)}::text,'[^[:alnum:]]',' ','g'))`,
      );
      conditions.push(
        `((${exact})${titles.length ? ` OR ((${titles.join(" OR ")}) AND NOT EXISTS(SELECT 1 FROM spot_metadata m WHERE m.spot_id=indexed.message_id AND m.family=${familyValue}))` : ""})`,
      );
    } else if (query.resolvedTitles?.length) {
      const alternatives = query.resolvedTitles.map(
        (title) =>
          `to_tsvector('simple',regexp_replace(title,'[^[:alnum:]]',' ','g')) @@ phraseto_tsquery('simple',regexp_replace(${bind(title)}::text,'[^[:alnum:]]',' ','g'))`,
      );
      conditions.push(`(${alternatives.join(" OR ")})`);
    }
    if (query.year)
      conditions.push(`title ~ ${bind(`(^|[^0-9])${query.year}([^0-9]|$)`)}`);
    if (query.maxage !== undefined)
      conditions.push(
        `posted_at>=now()-(${bind(query.maxage)}::int * interval '1 day')`,
      );
    if (query.season) {
      const n = Number(query.season.replace(/^s/i, ""));
      conditions.push(
        `title ~* ${bind(`(^|[^a-z0-9])(s0*${n}(e|[^0-9]|$)|${n}x[0-9]|season[ ._-]*0*${n}([^0-9]|$)|seizoen[ ._-]*0*${n}([^0-9]|$))`)}`,
      );
    }
    if (query.ep) {
      const n = Number(query.ep.replace(/^e/i, ""));
      conditions.push(
        `title ~* ${bind(`(e0*${n}([^0-9]|$)|[0-9]x0*${n}([^0-9]|$)|episode[ ._-]*0*${n}([^0-9]|$))`)}`,
      );
    }
    const cte = `WITH indexed AS (SELECT *,${mapped} AS nzcat FROM spots WHERE NOT (${notice}) AND ${centralVisible("spots")} AND ${noticeVisible("spots")} AND NOT EXISTS(SELECT 1 FROM moderated_spots m WHERE m.message_id=spots.message_id))`;
    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const count = await client.query<{ total: string }>(
        `${cte} SELECT count(*) AS total FROM indexed ${where}`,
        values,
      );
      const result = await client.query<NewznabSpot>(
        `${cte} SELECT ${columns} FROM indexed ${where} ORDER BY posted_at DESC,message_id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, query.limit, query.offset],
      );
      await client.query("COMMIT");
      return {
        items: result.rows.map(row),
        total: Number(count.rows[0]!.total),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
export interface NewznabServices {
  authorize?: (userId: number, action: string) => Promise<boolean>;
  recordDownload?: (userId: number, id: string) => Promise<void>;
  metadata?: MetadataResolver;
  keys: ApiKeyProvider;
  repository: NewznabRepository;
  content: SpotContentProvider;
  publicUrl?: string;
  resolvePublicUrl?: () => Promise<string>;
}
export function registerNewznab(
  app: FastifyInstance,
  services: NewznabServices,
) {
  for (const path of ["/api", "/api/"])
    app.get(path, async (request, reply) => {
      reply
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .type("application/xml; charset=utf-8");
      const fail = (code: number, description: string) =>
        reply.send(
          `${declaration}<error code="${code}" description="${xml(description)}"/>`,
        );
      try {
        const parsed = params.safeParse(request.query);
        if (!parsed.success) return fail(201, "Incorrect parameter");
        const query: NewznabQuery = parsed.data;
        const base = (
          (await services.resolvePublicUrl?.()) ||
          services.publicUrl ||
          `${request.protocol}://${request.host}`
        ).replace(/\/$/, "");
        if (query.t === "caps") {
          const ids = services.repository.exactIds
            ? { movie: ["imdbid", "tmdbid"], tv: [...metadataIds] }
            : ((await services.metadata?.capabilities()) ?? {
                movie: [],
                tv: [],
              });
          return reply.send(
            `${declaration}<caps><server version="1.0" title="SWebNext" url="${xml(base)}"/><limits max="100" default="50"/><registration available="no" open="no"/><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="${["q", "season", "ep", ...ids.tv].join(",")}"/><movie-search available="yes" supportedParams="${["q", ...ids.movie].join(",")}"/><audio-search available="yes" supportedParams="q"/><book-search available="yes" supportedParams="q"/></searching><categories>${newznabCategories.map((c) => `<category id="${c.id}" name="${c.name}">${c.sub.map(([id, name]) => `<subcat id="${id}" name="${name}"/>`).join("")}</category>`).join("")}</categories></caps>`,
          );
        }
        const header = request.headers["x-api-key"];
        const key = query.apikey ?? (typeof header === "string" ? header : "");
        const userId = services.keys.userId
          ? await services.keys.userId(key)
          : undefined;
        if (
          services.keys.userId
            ? userId === null
            : !(await services.keys.authenticate(key))
        )
          return fail(100, "Incorrect API key");
        if (
          services.authorize &&
          (userId === undefined ||
            userId === null ||
            !(await services.authorize(userId, query.t)))
        )
          return fail(102, "Insufficient permissions");
        if (
          ![
            "search",
            "tvsearch",
            "movie",
            "music",
            "book",
            "details",
            "get",
          ].includes(query.t)
        )
          return fail(203, "Function not available");
        if (query.t !== "tvsearch" && (query.season || query.ep))
          return fail(201, "Season and episode require tvsearch");
        if (query.t === "get" || query.t === "details") {
          if (!query.id) return fail(200, "Missing parameter: id");
          const spot = await services.repository.get(
            query.id,
            userId ?? undefined,
          );
          if (!spot) return fail(300, "No such item");
          if (query.t === "get") {
            if (!services.content.nzb)
              return fail(203, "NZB retrieval unavailable");
            const data = await services.content.nzb(query.id);
            if (userId !== undefined && userId !== null)
              await services.recordDownload?.(userId, query.id);
            const filename =
              spot.title.replace(/[^a-zA-Z0-9 ._-]/g, "_").slice(0, 150) ||
              "download";
            return reply
              .type("application/x-nzb")
              .header(
                "Content-Disposition",
                `attachment; filename="${filename}.nzb"`,
              )
              .send(data);
          }
          return reply.send(feed([spot], 1, 0, base, key));
        }
        if (metadataIds.some((id) => query[id] !== undefined)) {
          if (!services.metadata && !services.repository.exactIds)
            return fail(203, "ID lookup is not configured");
          try {
            const resolved = await services.metadata?.resolve(query);
            if (!resolved && !services.repository.exactIds)
              return reply.send(feed([], 0, query.offset, base, key));
            if (resolved) {
              query.resolvedTitles = resolved.titles;
              if (!services.repository.exactIds && !query.year && resolved.year)
                query.year = resolved.year;
            }
          } catch (error) {
            if (!services.repository.exactIds) {
              if (error instanceof ContentError && error.statusCode === 400)
                return fail(203, error.message);
              throw error;
            }
          }
        }
        const result = await services.repository.search(
          query,
          userId ?? undefined,
        );
        return reply.send(
          feed(result.items, result.total, query.offset, base, key),
        );
      } catch (error) {
        if (error instanceof ContentError && error.statusCode === 404)
          return fail(300, error.message);
        reply.code(503);
        return fail(900, "Content temporarily unavailable; retry later");
      }
    });
}
function feed(
  items: NewznabSpot[],
  total: number,
  offset: number,
  base: string,
  key: string,
) {
  return `${declaration}<rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel><title>SWebNext</title><description>SWebNext Usenet index</description><link>${xml(base)}</link><newznab:response offset="${offset}" total="${total}"/>${items
    .map((spot) => {
      const link = `${base}/api?${new URLSearchParams({ t: "get", id: spot.messageId, apikey: key })}`;
      const family = Math.floor(spot.newznabCategory / 1000) * 1000;
      const attrs = [...new Set([family, spot.newznabCategory])]
        .map((id) => `<newznab:attr name="category" value="${id}"/>`)
        .join("");
      return `<item><title>${xml(spot.title)}</title><guid isPermaLink="false">${xml(spot.messageId)}</guid><link>${xml(link)}</link><comments>${xml(base + "/#post=" + encodeURIComponent(spot.messageId))}</comments><pubDate>${new Date(spot.postedAt).toUTCString()}</pubDate><category>${xml(newznabCategories.find((c) => c.id === family)?.name ?? "Other")}</category><description>${xml(spot.title)}</description><enclosure url="${xml(link)}" length="${xml(spot.size)}" type="application/x-nzb"/>${attrs}${Object.entries(
        spot.externalIds ?? {},
      )
        .map(
          ([name, value]) =>
            `<newznab:attr name="${xml(name)}" value="${xml(value)}"/>`,
        )
        .join(
          "",
        )}<newznab:attr name="size" value="${xml(spot.size)}"/><newznab:attr name="poster" value="${xml(spot.poster)}"/></item>`;
    })
    .join("")}</channel></rss>`;
}
