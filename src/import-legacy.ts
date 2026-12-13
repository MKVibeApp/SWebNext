// Explicit one-time upgrade command. Normal startup never reads legacy settings.
// Input is a JSON environment object supplied on stdin, never logged.
import { createPool, migrate } from "./database.js";
import { workerConfigSchema, webConfigSchema } from "./config.js";
import { Installation, hashPassword, generalSchema } from "./installation.js";
import { NntpSettingsStore, encryptNntp } from "./nntp-settings.js";
import { cacheSettingsSchema } from "./cache-settings.js";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const legacy = JSON.parse(input);
const web = webConfigSchema.parse(legacy),
  worker = workerConfigSchema.parse(legacy);
const pool = createPool(web.DATABASE_URL);
try {
  await migrate(pool);
  const installation = new Installation(pool);
  if (await installation.account())
    throw new Error("Installation already migrated");
  const nntp = new NntpSettingsStore(pool, worker, web.SESSION_SECRET);
  const effective = await nntp.effective();
  const hash = await hashPassword(web.ADMIN_PASSWORD);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(734926)");
    await client.query(
      "INSERT INTO installation_secrets(id,secret) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET secret=EXCLUDED.secret",
      [web.SESSION_SECRET],
    );
    await client.query(
      "INSERT INTO general_settings(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
      [
        generalSchema.parse({
          publicUrl: web.PUBLIC_URL ?? "",
          initialArticles: worker.RETRIEVE_INITIAL_ARTICLES,
          retrievalIntervalSeconds: worker.RETRIEVE_INTERVAL_SECONDS,
          retrievalBatchSize: worker.RETRIEVE_BATCH_SIZE,
        }),
      ],
    );
    await client.query(
      "INSERT INTO owner_account(id,username,password_hash) VALUES(1,$1,$2)",
      [web.ADMIN_USERNAME, hash],
    );
    await client.query(
      "INSERT INTO nntp_settings(id,encrypted) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [
        encryptNntp(
          {
            host: effective.NNTP_HOST,
            port: effective.NNTP_PORT,
            tls: effective.NNTP_TLS,
            starttls: effective.NNTP_STARTTLS,
            username: effective.NNTP_USERNAME,
            password: effective.NNTP_PASSWORD,
            group: effective.NNTP_GROUP,
            commentGroup: effective.NNTP_COMMENT_GROUP,
            binaryGroup: "alt.binaries.ftd",
            reportGroup: "free.willey",
          },
          web.SESSION_SECRET,
        ),
      ],
    );
    await client.query(
      "INSERT INTO retrieval_settings(id,since) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [worker.RETRIEVE_SINCE],
    );
    await client.query(
      "INSERT INTO cache_settings(id,data) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [
        cacheSettingsSchema.parse({
          enabled: true,
          pauseSeconds: Number(legacy.CACHE_INTERVAL_SECONDS ?? 60),
          frequencySeconds: 60,
          connections: 1,
          batchSize: Number(legacy.CACHE_BATCH_SIZE ?? 25),
        }),
      ],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  console.log(
    "Legacy configuration migrated. Existing saved settings preserved.",
  );
} finally {
  await pool.end();
}
