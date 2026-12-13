import https from "node:https";
import { lookup } from "node:dns";
import { isIP } from "node:net";
import type pg from "pg";
import { z } from "zod";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { publicAddress } from "./remote-image.js";
import { posterIdentity } from "./spotnet.js";
import { ContentError } from "./content.js";
export function feedUrl(input: string) {
  const url = new URL(input),
    host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    (isIP(host) && !publicAddress(host))
  )
    throw new Error("Use a public HTTPS feed URL without credentials");
  return url;
}
export const centralSettingsSchema = z
  .object({
    enabled: z.boolean(),
    url: z
      .string()
      .trim()
      .max(2000)
      .refine((value) => {
        if (!value) return true;
        try {
          feedUrl(value);
          return true;
        } catch {
          return false;
        }
      }),
    intervalHours: z.number().int().min(1).max(168),
  })
  .strict()
  .refine((v) => !v.enabled || Boolean(v.url));
export type CentralSettings = z.infer<typeof centralSettingsSchema>;
export interface CentralEntry {
  posterKey: string;
  spotterId: string;
  name: string;
}
export function parseCentralList(data: Buffer): CentralEntry[] {
  if (data.length > 1024 * 1024)
    throw new Error("Blocklist exceeds size limit");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  if (
    /<!DOCTYPE|<!ENTITY/i.test(text) ||
    SyntaxValidator.validate(text) !== true
  )
    throw new Error("Invalid blocklist XML");
  const parsed = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
  }).parse(text);
  if (
    !Object.hasOwn(parsed, "Keys") ||
    Object.keys(parsed).some((k) => !["Keys", "?xml"].includes(k))
  )
    throw new Error("Expected Spotnet Keys XML");
  const root = parsed.Keys;
  if (
    typeof root !== "string" &&
    (!root ||
      typeof root !== "object" ||
      Object.keys(root).some((k) => k !== "Key"))
  )
    throw new Error("Invalid blocklist entries");
  if (typeof root === "string" && root !== "")
    throw new Error("Invalid blocklist entries");
  const keys = root?.Key === undefined ? [] : [root.Key].flat();
  if (keys.length > 10000) throw new Error("Too many blocklist entries");
  const result = new Map<string, CentralEntry>();
  for (const item of keys) {
    const key = typeof item === "string" ? item : item?.["#text"];
    if (typeof key !== "string" || !/^[A-Za-z0-9+/]{40,1400}={0,2}$/.test(key))
      throw new Error("Invalid blocklist public key");
    const bytes = Buffer.from(key, "base64");
    if (bytes.length < 32 || bytes.length > 1024)
      throw new Error("Invalid blocklist public key");
    // Historical Spotnet feeds contain redundant padding, dangling characters and non-zero unused
    // base64 bits. Match PHP base64_decode: identity is based on decoded bytes.
    const identity = posterIdentity(bytes.toString("base64"));
    result.set(identity.posterKey, {
      ...identity,
      name: String(item?.["@_Name"] ?? "").slice(0, 200),
    });
  }
  return [...result.values()];
}
export async function fetchCentralList(input: string): Promise<Buffer> {
  const url = feedUrl(input);
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        headers: {
          Accept: "application/xml,text/xml",
          "User-Agent": "SWebNext",
        },
        lookup: (hostname, options, callback) =>
          lookup(hostname, { all: true }, (error, addresses) => {
            if (error) return callback(error, "", 4);
            if (
              !addresses.length ||
              addresses.some((a) => !publicAddress(a.address))
            )
              return callback(new Error("Non-public feed address"), "", 4);
            if (options.all) callback(null, addresses);
            else callback(null, addresses[0]!.address, addresses[0]!.family);
          }),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy();
          reject(new Error("Feed HTTP response rejected"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024 * 1024)
            response.destroy(new Error("Blocklist exceeds size limit"));
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    const timer = setTimeout(
      () => request.destroy(new Error("Feed request timed out")),
      15000,
    );
    request.on("close", () => clearTimeout(timer));
    request.on("error", reject);
  });
}
export function centralVisible(alias: string) {
  return `NOT EXISTS(SELECT 1 FROM central_blocklist b JOIN central_blocklist_settings cfg ON cfg.id=1 AND (cfg.data->>'enabled')::boolean WHERE b.poster_key=${alias}.poster_key AND NOT EXISTS(SELECT 1 FROM central_blocklist_exceptions e WHERE e.poster_key=b.poster_key) AND NOT EXISTS(SELECT 1 FROM central_whitelist w JOIN central_whitelist_settings wc ON wc.id=1 AND (wc.data->>'enabled')::boolean WHERE w.poster_key=b.poster_key AND NOT EXISTS(SELECT 1 FROM central_whitelist_exceptions we WHERE we.poster_key=w.poster_key)))`;
}
export class CentralBlocklist {
  constructor(
    private pool: pg.Pool,
    private fetcher = fetchCentralList,
    private kind: "blocklist" | "whitelist" = "blocklist",
  ) {}
  private query(
    client: pg.Pool | pg.PoolClient,
    sql: string,
    values?: unknown[],
  ) {
    if (this.kind === "whitelist")
      sql = sql
        .replaceAll("central_blocklist", "central_whitelist")
        .replaceAll("734932", "734942")
        .replaceAll("734933", "734943");
    return client.query(sql, values);
  }

