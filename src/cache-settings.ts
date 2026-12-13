import { cacheTransaction } from "./cache-storage.js";
import { z } from "zod";
import type pg from "pg";
export const cacheSettingsSchema = z
  .object({
    enabled: z.boolean(),
    maxSizeMiB: z.number().int().min(1).max(1048576).default(1024),
    pauseSeconds: z.number().int().min(0).max(86400),
    frequencySeconds: z.number().int().min(5).max(86400),
    connections: z.number().int().min(1).max(500),
    retrievalConnections: z.number().int().min(1).max(500).default(2),
    batchSize: z.number().int().min(1).max(500),
  })
  .strict();
export type CacheSettings = z.infer<typeof cacheSettingsSchema>;
export interface CacheSettingsProvider {
  get(): Promise<CacheSettings>;
  save(value: CacheSettings): Promise<void>;
}
export class CacheSettingsStore implements CacheSettingsProvider {
  constructor(private pool: pg.Pool) {}
  async get() {
    await this.pool.query(
      "INSERT INTO cache_settings(id,data) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [
        cacheSettingsSchema.parse({
          enabled: true,
          pauseSeconds: 60,
          frequencySeconds: 60,
          connections: 1,
          batchSize: 25,
        }),
      ],
    );
    const result = await this.pool.query<{ data: unknown }>(
      "SELECT data FROM cache_settings WHERE id=1",
    );
    return cacheSettingsSchema.parse(
      result.rows[0]?.data ?? {
        enabled: true,
        pauseSeconds: 60,
        frequencySeconds: 60,
        connections: 1,
        batchSize: 25,
      },
    );
  }
  async save(value: CacheSettings) {
    const data = cacheSettingsSchema.parse(value);
    await cacheTransaction(this.pool, async (client) => {
      await client.query(
        "INSERT INTO cache_settings(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
        [data],
      );
      await client.query("SELECT pg_notify('swebnext_cache_settings','')");
      await client.query("SELECT pg_notify('swebnext_retrieval_settings','')");
    });
  }
}
