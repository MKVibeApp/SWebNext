import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { RetentionStore } from "../src/retention.js";
import { PostgresRepository, saveBatch } from "../src/database.js";
import { LibraryStore } from "../src/library.js";
import type { Spot } from "../src/types.js";
export async function checkManagement(
  app: FastifyInstance,
  pool: pg.Pool,
  admin: string,
  user: string,
  userId: number,
) {
  const retention = new RetentionStore(pool),
    repo = new PostgresRepository(pool),
    library = new LibraryStore(pool);
  const adminId = (
    await pool.query("SELECT id FROM owner_account WHERE username='new-owner'")
  ).rows[0].id;
  const request = (
    method: "GET" | "POST" | "PUT",
    url: string,
    payload?: unknown,
    cookie = user,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie },
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
  const exists = async (id: string) =>
    Boolean(
      (await pool.query("SELECT 1 FROM spots WHERE message_id=$1", [id]))
        .rowCount,
    );
  try {
    assert.equal((await app.inject("/api/library/statistics")).statusCode, 401);
    assert.equal(
      (await request("GET", "/api/library/statistics?days=10000")).statusCode,
      400,
    );
    assert.equal(
      (await request("GET", "/api/library/statistics?userId=1")).statusCode,
      400,
    );
    for (const method of ["GET", "PUT", "POST"] as const)
      assert.equal(
        (
          await request(
            method,
            method === "POST"
              ? "/api/settings/retention/preview"
              : "/api/settings/retention",
            method === "GET"
              ? undefined
              : { days: 30, preserveFavorites: true },
          )
        ).statusCode,
        403,
      );
    assert.equal(
      (
        await request(
          "PUT",
          "/api/settings/retention",
          { days: -1, preserveFavorites: true },
          admin,
        )
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await request(
          "PUT",
          "/api/settings/retention",
          { days: 1.5, preserveFavorites: true },
          admin,
        )
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await request(
          "PUT",
          "/api/settings/retention",
          { days: 30, preserveFavorites: true, unknown: true },
          admin,
        )
      ).statusCode,
      400,
    );
    const off = await request(
      "GET",
      "/api/settings/retention",
      undefined,
      admin,
    );
    assert.equal(off.statusCode, 200, off.body);
    assert.equal(off.json().settings.days, 0);
    await pool.query(`INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES
   ('manage-recent@test','Recent','Management',0,ARRAY['z0'],'',100,now(),'signature'),
   ('manage-audio@test','Audio','Management',1,ARRAY['z0'],'',200,now(),'signature'),
   ('manage-favorite@test','Favorite','Management',0,ARRAY['z0'],'',300,now()-interval '200 days','signature'),
   ('manage-reported@test','Reported','Management',0,ARRAY['z0'],'',400,now()-interval '200 days','signature'),
   ('manage-moderated@test','Moderated','Management',0,ARRAY['z0'],'',500,now()-interval '200 days','signature'),
   ('manage-delete@test','Delete candidate','Management',0,ARRAY['z0'],'',600,now()-interval '200 days','signature'),
   ('manage-adult@test','Adult','Management',0,ARRAY['z3'],'',700,now(),'signature'),
   ('manage-blocked@test','Blocked','Management Block',0,ARRAY['z0'],'',800,now(),'signature'),
   ('manage-notice@test','DISPOSE id@test - notice','Management',0,ARRAY['z0'],'',900,now(),'signature')`);
    await repo.setSpotState(adminId, "manage-favorite@test", {
      favorite: true,
    });
    await repo.setSpotState(userId, "manage-audio@test", {
      favorite: true,
      read: true,
      downloaded: true,
    });
    await library.report(
      userId,
      "manage-reported@test",
      "Retention test report",
    );
    await pool.query(
      "INSERT INTO moderated_spots(message_id,admin_id) VALUES('manage-moderated@test',$1)",
      [adminId],
    );
    await library.block(userId, "Management Block", true);
    for (const days of [7, 30, 90]) {
      const response = await request(
        "GET",
        `/api/library/statistics?days=${days}`,
      );
      assert.equal(response.statusCode, 200, response.body);
      const stats = response.json();
      assert.equal(
        stats.total,
        (await repo.list({ userId, limit: 1, offset: 0 })).total,
      );
      assert.equal(
        stats.unread,
        (await repo.list({ userId, limit: 1, offset: 0, state: "unread" }))
          .total,
      );
      assert.equal(
        stats.favorites,
        (await repo.list({ userId, limit: 1, offset: 0, state: "favorites" }))
          .total,
      );
      assert.equal(
        stats.downloaded,
        (await repo.list({ userId, limit: 1, offset: 0, state: "downloaded" }))
          .total,
      );
      assert.equal(
        stats.categories.reduce(
          (n: number, c: { count: number }) => n + c.count,
          0,
        ),
        stats.total,
      );
      assert.equal(stats.daily.length, days);
      assert.equal(stats.hours.length, 24);
      assert.equal(stats.weekdays.length, 7);
      assert.equal(
        stats.daily.reduce(
          (n: number, d: { posted: number }) => n + d.posted,
          0,
        ),
        stats.hours.reduce((n: number, h: { count: number }) => n + h.count, 0),
      );
      assert.ok(
        stats.daily.reduce(
          (n: number, d: { indexed: number }) => n + d.indexed,
          0,
        ) >
          stats.daily.reduce(
            (n: number, d: { posted: number }) => n + d.posted,
            0,
          ),
      );
    }
    const personal = (await request("GET", "/api/library/statistics")).json(),
      global = (
        await request("GET", "/api/library/statistics", undefined, admin)
      ).json();
    assert.equal(global.total, personal.total + 1);
    await pool.query(
      `INSERT INTO comment_headers(message_id,spot_id,posted_at) VALUES('manage-comment@test','manage-delete@test',now()),('manage-orphan@test','missing@test',now()-interval '200 days'); INSERT INTO comment_bodies(message_id,data) VALUES('manage-comment@test','{"body":"cached"}'); INSERT INTO spot_details(message_id,data) VALUES('manage-delete@test','{}'); INSERT INTO spot_images(message_id,content_type,data) VALUES('manage-delete@test','image/png','cached'); INSERT INTO spot_nzbs(message_id,data) VALUES('manage-delete@test','cached'); INSERT INTO content_warming(message_id) VALUES('manage-delete@test')`,
    );
    assert.equal(await retention.run(), null);
    assert.equal(await exists("manage-delete@test"), true);
    const preview = await request(
      "POST",
      "/api/settings/retention/preview",
      { days: 30, preserveFavorites: true },
      admin,
    );
    assert.equal(preview.statusCode, 200, preview.body);
    assert.ok(preview.json().spots >= 1);
    assert.equal(preview.json().protectedSpots, 3);
    assert.equal(await exists("manage-delete@test"), true);
    assert.equal(
      (
        await request(
          "PUT",
          "/api/settings/retention",
          { days: 30, preserveFavorites: true },
          admin,
        )
      ).statusCode,
      204,
    );
    assert.deepEqual(await new RetentionStore(pool).get(), {
      days: 30,
      preserveFavorites: true,
    });
    const lock = await pool.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT pg_advisory_xact_lock_shared(734929)");
      assert.equal(await retention.run(), null);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    const removed = await retention.run();
    assert.ok(removed);
    assert.ok(removed.spots <= 500 && removed.comments <= 500);
    assert.equal(await exists("manage-delete@test"), false);
    assert.equal(await exists("manage-favorite@test"), true);
    assert.equal(await exists("manage-reported@test"), true);
    assert.equal(await exists("manage-moderated@test"), true);
    assert.equal(await exists("manage-recent@test"), true);
    for (const table of [
      "spot_details",
      "spot_images",
      "spot_nzbs",
      "content_warming",
    ])
      assert.equal(
        (
          await pool.query(
            `SELECT 1 FROM ${table} WHERE message_id='manage-delete@test'`,
          )
        ).rowCount,
        0,
      );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM comment_bodies WHERE message_id='manage-comment@test'",
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM comment_headers WHERE message_id='manage-orphan@test'",
        )
      ).rowCount,
      0,
    );
    assert.equal(await retention.run(), null);
    const spot: Spot = {
      messageId: "manage-reimport@test",
      title: "Expired",
      poster: "Management",
      category: 0,
      subcategories: ["z0"],
      tag: "",
      size: "1",
      postedAt: new Date(Date.now() - 200 * 86400000).toISOString(),
      verification: "signature",
    };
    const client = await pool.connect();
    try {
      await saveBatch(client, "management-fixture", 10, [spot], null, [
        {
          messageId: "manage-expired-comment@test",
          spotId: spot.messageId,
          postedAt: spot.postedAt,
          rating: 0,
        },
      ]);
    } finally {
      client.release();
    }
    assert.equal(await exists(spot.messageId), false);
    assert.equal(
      (
        await pool.query(
          "SELECT last_article FROM retrieval_state WHERE group_name='management-fixture'",
        )
      ).rows[0].last_article,
      "10",
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM comment_headers WHERE message_id='manage-expired-comment@test'",
        )
      ).rowCount,
      0,
    );
    await retention.save({ days: 30, preserveFavorites: false });
    await retention.run();
    assert.equal(await exists("manage-favorite@test"), false);
    assert.equal(await exists("manage-reported@test"), true);
    await pool.query(
      `INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) SELECT 'manage-batch-'||n||'@test','Batch','Management',0,ARRAY['z0'],'',1,now()-interval '1000 days','signature' FROM generate_series(1,501)n`,
    );
    await retention.save({ days: 30, preserveFavorites: true });
    assert.equal((await retention.run())?.spots, 500);
    assert.equal((await retention.run())?.spots, 1);
    await pool.query(
      `INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES('manage-comment-batch@test','Comments','Management',0,ARRAY['z0'],'',1,now()-interval '200 days','signature'); INSERT INTO comment_headers(message_id,spot_id,posted_at) SELECT 'manage-c-'||n||'@test','manage-comment-batch@test',now() FROM generate_series(1,600)n`,
    );
    await retention.save({ days: 30, preserveFavorites: true });
    assert.deepEqual(await retention.run(), { spots: 0, comments: 500 });
    assert.equal(await exists("manage-comment-batch@test"), true);
    assert.deepEqual(await retention.run(), { spots: 1, comments: 100 });
    await retention.save({ days: 0, preserveFavorites: true });
    const c = await pool.connect();
    try {
      await saveBatch(c, "management-fixture", 11, [spot]);
    } finally {
      c.release();
    }
    assert.equal(await exists(spot.messageId), true);
  } finally {
    await pool.query(
      "DELETE FROM comment_headers WHERE message_id LIKE 'manage-%'",
    );
    await pool.query("DELETE FROM spots WHERE message_id LIKE 'manage-%'");
    await pool.query(
      "DELETE FROM blocked_posters WHERE poster='management block'",
    );
    await pool.query(
      "DELETE FROM retrieval_state WHERE group_name='management-fixture'",
    );
    await pool.query("TRUNCATE retention_settings");
  }
}
