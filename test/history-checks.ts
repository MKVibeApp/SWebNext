import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { PostgresRepository } from "../src/database.js";
import { ApiKeys } from "../src/api-keys.js";
export async function checkDownloadHistory(
  app: FastifyInstance,
  pool: pg.Pool,
  admin: string,
  user: string,
  userId: number,
) {
  const repo = new PostgresRepository(pool),
    adminId = (
      await pool.query(
        "SELECT id FROM owner_account WHERE username='new-owner'",
      )
    ).rows[0].id;
  const call = (url: string, cookie = user) =>
    app.inject({ url, headers: { cookie } });
  const endpoint = "/api/library/downloads?q=Historyfixture";
  try {
    await pool.query(`INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) SELECT 'history-'||n||'@test','Historyfixture '||n,'History Poster',0,ARRAY['z0'],'',100,now(),'signature' FROM generate_series(0,53)n;
   INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES
   ('history-adult@test','Historyfixture adult','History Poster',0,ARRAY['z3'],'',100,now(),'signature'),
   ('history-block@test','Historyfixture blocked','History Block',0,ARRAY['z0'],'',100,now(),'signature'),
   ('history-hidden@test','Historyfixture hidden','History Poster',0,ARRAY['z0'],'',100,now(),'signature'),
   ('history-admin@test','Historyfixture admin','History Poster',0,ARRAY['z0'],'',100,now(),'signature'),
   ('history-failed@test','Historyfixture failed','History Poster',0,ARRAY['z0'],'',100,now(),'signature')`);
    const ids = Array.from({ length: 54 }, (_, n) => `history-${n}@test`);
    await repo.setSpotsDownloaded(userId, [
      ...ids,
      "history-adult@test",
      "history-block@test",
      "history-hidden@test",
    ]);
    await repo.setSpotState(adminId, "history-admin@test", {
      downloaded: true,
    });
    await pool.query(
      "INSERT INTO blocked_posters(user_id,poster) VALUES($1,'history block')",
      [userId],
    );
    await pool.query(
      "INSERT INTO moderated_spots(message_id,admin_id) VALUES('history-hidden@test',$1)",
      [adminId],
    );
    await pool.query(
      `UPDATE user_spot_state SET downloaded_at=now()-interval '1 hour'-substring(message_id FROM 'history-([0-9]+)@')::int*interval '1 minute' WHERE user_id=$1 AND message_id=ANY($2)`,
      [userId, ids],
    );
    await pool.query(
      "UPDATE user_spot_state SET downloaded_at=NULL WHERE user_id=$1 AND message_id='history-53@test'",
      [userId],
    );
    assert.equal((await app.inject("/api/library/downloads")).statusCode, 401);
    for (const suffix of [
      "&userId=1",
      "&state=all",
      "&section=anything",
      "&offset=-1",
    ])
      assert.equal((await call(endpoint + suffix)).statusCode, 400);
    const first = await call(endpoint);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().total, 54);
    assert.equal(first.json().items.length, 50);
    assert.equal(first.json().items[0].messageId, "history-0@test");
    const next = (await call(endpoint + "&offset=50")).json();
    assert.equal(next.items.length, 4);
    assert.equal(next.items[3].messageId, "history-53@test");
    assert.equal(next.items[3].downloadedAt, null);
    const adult = (await call(endpoint + "&section=erotica")).json();
    assert.equal(adult.total, 1);
    assert.equal(adult.items[0].messageId, "history-adult@test");
    const other = (await call(endpoint, admin)).json();
    assert.equal(other.total, 1);
    assert.equal(other.items[0].messageId, "history-admin@test");
    const before = (await call(endpoint)).json().items[0].downloadedAt;
    assert.equal((await call("/api/spots/history-0@test/nzb")).statusCode, 200);
    const after = (await call(endpoint)).json().items[0].downloadedAt;
    assert.ok(Date.parse(after) > Date.parse(before));
    await repo.setSpotState(userId, "history-0@test", {
      read: true,
      favorite: true,
    });
    assert.equal((await call(endpoint)).json().items[0].downloadedAt, after);
    assert.equal(
      (await call("/api/spots/history-failed@test/nzb")).statusCode,
      502,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM user_spot_state WHERE user_id=$1 AND message_id='history-failed@test' AND downloaded",
          [userId],
        )
      ).rowCount,
      0,
    );
    const keys = new ApiKeys(pool),
      key = await keys.create("history fixture", userId);
    await repo.setSpotState(userId, "history-1@test", { downloaded: false });
    const api = await app.inject({
      url: `/api?t=get&id=history-1%40test&apikey=${key.key}`,
    });
    assert.equal(api.statusCode, 200, api.body);
    assert.match(api.headers["content-type"]!, /nzb/);
    const apiHistory = (await call(endpoint)).json();
    assert.equal(apiHistory.items[0].messageId, "history-1@test");
    assert.ok(apiHistory.items[0].downloadedAt);
    assert.equal((await call(endpoint, admin)).json().total, 1);
    await keys.revoke(key.id, userId);
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/library/action",
          headers: { cookie: user },
          payload: { action: "clear-downloads" },
        })
      ).statusCode,
      204,
    );
    assert.equal((await call(endpoint)).json().total, 0);
    assert.equal((await call(endpoint + "&section=erotica")).json().total, 0);
    assert.equal((await call(endpoint, admin)).json().total, 1);
    const preserved = (
      await pool.query(
        "SELECT read,favorite,downloaded_at FROM user_spot_state WHERE user_id=$1 AND message_id='history-0@test'",
        [userId],
      )
    ).rows[0];
    assert.equal(preserved.read, true);
    assert.equal(preserved.favorite, true);
    assert.equal(preserved.downloaded_at, null);
  } finally {
    await pool.query("DELETE FROM spots WHERE message_id LIKE 'history-%'");
    await pool.query(
      "DELETE FROM blocked_posters WHERE poster='history block'",
    );
  }
}
