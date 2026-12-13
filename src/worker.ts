import { RetentionStore } from "./retention.js";
import { Installation, databaseUrl } from "./installation.js";
import { PostConnections } from "./post-connections.js";
import { CacheSettingsStore } from "./cache-settings.js";
import { NntpSettingsStore } from "./nntp-settings.js";
import { createPool, migrate } from "./database.js";
import { retrieve } from "./retrieve.js";

const pool = createPool(databaseUrl());
await migrate(pool);
const installation = new Installation(pool);
const retention = new RetentionStore(pool);
const config = await installation.workerConfig();
const secret = await installation.secret();
pool.on("error", () => console.error("Idle database connection failed"));
const settings = new NntpSettingsStore(pool, config, secret);
const connections = new PostConnections(
  config.DATABASE_URL,
  new CacheSettingsStore(pool),
);
const controller = new AbortController();
let status: "active" | "waiting" | "error" | "unconfigured" | "offline" =
  "waiting";
let phase: "spots" | "comments" | "reports" | null = null;
async function reportStatus() {
  await pool.query(
    "INSERT INTO worker_status(id,status,phase,heartbeat) VALUES(1,$1,$2,now()) ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,phase=EXCLUDED.phase,heartbeat=now()",
    [status, phase],
  );
}
let reporting = false;
const heartbeat = setInterval(async () => {
  if (reporting) return;
  reporting = true;
  try {
    await reportStatus();
  } catch {
    console.error("Unable to update retrieval heartbeat");
  } finally {
    reporting = false;
  }
}, 15000);
let changed = false;
let wake: (() => void) | undefined;
const listener = await pool.connect();
listener.on("notification", () => {
  changed = true;
  wake?.();
});
listener.on("error", () => {
  console.error("Settings listener failed; restarting worker");
  controller.abort();
  process.exitCode = 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => controller.abort());
try {
  await migrate(pool);
  await listener.query("LISTEN swebnext_retrieval_settings");
  if (!config.NNTP_HOST)
    console.log("Worker ready: configure Usenet in the setup or settings page");
  while (!controller.signal.aborted) {
    try {
      const removed = await retention.run();
      if (removed)
        console.log(
          `Retention cleanup: ${removed.spots} spots and ${removed.comments} comment headers removed`,
        );
    } catch (error) {
      console.error(
        "Retention cleanup failed; retrying next pass",
        error instanceof Error ? error.message : "Unknown failure",
      );
    }
    try {
      await installation.central.sync();
      await installation.whitelist.sync();
    } catch {
      console.error("Central blocklist update failed");
    }
    const general = await installation.general();
    const effective = {
      ...(await settings.effective()),
      RETRIEVE_INITIAL_ARTICLES: general.initialArticles,
      RETRIEVE_INTERVAL_SECONDS: general.retrievalIntervalSeconds,
      RETRIEVE_BATCH_SIZE: general.retrievalBatchSize,
    };
    let failed = false;
    const configured = Boolean(
      (await installation.account()) && effective.NNTP_HOST,
    );
    if (configured) {
      for (const kind of ["spots", "comments", "reports"] as const) {
        if (controller.signal.aborted) break;
        let release: (() => Promise<void>) | undefined;
        try {
          status = "waiting";
          phase = kind;
          await reportStatus();
          release = await connections.acquire();
          status = "active";
          await reportStatus();
          if (
            await retrieve(
              pool,
              effective,
              controller.signal,
              console.log,
              kind,
            )
          )
            changed = true;
        } catch (error) {
          failed = true;
          if (!controller.signal.aborted)
            console.error(
              `${kind} retrieval failed; retrying next interval:`,
              error instanceof Error ? error.message : "Unknown failure",
            );
        } finally {
          await release?.();
        }
      }
    }
    try {
      await installation.notifications.run();
      await (await installation.mail()).deliver();
    } catch {
      console.error("Filter notification scan failed; retrying next interval");
    }
    status = configured ? (failed ? "error" : "waiting") : "unconfigured";
    phase = null;
    await reportStatus();
    if (changed) {
      changed = false;
      continue;
    }
    if (controller.signal.aborted) break;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", done);
        wake = undefined;
        resolve();
      };
      const timer = setTimeout(
        done,
        effective.RETRIEVE_INTERVAL_SECONDS * 1000,
      );
      wake = done;
      controller.signal.addEventListener("abort", done, { once: true });
    });
    changed = false;
  }
} finally {
  clearInterval(heartbeat);
  status = "offline";
  phase = null;
  await reportStatus().catch(() => {});
  listener.release();
  await connections.close();
  await pool.end();
}
