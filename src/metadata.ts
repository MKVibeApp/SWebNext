import type pg from "pg";
import { z } from "zod";
import { SecretBox } from "./secret-box.js";
import { ContentError } from "./content.js";
export const metadataSchema = z
  .object({
    tvmaze: z.boolean(),
    tmdbToken: z.string().trim().max(2000).optional(),
  })
  .strict();
type Settings = z.infer<typeof metadataSchema>;
export class MetadataSettings {
  private box: SecretBox;
  constructor(
    private pool: pg.Pool,
    secret: string,
  ) {
    this.box = new SecretBox(secret, "swebnext-metadata");
  }
  async read(): Promise<Settings> {
    const row = (
      await this.pool.query(
        "SELECT encrypted FROM metadata_settings WHERE id=1",
      )
    ).rows[0];
    return row
      ? metadataSchema.parse(this.box.open(row.encrypted))
      : { tvmaze: true };
  }
  async settings() {
    const { tmdbToken, tvmaze } = await this.read();
    return { tvmaze, tokenSet: Boolean(tmdbToken) };
  }
  async save(input: Settings) {
    const value = metadataSchema.parse(input);
    if (value.tmdbToken === undefined)
      value.tmdbToken = (await this.read()).tmdbToken;
    await this.pool.query(
      "INSERT INTO metadata_settings(id,encrypted) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET encrypted=EXCLUDED.encrypted",
      [this.box.seal(value)],
    );
    return this.settings();
  }
}
export const metadataIds = [
  "imdbid",
  "tvdbid",
  "tvmazeid",
  "rid",
  "tmdbid",
] as const;
export type MetadataId = (typeof metadataIds)[number];
export type MetadataQuery = { t: string } & Partial<Record<MetadataId, string>>;
export type ResolvedTitle = { titles: string[]; year?: string };
export interface MetadataResolver {
  capabilities(): Promise<{ movie: string[]; tv: string[] }>;
  resolve(query: MetadataQuery): Promise<ResolvedTitle | null>;
}
export class MetadataLookup implements MetadataResolver {
  private cache = new Map<
    string,
    { expires: number; value: ResolvedTitle | null }
  >();
  private pending = new Map<string, Promise<ResolvedTitle | null>>();
  constructor(
    private settings: { read(): Promise<Settings> },
    private request: typeof fetch = fetch,
  ) {}
  async capabilities() {
    const s = await this.settings.read();
    return {
      movie: s.tmdbToken ? ["imdbid", "tmdbid"] : [],
      tv: [
        ...(s.tvmaze ? ["tvdbid", "tvmazeid", "imdbid", "rid"] : []),
        ...(s.tmdbToken
          ? ["tmdbid", ...(!s.tvmaze ? ["imdbid", "tvdbid"] : [])]
          : []),
      ],
    };
  }
  async resolve(query: MetadataQuery): Promise<ResolvedTitle | null> {
    const caps = await this.capabilities();
    const family =
      query.t === "movie" ? "movie" : query.t === "tvsearch" ? "tv" : null;
    const priority: MetadataId[] =
      family === "movie"
        ? ["tmdbid", "imdbid"]
        : ["tvdbid", "tvmazeid", "tmdbid", "imdbid", "rid"];
    const candidates = family
      ? priority.filter(
          (id) => query[id] !== undefined && caps[family].includes(id),
        )
      : [];
    if (!candidates.length)
      throw new ContentError(
        400,
        "ID lookup is not configured for this search type",
      );
    for (const id of candidates) {
      const resolved = await this.resolveOne({ t: query.t, [id]: query[id] });
      if (resolved) return resolved;
    }
    return null;
  }
  private async resolveOne(query: MetadataQuery) {
    const ids = metadataIds.filter((id) => query[id] !== undefined);
    if (ids.length !== 1)
      throw new ContentError(400, "Use one metadata ID per search");
    const id = ids[0]!,
      value = query[id]!;
    const settings = await this.settings.read();
    const caps = await this.capabilities();
    const family =
      query.t === "movie" ? "movie" : query.t === "tvsearch" ? "tv" : null;
    if (!family || !caps[family].includes(id))
      throw new ContentError(
        400,
        "ID lookup is not configured for this search type",
      );
    const key = JSON.stringify([
      family,
      id,
      value,
      settings.tvmaze,
      Boolean(settings.tmdbToken),
    ]);
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    if (this.pending.has(key)) return this.pending.get(key)!;
    if (this.pending.size >= 8)
      throw new ContentError(503, "Metadata lookup is busy; retry shortly");
    const operation = this.lookup(family, id, value, settings)
      .then((result) => {
        if (this.cache.size >= 1000)
          this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, {
          expires: Date.now() + (result ? 86400000 : 300000),
          value: result,
        });
        return result;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, operation);
    return operation;
  }
  private async json(
    url: string,
    token?: string,
  ): Promise<Record<string, unknown> | null> {
    const origin = new URL(url).origin;
    try {
      const signal = AbortSignal.timeout(10000);
      for (let n = 0; n < 3; n++) {
        const response = await this.request(url, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          redirect: "manual",
          signal,
        });
        if ([301, 302, 307, 308].includes(response.status)) {
          await response.body?.cancel();
          const location = response.headers.get("location");
          if (!location) throw new Error();
          const next = new URL(location, url);
          if (next.origin !== origin || next.username || next.password)
            throw new Error();
          url = next.href;
          continue;
        }
        if (response.status === 404) {
          await response.body?.cancel();
          return null;
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error();
        }
        const reader = response.body!.getReader(),
          chunks: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.length;
            if (size > 1024 * 1024) throw new Error();
            chunks.push(part.value);
          }
        } finally {
          await reader.cancel();
        }
        const result = JSON.parse(Buffer.concat(chunks).toString());
        if (!result || typeof result !== "object" || Array.isArray(result))
          throw new Error();
        return result;
      }
      throw new Error();
    } catch {
      throw new ContentError(
        503,
        "Metadata provider unavailable; check configuration or retry later",
      );
    }
  }
  private async lookup(
    family: "movie" | "tv",
    id: MetadataId,
    value: string,
    s: Settings,
  ): Promise<ResolvedTitle | null> {
    let data: Record<string, unknown> | null;
    if (family === "tv" && s.tvmaze && id !== "tmdbid") {
      const path =
        id === "tvmazeid"
          ? `shows/${value}`
          : `lookup/shows?${new URLSearchParams({ [id === "tvdbid" ? "thetvdb" : id === "rid" ? "tvrage" : "imdb"]: id === "imdbid" ? `tt${value.replace(/^tt/, "")}` : value })}`;
      data = await this.json(`https://api.tvmaze.com/${path}`);
    } else {
      const base = "https://api.themoviedb.org/3/";
      if (id === "tmdbid")
        data = await this.json(`${base}${family}/${value}`, s.tmdbToken);
      else {
        const external =
          id === "imdbid" ? `tt${value.replace(/^tt/, "")}` : value;
        const found = await this.json(
          `${base}find/${external}?external_source=${id === "imdbid" ? "imdb_id" : "tvdb_id"}`,
          s.tmdbToken,
        );
        const matches =
          found?.[family === "movie" ? "movie_results" : "tv_results"];
        data =
          Array.isArray(matches) && matches.length === 1 ? matches[0] : null;
      }
    }
    if (!data) return null;
    const titles = [
      ...new Set(
        [data.title, data.original_title, data.name, data.original_name].filter(
          (t): t is string =>
            typeof t === "string" && Boolean(t.trim()) && t.length <= 200,
        ),
      ),
    ];
    if (!titles.length)
      throw new ContentError(503, "Metadata provider returned no valid title");
    const release = data.release_date;
    return {
      titles,
      ...(family === "movie" &&
      typeof release === "string" &&
      /^\d{4}-/.test(release)
        ? { year: release.slice(0, 4) }
        : {}),
    };
  }
}
