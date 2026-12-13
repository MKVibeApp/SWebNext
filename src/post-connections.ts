import pg from "pg";
import type { CacheSettingsProvider } from "./cache-settings.js";

/** A shared budget for foreground post loading and the header worker. */
export class PostConnections {
  private pool: pg.Pool;
  private closed = false;
  constructor(
    url: string,
    private settings: CacheSettingsProvider,
  ) {
    this.pool = new pg.Pool({
      connectionString: url,
      max: 500,
      connectionTimeoutMillis: 10000,
    });
    this.pool.on("error", () => {});
  }
  async acquire(): Promise<() => Promise<void>> {
    const deadline = Date.now() + 30000;
    while (!this.closed && Date.now() < deadline) {
      const limit = (await this.settings.get()).retrievalConnections;
      const client = await this.pool.connect();
      let held = false;
      try {
        for (let slot = 0; slot < limit; slot++) {
          const result = await client.query<{ locked: boolean }>(
            "SELECT pg_try_advisory_lock(734924,$1) AS locked",
            [slot],
          );
          if (result.rows[0]!.locked) {
            held = true;
            let released = false;
            return async () => {
              if (released) return;
              released = true;
              try {
                await client.query("SELECT pg_advisory_unlock(734924,$1)", [
                  slot,
                ]);
              } finally {
                client.release();
              }
            };
          }
        }
      } finally {
        if (!held) client.release();
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Post retrieval connections are busy; retry shortly");
  }
  async close() {
    this.closed = true;
    await this.pool.end();
  }
}
