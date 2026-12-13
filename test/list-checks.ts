import assert from "node:assert/strict";
import type pg from "pg";
import { PostgresRepository, saveBatch } from "../src/database.js";
import type { Spot } from "../src/types.js";
export async function checkList(pool: pg.Pool) {
  const repository = new PostgresRepository(pool);
  const fixtures: Spot[] = [
    {
      messageId: "list-a@test",
      title: "Listfixture Alpha",
      poster: "Alice",
      category: 0,
      subcategories: ["d7", "z0"],
      tag: "",
      size: "100",
      postedAt: "2025-01-01T00:00:00Z",
      verification: "signature",
    },
    {
      messageId: "list-b@test",
      title: "Listfixture Beta",
      poster: "Bob",
      category: 0,
      subcategories: ["d0", "z0"],
      tag: "",
      size: "9007199254740993",
      postedAt: "2025-01-02T23:59:59Z",
      verification: "signature",
    },
    {
      messageId: "list-c@test",
      title: "Listfixture Gamma",
      poster: "Carol",
      category: 0,
      subcategories: ["d7", "z0"],
      tag: "",
      size: "9007199254740992",
      postedAt: "2025-01-03T00:00:00Z",
      verification: "signature",
    },
    {
      messageId: "list-adult@test",
      title: "Listfixture adult",
      poster: "Alice",
      category: 0,
      subcategories: ["d75", "z3"],
      tag: "",
      size: "500",
      postedAt: "2025-01-04T00:00:00Z",
      verification: "signature",
    },
  ];
  const db = await pool.connect();
  try {
    await saveBatch(db, "list-fixture", 4, fixtures);
  } finally {
    db.release();
  }
  await pool.query(
    "INSERT INTO comment_headers(message_id,spot_id,posted_at) VALUES('list-comment-a@test','list-a@test',now()),('list-comment-b@test','list-a@test',now()),('list-comment-c@test','list-b@test',now())",
  );
  const base = { q: "Listfixture", limit: 50, offset: 0, userId: 1 };
  assert.deepEqual(
    (
      await repository.list({ ...base, sort: "size", direction: "asc" })
    ).items.map((s) => s.messageId),
    ["list-a@test", "list-c@test", "list-b@test"],
  );
  assert.equal(
    (
      await repository.list({
        ...base,
        sort: "comments",
        direction: "desc",
        limit: 1,
      })
    ).items[0]!.messageId,
    "list-a@test",
  );
  assert.equal(
    (
      await repository.list({
        ...base,
        sort: "comments",
        direction: "desc",
        limit: 1,
        offset: 1,
      })
    ).items[0]!.messageId,
    "list-b@test",
  );
  assert.equal((await repository.list({ ...base, poster: "ALICE" })).total, 1);
  assert.equal((await repository.list({ ...base, poster: "%" })).total, 0);
  assert.equal((await repository.list({ ...base, genre: "drama" })).total, 2);
  assert.equal((await repository.list({ ...base, minComments: 2 })).total, 1);
  assert.deepEqual(
    (
      await repository.list({
        ...base,
        from: "2025-01-02",
        until: "2025-01-02",
      })
    ).items.map((s) => s.messageId),
    ["list-b@test"],
  );
  assert.equal(
    (
      await repository.list({
        ...base,
        minSize: "9007199254740993",
        maxSize: "9007199254740993",
      })
    ).total,
    1,
  );
  for (const sort of ["title", "genre", "poster", "date"] as const)
    assert.equal(
      (await repository.list({ ...base, sort, direction: "asc" })).items[0]!
        .messageId,
      sort === "genre" ? "list-b@test" : "list-a@test",
    );
  await repository.setSpotState(1, "list-a@test", {
    favorite: true,
    read: true,
  });
  await repository.setSpotState(1, "list-a@test", { downloaded: true });
  assert.equal(
    (await repository.list({ ...base, state: "favorites" })).total,
    1,
  );
  assert.equal(
    (await repository.list({ ...base, state: "downloaded" })).total,
    1,
  );
  assert.equal((await repository.list({ ...base, state: "unread" })).total, 2);
  assert.equal(
    (await repository.list({ ...base, userId: 999999, state: "favorites" }))
      .total,
    0,
  );
  const favorite = (await repository.list({ ...base, state: "favorites" }))
    .items[0]!;
  assert.equal(favorite.genre, "Drama");
  assert.equal(favorite.commentCount, 2);
  assert.equal(favorite.read, true);
  await pool.query(
    "INSERT INTO worker_status(id,status,phase) VALUES(1,'active','comments') ON CONFLICT(id) DO UPDATE SET status='active',phase='comments',heartbeat=now()",
  );
  assert.equal((await repository.syncStatus()).status, "active");
  assert.equal((await repository.syncStatus()).phase, "comments");
  await pool.query(
    "UPDATE worker_status SET heartbeat=now()-interval '2 minutes'",
  );
  assert.equal((await repository.syncStatus()).status, "offline");
  await pool.query("DELETE FROM spots WHERE message_id=ANY($1)", [
    fixtures.map((s) => s.messageId),
  ]);
  await pool.query(
    "DELETE FROM comment_headers WHERE message_id LIKE 'list-comment-%'",
  );
  await pool.query(
    "DELETE FROM retrieval_state WHERE group_name='list-fixture'",
  );
  await pool.query("DELETE FROM worker_status");
}
