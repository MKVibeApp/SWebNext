import { SpamReports } from "./spam-reports.js";
import type { WorkerConfig } from "./config.js";
import { SpotPublications } from "./spot-publication.js";
import { PostingService, PostingNotSentError } from "./posting.js";
import { NntpClient } from "./nntp.js";
import { MetadataLookup, MetadataSettings } from "./metadata.js";
import { DownloadClient } from "./download-client.js";
import { Installation, databaseUrl } from "./installation.js";
import { ApiKeys } from "./api-keys.js";
import { NewznabSearch } from "./newznab.js";
import { PostConnections } from "./post-connections.js";
import { CacheSettingsStore } from "./cache-settings.js";
import { NntpSettingsStore } from "./nntp-settings.js";
import { resolve } from "node:path";
import { webConfigSchema, oidcSettings } from "./config.js";
import { ContentService } from "./content.js";
import { createPool, migrate, PostgresRepository } from "./database.js";
import { buildApp } from "./app.js";

const pool = createPool(databaseUrl());
pool.on("error", () => console.error("Idle database connection failed"));
try {
  await migrate(pool);
  const installation = new Installation(pool);
  const secret = await installation.secret();
  const config = webConfigSchema.parse({
    oidc: oidcSettings(process.env),
    DATABASE_URL: databaseUrl(),
    ADMIN_USERNAME: "database-owner",
    ADMIN_PASSWORD: "unused-database-authentication",
    SESSION_SECRET: secret,
  });
  const workerConfig = await installation.workerConfig();
  const nntpSettings = new NntpSettingsStore(pool, workerConfig, secret);
  const cacheSettings = new CacheSettingsStore(pool);
  const connections = new PostConnections(config.DATABASE_URL, cacheSettings);
  const content = new ContentService(
    pool,
    workerConfig,
    () => nntpSettings.effective(),
    () => connections.acquire(),
  );
  async function withPostingConnection(
    run: (client: NntpClient, config: WorkerConfig) => Promise<void>,
  ) {
    let client: NntpClient | undefined,
      release: (() => Promise<void>) | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    try {
      const cfg = await nntpSettings.effective();
      if (!cfg.NNTP_HOST) throw new PostingNotSentError();
      release = await connections.acquire();
      client = new NntpClient({
        host: cfg.NNTP_HOST,
        port: cfg.NNTP_PORT,
        tls: cfg.NNTP_TLS,
        starttls: cfg.NNTP_STARTTLS,
        username: cfg.NNTP_USERNAME,
        password: cfg.NNTP_PASSWORD,
      });
      timer = setTimeout(() => client?.close(), 90000);
      await client.authenticate(cfg.NNTP_USERNAME, cfg.NNTP_PASSWORD);
      connected = true;
      await run(client, cfg);
    } catch (e) {
      if (!connected) throw new PostingNotSentError();
      throw e;
    } finally {
      clearTimeout(timer);
      client?.close();
      await release?.();
    }
  }
  const posting = new PostingService(pool, secret, (build) =>
    withPostingConnection((client, cfg) =>
      client.post(build(cfg.NNTP_COMMENT_GROUP)),
    ),
  );
  const app = await buildApp(
    new PostgresRepository(pool),
    config,
    resolve("public"),
    true,
    content,
    nntpSettings,
    cacheSettings,
    {
      metadata: new MetadataLookup(new MetadataSettings(pool, secret)),
      keys: new ApiKeys(pool),
      recordDownload: (userId, id) =>
        new PostgresRepository(pool).setSpotState(userId, id, {
          downloaded: true,
        }),
      repository: new NewznabSearch(pool),
      content,
      resolvePublicUrl: async () => (await installation.general()).publicUrl,
    },
    installation,
    new DownloadClient(pool, secret),
    new MetadataSettings(pool, secret),
    posting,
    new SpotPublications(
      pool,
      posting,
      async () => {
        const cfg = await nntpSettings.effective();
        return { spot: cfg.NNTP_GROUP, binary: cfg.NNTP_BINARY_GROUP };
      },
      (run) =>
        withPostingConnection((client) =>
          run((article) => client.post(article)),
        ),
    ),
    new SpamReports(
      pool,
      posting,
      async () => (await nntpSettings.effective()).NNTP_REPORT_GROUP,
      (article) => withPostingConnection((client) => client.post(article)),
    ),
    new SpamReports(
      pool,
      posting,
      async () => (await nntpSettings.effective()).NNTP_GROUP,
      (article) => withPostingConnection((client) => client.post(article)),
      "withdrawal",
    ),
  );
  app.addHook("onClose", async () => {
    content.close();
    await connections.close();
    await pool.end();
  });
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => {
      void app.close();
    });
  await app.listen({ host: "0.0.0.0", port: config.PORT });
} catch (error) {
  await pool.end();
  throw error;
}
