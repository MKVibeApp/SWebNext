import { writeCache } from "./cache-storage.js";
import { unpackNzb } from "./nzb.js";
import type pg from "pg";
import { fileTypeFromBuffer } from "file-type";
import { NntpClient } from "./nntp.js";
import type { WorkerConfig } from "./config.js";
import type {
  SpotDetails,
  SpotComment,
  CommentPage,
  SpotContentProvider,
} from "./types.js";
import {
  parseDetails,
  parseComment,
  decodeBinary,
  headers,
} from "./content-parsing.js";
import { fetchRemoteImage } from "./remote-image.js";

export class ContentError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
export class ContentService implements SpotContentProvider {
  private pending = new Map<string, Promise<unknown>>();
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;
  private closed = false;
  private active = new Set<NntpClient>();
  constructor(
    private pool: pg.Pool,
    private config: WorkerConfig,
    private resolveConfig?: () => Promise<WorkerConfig>,
    private acquireConnection?: () => Promise<() => Promise<void>>,
  ) {}
  close() {
    this.closed = true;
    this.active.forEach((client) => client.close());
  }
  private async once<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) return existing as Promise<T>;
    if (this.pending.size >= 40)
      throw new ContentError(
        503,
        "Too many content requests; please retry shortly",
      );
    const task = operation();
    this.pending.set(key, task);
    try {
      return await task;
    } finally {
      this.pending.delete(key);
    }
  }
  private async nntp<T>(operation: (client: NntpClient) => Promise<T>) {
    const config = this.resolveConfig
      ? await this.resolveConfig()
      : this.config;
    if (!config.NNTP_HOST)
      throw new ContentError(503, "Usenet server is not configured");
    if (this.closed || this.queued >= 500)
      throw new ContentError(
        503,
        "Content retrieval is busy; please retry shortly",
      );
    this.queued++;
    const preceding = this.acquireConnection ? Promise.resolve() : this.tail;
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (!this.acquireConnection) this.tail = next;
    await preceding;
    let releaseConnection: (() => Promise<void>) | undefined;
    let client: NntpClient | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (this.closed)
        throw new ContentError(503, "Content service is stopping");
      releaseConnection = await this.acquireConnection?.();
      if (this.closed)
        throw new ContentError(503, "Content service is stopping");
      client = new NntpClient({
        host: config.NNTP_HOST,
        port: config.NNTP_PORT,
        tls: config.NNTP_TLS,
        starttls: config.NNTP_STARTTLS,
        username: config.NNTP_USERNAME,
        password: config.NNTP_PASSWORD,
      });
      this.active.add(client);
      timer = setTimeout(() => client?.close(), 90000);
      await client.authenticate(config.NNTP_USERNAME, config.NNTP_PASSWORD);
      return await operation(client);
    } finally {
      clearTimeout(timer);
      client?.close();
      if (client) this.active.delete(client);
      this.queued--;
      release();
      await releaseConnection?.();
    }
  }
  async details(id: string, requireNzb = false): Promise<SpotDetails> {
    return this.once(`details:${id}:${requireNzb}`, async () => {
      const cached = await this.pool.query<{ data: SpotDetails }>(
        "SELECT data FROM spot_details WHERE message_id=$1",
        [id],
      );
      if (
        cached.rows[0] &&
        (!requireNzb || cached.rows[0].data.nzbSegments !== undefined)
      )
        return cached.rows[0].data;
      const result = await this.nntp(async (client) => {
        const lines = await client.read(id, "HEAD");
        if (!lines)
          throw new ContentError(
            404,
            "Post details are no longer available on the Usenet server",
          );
        if (!headers(lines)["x-xml"]?.join("").trim())
          throw new ContentError(
            404,
            "This article has no Spotnet details on the Usenet server",
          );
        return parseDetails(id, lines);
      });
      await writeCache(
        this.pool,
        "INSERT INTO spot_details(message_id,data) VALUES($1,$2) ON CONFLICT(message_id) DO UPDATE SET data=EXCLUDED.data,fetched_at=now()",
        [id, result],
      );
      return result;
    });
  }
  async nzb(id: string): Promise<Buffer> {
    return this.once(`nzb:${id}`, async () => {
      const cached = await this.pool.query<{ data: Buffer }>(
        "SELECT data FROM spot_nzbs WHERE message_id=$1",
        [id],
      );
      if (cached.rows[0]) return cached.rows[0].data;
      const detail = await this.details(id, true);
      if (!detail.nzbSegments?.length)
        throw new ContentError(404, "This post has no NZB segments");
      const compressed = await this.nntp(async (client) => {
        const chunks: string[] = [];
        let bytes = 0;
        for (const segment of detail.nzbSegments!) {
          const lines = await client.read(segment, "BODY");
          if (!lines)
            throw new ContentError(
              404,
              "NZB is no longer available on the Usenet server",
            );
          const data = lines.join("");
          bytes += data.length;
          if (bytes > 20 * 1024 * 1024)
            throw new ContentError(502, "NZB exceeds size limit");
          chunks.push(data);
        }
        return decodeBinary(chunks);
      });
      let data: Buffer;
      try {
        data = await unpackNzb(compressed);
      } catch {
        throw new ContentError(502, "Provider returned an invalid NZB");
      }
      await writeCache(
        this.pool,
        "INSERT INTO spot_nzbs(message_id,data) VALUES($1,$2) ON CONFLICT(message_id) DO NOTHING",
        [id, data],
      );
      return data;
    });
  }
  async cachedImage(id: string) {
    const cached = await this.pool.query<{ data: Buffer; contentType: string }>(
      `SELECT data,content_type AS "contentType" FROM spot_images WHERE message_id=$1`,
      [id],
    );
    return cached.rows[0] ?? null;
  }
  async image(id: string) {
    return this.once(`image:${id}`, async () => {
      const cached = await this.pool.query<{
        data: Buffer;
        contentType: string;
      }>(
        `SELECT data,content_type AS "contentType" FROM spot_images WHERE message_id=$1`,
        [id],
      );
      if (cached.rows[0]) return cached.rows[0];
      const detail = await this.details(id);
      if (!detail.image.segments.length && !detail.image.url) return null;
      const data = detail.image.segments.length
        ? await this.nntp(async (client) => {
            const chunks: Buffer[] = [];
            let size = 0;
            for (const segment of detail.image.segments) {
              const lines = await client.read(segment, "BODY");
              if (!lines)
                throw new ContentError(
                  404,
                  "Post image is no longer available",
                );
              const chunk = decodeBinary(lines);
              size += chunk.length;
              if (size > 10 * 1024 * 1024)
                throw new Error("Image exceeds size limit");
              chunks.push(chunk);
            }
            return Buffer.concat(chunks);
          })
        : await fetchRemoteImage(detail.image.url);
      const type = await fileTypeFromBuffer(data);
      if (
        !type ||
        ![
          "image/jpeg",
          "image/png",
          "image/gif",
          "image/webp",
          "image/bmp",
          "image/avif",
        ].includes(type.mime)
      )
        throw new ContentError(404, "Post does not contain a supported image");
      await writeCache(
        this.pool,
        "INSERT INTO spot_images(message_id,content_type,data) VALUES($1,$2,$3) ON CONFLICT(message_id) DO NOTHING",
        [id, type.mime, data],
      );
      return { data, contentType: type.mime };
    });
  }
  async comments(id: string, offset: number): Promise<CommentPage> {
    return this.once(`comments:${id}:${offset}`, async () => {
      // Older linked spots can carry comments for a repost, just as in the original PHP implementation.
      const cachedDetail = await this.pool.query<{ data: SpotDetails }>(
        "SELECT data FROM spot_details WHERE message_id=$1",
        [id],
      );
      const refs = [
        id,
        ...(cachedDetail.rows[0]?.data.previousMessageIds ?? []),
      ];
      const count = await this.pool.query<{ total: string }>(
        "SELECT count(*) AS total FROM comment_headers WHERE spot_id=ANY($1::text[])",
        [refs],
      );
      const rows = await this.pool.query<{
        message_id: string;
        rating: number;
        data: SpotComment | null;
        cached: boolean;
      }>(
        `SELECT h.message_id,h.rating,b.data,(b.message_id IS NOT NULL) AS cached
        FROM comment_headers h LEFT JOIN comment_bodies b ON b.message_id=h.message_id AND (b.data IS NOT NULL OR b.fetched_at > now()-interval '1 hour')
        WHERE h.spot_id=ANY($1::text[]) ORDER BY h.posted_at,h.message_id LIMIT 20 OFFSET $2`,
        [refs, offset],
      );
      const config = this.resolveConfig
        ? await this.resolveConfig()
        : this.config;
      const indexed = await this.pool.query(
        "SELECT 1 FROM retrieval_state WHERE group_name=$1",
        [
          `${config.NNTP_HOST}:${config.NNTP_PORT}/${config.NNTP_COMMENT_GROUP}`,
        ],
      );
      const items: SpotComment[] = [];
      const collect = async (client?: NntpClient) => {
        for (const row of rows.rows) {
          if (row.cached) {
            if (row.data) items.push(row.data);
            continue;
          }
          const article = await client!.read(row.message_id, "ARTICLE");
          const comment = article
            ? parseComment(row.message_id, article, row.rating)
            : null;
          await writeCache(
            this.pool,
            `INSERT INTO comment_bodies(message_id,data) VALUES($1,$2)
            ON CONFLICT(message_id) DO UPDATE SET data=EXCLUDED.data,fetched_at=now()`,
            [row.message_id, comment],
          );
          if (comment) items.push(comment);
        }
      };
      if (rows.rows.some((row) => !row.cached)) await this.nntp(collect);
      else await collect();
      const total = Number(count.rows[0]!.total);
      return {
        items,
        total,
        nextOffset:
          offset + rows.rows.length < total ? offset + rows.rows.length : null,
        indexed: Boolean(indexed.rowCount),
      };
    });
  }
}
