import { cacheTransaction } from "./cache-storage.js";
import { Installation, databaseUrl } from "./installation.js";
import { createPool, migrate } from "./database.js";
import { NntpSettingsStore } from "./nntp-settings.js";
import { CacheSettingsStore } from "./cache-settings.js";
import { ContentService } from "./content.js";
import { warmCache } from "./cache-warmer.js";
const pool = createPool(databaseUrl());
await migrate(pool);
const installation = new Installation(pool);
const config = await installation.workerConfig();
const secret = await installation.secret();
pool.on("error", () => console.error("Cache database connection failed"));
const nntp = new NntpSettingsStore(pool, config, secret);
const settings = new CacheSettingsStore(pool);
const controller = new AbortController();
let services: ContentService[] = [];
let changed = false;
let wake: (() => void) | undefined;
const listener = await pool.connect();
listener.on("notification", () => {
  changed = true;
  wake?.();
});
listener.on("error", () => {
  console.error("Cache settings listener failed; restarting");
  process.exitCode = 1;
  controller.abort();
  services.forEach((service) => service.close());
  wake?.();
});
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    controller.abort();
    services.forEach((service) => service.close());
    wake?.();
  });
try {
  await migrate(pool);
  await listener.query("LISTEN swebnext_cache_settings");
  await listener.query("LISTEN swebnext_retrieval_settings");
  do {
    changed = false;
    const current = await settings.get();
    await cacheTransaction(pool, async () => {});
    let processed = 0;
    try {
      if (
        (await installation.account()) &&
        current.enabled &&
        (await nntp.effective()).NNTP_HOST
      ) {
        services = Array.from(
          { length: Math.min(current.connections, current.batchSize) },
          () => new ContentService(pool, config, () => nntp.effective()),
        );
        const result = await warmCache(
          pool,
          services,
          controller.signal,
          current.batchSize,
        );
        processed = result.completed + result.failed;
      }
    } catch {
      if (!controller.signal.aborted)
        console.error("Content cache pass failed; retrying next schedule");
    } finally {
      services.forEach((service) => service.close());
      services = [];
    }
    if (process.argv.includes("--once") || controller.signal.aborted) break;
    if (changed) continue;
    const seconds = processed ? current.pauseSeconds : current.frequencySeconds;
    if (seconds > 0)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, seconds * 1000);
        function done() {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        }
        wake = done;
      });
  } while (!controller.signal.aborted);
} finally {
  listener.release();
  await pool.end();
}
