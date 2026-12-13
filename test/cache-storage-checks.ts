import assert from "node:assert/strict";
import type pg from "pg";
import {
  cacheTransaction,
  cacheUsage,
  writeCache,
} from "../src/cache-storage.js";
import { CacheSettingsStore } from "../src/cache-settings.js";
import { DownloadClient } from "../src/download-client.js";
export async function checkCacheStorage(pool: pg.Pool) {
  const settings = new CacheSettingsStore(pool),
    original = await settings.get();
  await settings.save({ ...original, maxSizeMiB: 1 });
  const ids = ["cache-a@test", "cache-b@test", "cache-c@test"];
  for (const id of ids)
    await pool.query(
      "INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES($1,'Cache test','test',0,'{}','',1,now(),'hashcash')",
      [id],
    );
  const sql =
    "INSERT INTO spot_images(message_id,content_type,data) VALUES($1,'image/png',$2) ON CONFLICT(message_id) DO UPDATE SET data=EXCLUDED.data,fetched_at=now()";
  await writeCache(pool, sql, [ids[0], Buffer.alloc(600000)]);
  await pool.query(
    "UPDATE spot_images SET fetched_at=now()-interval '1 day' WHERE message_id=$1",
    [ids[0]],
  );
  await writeCache(pool, sql, [ids[1], Buffer.alloc(600000)]);
  assert.equal(
    (
      await pool.query("SELECT 1 FROM spot_images WHERE message_id=$1", [
        ids[0],
      ])
    ).rowCount,
    0,
  );
  assert.ok((await cacheUsage(pool)) <= 1048576);
  await writeCache(pool, sql, [ids[2], Buffer.alloc(2000000)]);
  assert.equal(
    (
      await pool.query("SELECT 1 FROM spot_images WHERE message_id=$1", [
        ids[1],
      ])
    ).rowCount,
    1,
    "oversized entry does not flush the cache",
  );
  await Promise.all(
    ids.map((id) => writeCache(pool, sql, [id, Buffer.alloc(600000)])),
  );
  assert.ok(
    (await cacheUsage(pool)) <= 1048576,
    "parallel writers stay within budget",
  );
  await settings.save({ ...original, maxSizeMiB: 3 });
  for (const id of ids) await writeCache(pool, sql, [id, Buffer.alloc(600000)]);
  assert.ok((await cacheUsage(pool)) > 1048576);
  await settings.save({ ...original, maxSizeMiB: 1 });
  assert.ok(
    (await cacheUsage(pool)) <= 1048576,
    "saving smaller limit immediately evicts",
  );
  assert.equal(
    (await pool.query("SELECT 1 FROM spots WHERE message_id=ANY($1)", [ids]))
      .rowCount,
    3,
  );
  await assert.rejects(
    cacheTransaction(pool, async (client) => {
      await client.query("DELETE FROM spot_images");
      throw new Error("rollback");
    }),
  );
  assert.ok((await cacheUsage(pool)) > 0);
  await pool.query("DELETE FROM spots WHERE message_id=ANY($1)", [ids]);
  await settings.save(original);
  const client = new DownloadClient(pool, "test-secret");
  await client.save({
    type: "sabnzbd",
    url: "http://localhost:8080",
    username: "",
    secret: "private-key",
    category: "",
    paused: false,
  });
  assert.ok(!JSON.stringify(await client.settings()).includes("private-key"));
  assert.ok(
    !(
      await pool.query("SELECT encrypted FROM download_client_settings")
    ).rows[0].encrypted.includes("private-key"),
  );
  await client.save({
    type: "sabnzbd",
    url: "http://localhost:8080",
    username: "",
    category: "",
    paused: true,
  });
  assert.equal((await client.settings()).secretSet, true);
  await client.save({
    type: "disabled",
    url: "",
    username: "",
    secret: "",
    category: "",
    paused: false,
  });
  assert.equal((await client.settings()).secretSet, false);
  await pool.query("TRUNCATE download_client_settings");
}
