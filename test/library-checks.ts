import { categoryTree } from "../src/categories.js";
import { ApiKeys } from "../src/api-keys.js";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { LibraryStore } from "../src/library.js";
import { PostgresRepository } from "../src/database.js";
import { NewznabSearch } from "../src/newznab.js";
export async function checkLibrary(
  app: FastifyInstance,
  pool: pg.Pool,
  admin: string,
  user: string,
  userId: number,
) {
  const store = new LibraryStore(pool),
    repo = new PostgresRepository(pool),
    search = new NewznabSearch(pool);
  const adminId = (
    await pool.query("SELECT id FROM owner_account WHERE username='new-owner'")
  ).rows[0].id;
  const id = "library-test@test";
  await pool.query(
    `INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES($1,'Librarytest sample','Library Poster',0,ARRAY['z0','d7'],'',1234,'2020-01-01','signature')`,
    [id],
  );
  const req = (
    method: "GET" | "POST" | "PUT" | "DELETE",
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
  async function checkUnreadCounts() {
    const response = await req("GET", "/api/library/unread");
    assert.equal(response.statusCode, 200, response.body);
    const counts = response.json();
    assert.equal(
      counts.total,
      (await repo.list({ userId, state: "unread", offset: 0, limit: 1 })).total,
    );
    for (const category of categoryTree) {
      assert.equal(
        counts.categories[category.id] ?? 0,
        (
          await repo.list({
            userId,
            state: "unread",
            category: category.id,
            offset: 0,
            limit: 1,
          })
        ).total,
      );
      for (const type of category.types)
        assert.equal(
          counts.types[`${category.id}:${type.code}`] ?? 0,
          (
            await repo.list({
              userId,
              state: "unread",
              category: category.id,
              subcategories: [type.code],
              offset: 0,
              limit: 1,
            })
          ).total,
          `${category.id}:${type.code}`,
        );
    }
    return counts;
  }
  try {
    assert.equal((await app.inject("/api/library/unread")).statusCode, 401);
    await pool.query(`INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES
      ('unread-adult@test','Adult fixture','Count fixture',0,ARRAY['z0','z3','z3'],'',1,now(),'signature'),
      ('unread-tag@test','Tagged fixture','Count fixture',0,ARRAY['z0'],'adult',1,now(),'signature'),
      ('unread-notice@test','DISPOSE notice@test - fixture','Count fixture',0,ARRAY['z0'],'',1,now(),'signature')`);
    await checkUnreadCounts();
    assert.equal(
      (await store.unreadCounts(userId)).types["0:z3"],
      (
        await repo.list({
          userId,
          category: 0,
          subcategories: ["z3"],
          offset: 0,
          limit: 1,
          state: "unread",
        })
      ).total,
    );
    await pool.query("DELETE FROM spots WHERE message_id=ANY($1)", [
      ["unread-adult@test", "unread-tag@test", "unread-notice@test"],
    ]);
    assert.equal((await app.inject("/api/library/filters")).statusCode, 401);
    assert.equal((await req("GET", "/api/moderation/reports")).statusCode, 403);
    assert.equal((await req("GET", "/api/moderation/log")).statusCode, 403);
    assert.equal(
      (await req("GET", "/api/moderation/log?userId=1", undefined, admin))
        .statusCode,
      400,
    );

    // Import is additive, exact duplicates are skipped, and failure is atomic.
    const bundle = {
      format: "swebnext-filters",
      version: 1,
      items: [
        { name: "Imported", query: { q: "sample", limit: 10, offset: 50 } },
      ],
    };
    assert.equal(
      (await req("POST", "/api/library/filters/import", bundle)).json().added,
      1,
    );
    assert.equal(
      (await req("POST", "/api/library/filters/import", bundle)).json().skipped,
      1,
    );
    const exported = await req("GET", "/api/library/filters/export");
    assert.match(String(exported.headers["content-disposition"]), /attachment/);
    assert.deepEqual(exported.json().items, [
      { name: "Imported", query: { q: "sample" } },
    ]);
    assert.equal(
      (await req("GET", "/api/library/filters/export", undefined, admin)).json()
        .items.length,
      0,
    );
    assert.equal(
      (
        await req("POST", "/api/library/filters/import", {
          ...bundle,
          items: [
            { name: "Partial", query: {} },
            { name: "Bad", query: { userId: adminId } },
          ],
        })
      ).statusCode,
      400,
    );
    assert.equal((await store.filters(userId)).length, 1);
    const many = Array.from({ length: 100 }, (_, i) => ({
      name: `Batch ${i}`,
      query: {},
    }));
    assert.equal(
      (
        await req("POST", "/api/library/filters/import", {
          ...bundle,
          items: many,
        })
      ).statusCode,
      409,
    );
    assert.equal((await store.filters(userId)).length, 1);
    await pool.query("DELETE FROM saved_filters WHERE user_id=$1", [userId]);
    // Full-key blocks survive renames, stay private, and reach every listing.
    assert.equal(
      (await req("POST", "/api/library/identity-blocks", { messageId: id }))
        .statusCode,
      409,
    );
    const key = "a".repeat(64);
    await pool.query(
      "UPDATE spots SET poster_key=$2,spotter_id='short' WHERE message_id=$1",
      [id, key],
    );
    assert.equal(
      (
        await req("POST", "/api/library/identity-blocks", {
          messageId: id,
          posterKey: "b".repeat(64),
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (await req("POST", "/api/library/identity-blocks", { messageId: id }))
        .statusCode,
      204,
    );
    const identityQuery = { q: "Librarytest", userId, limit: 50, offset: 0 };
    assert.equal((await repo.list(identityQuery)).total, 0);
    await pool.query(
      "UPDATE spots SET poster='Renamed sender' WHERE message_id=$1",
      [id],
    );
    assert.equal((await repo.list(identityQuery)).total, 0);
    assert.equal(
      (await repo.list({ ...identityQuery, userId: adminId })).total,
      1,
    );
    assert.equal(await search.get(id, userId), null);
    assert.ok(await search.get(id, adminId));
    assert.equal(
      (
        await search.search(
          { t: "search", o: "xml", q: "Librarytest", limit: 50, offset: 0 },
          userId,
        )
      ).total,
      0,
    );
    assert.equal(
      (await store.statistics(userId, 30)).total,
      (await repo.list({ userId, limit: 1, offset: 0 })).total,
    );
    await checkUnreadCounts();
    assert.equal(
      (
        await req("GET", "/api/library/identity-blocks", undefined, admin)
      ).json().items.length,
      0,
    );
    assert.equal(
      (
        await req(
          "DELETE",
          `/api/library/identity-blocks/${key}`,
          undefined,
          admin,
        )
      ).statusCode,
      204,
    );
    assert.equal((await repo.list(identityQuery)).total, 0);
    await req("DELETE", `/api/library/identity-blocks/${key}`);
    await pool.query(
      "UPDATE spots SET poster='Library Poster',poster_key=NULL,spotter_id=NULL WHERE message_id=$1",
      [id],
    );
    assert.equal((await repo.list(identityQuery)).total, 1);
    const saved = await req("POST", "/api/library/filters", {
      name: "Films",
      query: {
        category: "0",
        subcategories: "z0,d7",
        state: "new",
        sort: "size",
        direction: "asc",
      },
    });
    assert.equal(saved.statusCode, 201, saved.body);
    const filterId = saved.json().id;
    assert.equal(
      (await req("GET", "/api/library/filters")).json().items[0].query.state,
      "new",
    );
    assert.equal(
      (await req("GET", "/api/library/filters", undefined, admin)).json().items
        .length,
      0,
    );
    assert.equal(
      (
        await req(
          "DELETE",
          `/api/library/filters/${filterId}`,
          undefined,
          admin,
        )
      ).statusCode,
      404,
    );
    assert.equal(
      (
        await req(
          "PUT",
          `/api/library/filters/${filterId}`,
          { name: "Stolen", query: {} },
          admin,
        )
      ).statusCode,
      404,
    );
    for (const query of [
      { userId: adminId },
      { category: 1, subcategories: "d999" },
      { from: "2026-02-01", until: "2026-01-01" },
      { minSize: "200", maxSize: "1" },
      { sort: "drop table spots" },
    ]) {
      assert.equal(
        (await req("POST", "/api/library/filters", { name: "Invalid", query }))
          .statusCode,
        400,
      );
    }
    assert.equal(
      (
        await req("PUT", `/api/library/filters/${filterId}`, {
          name: "Renamed",
          query: { q: "Librarytest" },
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await new LibraryStore(pool).filters(userId))[0].name,
      "Renamed",
    );
    assert.equal(
      (await req("DELETE", `/api/library/filters/${filterId}`)).statusCode,
      204,
    );
    await store.visit(userId);
    await pool.query(
      "UPDATE library_visits SET last_active=now()-interval '1 hour',new_since=now()-interval '2 hours' WHERE user_id=$1",
      [userId],
    );
    const previous = (
      await pool.query(
        "SELECT last_active FROM library_visits WHERE user_id=$1",
        [userId],
      )
    ).rows[0].last_active;
    const [visit1, visit2] = await Promise.all([
      store.visit(userId),
      store.visit(userId),
    ]);
    assert.equal(new Date(visit1.newSince).getTime(), previous.getTime());
    assert.equal(new Date(visit2.newSince).getTime(), previous.getTime());
    // Old Usenet posting date still counts as new when newly imported.
    const base = { userId, q: "Librarytest", limit: 50, offset: 0 };
    assert.equal((await repo.list({ ...base, state: "new" })).total, 1);
    assert.equal((await repo.list(base)).items[0]!.isNew, true);
    await pool.query(
      "UPDATE spots SET indexed_at=now()-interval '3 hours' WHERE message_id=$1",
      [id],
    );
    assert.equal((await repo.list({ ...base, state: "new" })).total, 0);
    assert.equal(
      (await req("POST", "/api/library/action", { action: "read-all" }))
        .statusCode,
      204,
    );
    assert.equal((await repo.list({ ...base, state: "unread" })).total, 0);
    await checkUnreadCounts();
    assert.equal(
      (await repo.list({ ...base, userId: adminId, state: "unread" })).total,
      1,
    );
    await repo.setSpotState(userId, id, { read: false });
    assert.equal((await repo.list({ ...base, state: "unread" })).total, 1);
    await checkUnreadCounts();
    await store.action(userId, "read-all");
    assert.equal((await repo.list({ ...base, state: "unread" })).total, 0);
    await checkUnreadCounts();
    await pool.query(
      "UPDATE spots SET indexed_at=now()+interval '1 second' WHERE message_id=$1",
      [id],
    );
    assert.equal((await repo.list({ ...base, state: "unread" })).total, 1);
    await checkUnreadCounts();
    await repo.setSpotState(userId, id, { downloaded: true, favorite: true });
    await repo.setSpotState(adminId, id, { downloaded: true });
    assert.equal(
      (await req("POST", "/api/library/action", { action: "clear-downloads" }))
        .statusCode,
      204,
    );
    assert.equal((await repo.list({ ...base, state: "downloaded" })).total, 0);
    assert.equal((await repo.list({ ...base, state: "favorites" })).total, 1);
    assert.equal(
      (await repo.list({ ...base, userId: adminId, state: "downloaded" }))
        .total,
      1,
    );
    assert.equal(
      (
        await req("PUT", "/api/library/blocks", {
          poster: "LIBRARY POSTER",
          blocked: true,
        })
      ).statusCode,
      204,
    );
    assert.equal((await repo.list(base)).total, 0);
    await checkUnreadCounts();
    const apiKey = await new ApiKeys(pool).create(
      "library filter test",
      userId,
    );
    const apiResponse = await app.inject({
      url: `/api?t=search&q=Librarytest&apikey=${apiKey.key}`,
    });
    assert.equal(apiResponse.statusCode, 200);
    assert.match(apiResponse.body, /total="0"/);
    assert.match(
      (
        await app.inject({
          url: `/api?t=details&id=${encodeURIComponent(id)}&apikey=${apiKey.key}`,
        })
      ).body,
      /code="300"/,
    );
    await new ApiKeys(pool).revoke(apiKey.id, userId);
    assert.equal(await search.get(id, userId), null);
    assert.ok(await search.get(id, adminId));
    assert.equal(
      (
        await search.search(
          { t: "search", o: "xml", q: "Librarytest", limit: 50, offset: 0 },
          userId,
        )
      ).total,
      0,
    );
    assert.equal((await repo.list({ ...base, userId: adminId })).total, 1);
    assert.equal(
      (
        await req("PUT", "/api/library/blocks", {
          poster: "Library Poster",
          blocked: false,
        })
      ).statusCode,
      204,
    );
    assert.equal((await repo.list(base)).total, 1);
    assert.equal(
      (
        await req("POST", `/api/spots/${id}/report`, {
          reason: "Suspected spam",
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (
        await req("POST", `/api/spots/${id}/report`, {
          reason: "Updated reason",
        })
      ).statusCode,
      204,
    );
    const reports = (
      await req("GET", "/api/moderation/reports", undefined, admin)
    ).json().items;
    assert.equal(reports.length, 1);
    assert.equal(reports[0].reason, "Updated reason");
    const reportId = reports[0].id;
    assert.equal(
      (
        await req("PUT", `/api/moderation/reports/${reportId}`, {
          action: "hide",
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await req(
          "PUT",
          `/api/moderation/reports/${reportId}`,
          { action: "hide" },
          admin,
        )
      ).statusCode,
      204,
    );
    assert.equal((await repo.list({ ...base, userId: adminId })).total, 0);
    await checkUnreadCounts();
    for (const suffix of [
      "",
      "/image",
      "/nzb",
      "/details",
      "/comments",
      "/thumbnail",
    ])
      assert.equal(
        (await req("GET", `/api/spots/${id}${suffix}`)).statusCode,
        404,
      );
    assert.equal(await search.get(id), null);
    assert.equal(
      (
        await search.search({
          t: "search",
          o: "xml",
          q: "Librarytest",
          limit: 50,
          offset: 0,
        })
      ).total,
      0,
    );
    assert.equal(
      (
        await req(
          "GET",
          "/api/moderation/reports?status=resolved",
          undefined,
          admin,
        )
      ).json().items[0].hidden,
      true,
    );
    assert.equal(
      (
        await req(
          "PUT",
          `/api/moderation/reports/${reportId}`,
          { action: "restore" },
          admin,
        )
      ).statusCode,
      204,
    );
    assert.equal((await repo.list(base)).total, 1);
    assert.ok(await search.get(id));
    assert.equal(
      (
        await req("POST", `/api/spots/${id}/report`, {
          reason: "Rewrite after moderation",
        })
      ).statusCode,
      409,
    );
    const audit = await req(
      "GET",
      "/api/moderation/log?action=restore",
      undefined,
      admin,
    );
    assert.equal(audit.statusCode, 200);
    assert.ok(
      audit
        .json()
        .items.some(
          (entry: { messageId: string; action: string }) =>
            entry.messageId === id && entry.action === "restore",
        ),
    );
    assert.ok(
      audit
        .json()
        .items.every((entry: { action: string }) => entry.action === "restore"),
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM moderation_log WHERE report_id=$1",
          [reportId],
        )
      ).rows[0].n,
      2,
    );
    assert.equal(
      (
        await req("POST", "/api/library/action", {
          action: "read-all",
          userId: adminId,
        })
      ).statusCode,
      400,
    );
  } finally {
    await pool.query("DELETE FROM spots WHERE message_id=$1", [id]);
    await pool.query("DELETE FROM library_visits WHERE user_id=ANY($1)", [
      [userId, adminId],
    ]);
    await pool.query("DELETE FROM saved_filters WHERE user_id=$1", [userId]);
    await pool.query("DELETE FROM blocked_posters WHERE user_id=$1", [userId]);
  }
}