  async status() {
    const row = (
      await this.query(
        this.pool,
        'SELECT data,last_attempt AS "lastAttempt",last_success AS "lastSuccess",error FROM central_blocklist_settings WHERE id=1',
      )
    ).rows[0];
    return {
      settings: row?.data ?? { enabled: false, url: "", intervalHours: 24 },
      lastAttempt: row?.lastAttempt ?? null,
      lastSuccess: row?.lastSuccess ?? null,
      error: row?.error ?? null,
      count: (
        await this.query(
          this.pool,
          "SELECT count(*)::int AS count FROM central_blocklist",
        )
      ).rows[0].count,
    };
  }
  async save(input: CentralSettings) {
    const settings = centralSettingsSchema.parse(input),
      c = await this.pool.connect();
    try {
      await this.query(c, "BEGIN");
      await this.query(c, "SELECT pg_advisory_xact_lock(734932)");
      const old = (
        await this.query(
          c,
          "SELECT data FROM central_blocklist_settings WHERE id=1 FOR UPDATE",
        )
      ).rows[0];
      if (old?.data.url !== settings.url)
        await this.query(c, "DELETE FROM central_blocklist");
      await this.query(
        c,
        "INSERT INTO central_blocklist_settings(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,last_attempt=NULL,error=NULL,last_success=CASE WHEN central_blocklist_settings.data->>'url'=EXCLUDED.data->>'url' THEN central_blocklist_settings.last_success ELSE NULL END",
        [settings],
      );
      await this.query(c, "COMMIT");
    } catch (e) {
      await this.query(c, "ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async sync(force = false) {
    const client = await this.pool.connect();
    let locked = false;
    try {
      locked = (
        await this.query(
          client,
          "SELECT pg_try_advisory_lock(734933) AS locked",
        )
      ).rows[0].locked;
      if (!locked) return;
      const row = (
        await this.query(
          client,
          "SELECT data,last_attempt FROM central_blocklist_settings WHERE id=1",
        )
      ).rows[0];
      if (!row?.data.enabled || !row.data.url) return;
      if (
        !force &&
        row.last_attempt &&
        Date.now() - new Date(row.last_attempt).getTime() <
          row.data.intervalHours * 3600000
      )
        return;
      let entries: CentralEntry[];
      try {
        entries = parseCentralList(await this.fetcher(row.data.url));
      } catch {
        await this.query(
          client,
          "UPDATE central_blocklist_settings SET last_attempt=now(),error='Blocklist update failed; previous list retained' WHERE id=1 AND data=$1::jsonb",
          [row.data],
        );
        return;
      }
      await this.query(client, "BEGIN");
      await this.query(client, "SELECT pg_advisory_xact_lock(734932)");
      const current = (
        await this.query(
          client,
          "SELECT data FROM central_blocklist_settings WHERE id=1 FOR UPDATE",
        )
      ).rows[0];
      if (JSON.stringify(current?.data) !== JSON.stringify(row.data)) {
        await this.query(client, "ROLLBACK");
        return;
      }
      await this.query(client, "DELETE FROM central_blocklist");
      await this.query(
        client,
        `INSERT INTO central_blocklist(poster_key,spotter_id,name) SELECT "posterKey","spotterId",name FROM jsonb_to_recordset($1::jsonb) AS r("posterKey" text,"spotterId" text,name text)`,
        [JSON.stringify(entries)],
      );
      await this.query(
        client,
        "UPDATE central_blocklist_settings SET last_attempt=now(),last_success=now(),error=NULL WHERE id=1",
      );
      await this.query(client, "COMMIT");
    } catch (e) {
      await this.query(client, "ROLLBACK");
      throw e;
    } finally {
      try {
        if (locked)
          await this.query(client, "SELECT pg_advisory_unlock(734933)");
      } finally {
        client.release();
      }
    }
  }
  async entries(offset: number, q: string) {
    const query = `FROM central_blocklist b LEFT JOIN central_blocklist_exceptions e ON e.poster_key=b.poster_key WHERE $1='' OR b.name ILIKE '%'||$1||'%' OR b.spotter_id=$1 OR b.poster_key=$1`;
    return {
      items: (
        await this.query(
          this.pool,
          `SELECT b.poster_key AS "posterKey",b.spotter_id AS "spotterId",b.name,(e.poster_key IS NOT NULL) AS allowed ${query} ORDER BY b.name,b.poster_key LIMIT 50 OFFSET $2`,
          [q, offset],
        )
      ).rows,
      total: (
        await this.query(this.pool, `SELECT count(*)::int AS total ${query}`, [
          q,
        ])
      ).rows[0].total,
    };
  }
  async exception(key: string, allowed: boolean) {
    if (allowed) {
      if (
        !(
          await this.query(
            this.pool,
            "SELECT 1 FROM central_blocklist WHERE poster_key=$1",
            [key],
          )
        ).rowCount
      )
        throw new ContentError(404, "Blocklist key not found");
      await this.query(
        this.pool,
        "INSERT INTO central_blocklist_exceptions(poster_key) VALUES($1) ON CONFLICT DO NOTHING",
        [key],
      );
    } else
      await this.query(
        this.pool,
        "DELETE FROM central_blocklist_exceptions WHERE poster_key=$1",
        [key],
      );
  }
}
