import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import {
  IncomingModeration,
  parseNoticeOverview,
  parseReportOverview,
} from "../src/incoming-moderation.js";
import { saveBatch, PostgresRepository } from "../src/database.js";
import { signedOverview, fakeNntp } from "./fixtures.js";
import { NewznabSearch } from "../src/newznab.js";
import { retrieve } from "../src/retrieve.js";
import { workerConfigSchema } from "../src/config.js";
export async function checkIncoming(
  app: FastifyInstance,
  pool: pg.Pool,
  user: string,
  admin: string,
  userId: number,
) {
  const store = new IncomingModeration(pool),
    repo = new PostgresRepository(pool),
    search = new NewznabSearch(pool);
  const line = signedOverview({
    title: "DISPOSE incoming-target@spot.net - Withdrawn",
  });
  const notice = parseNoticeOverview(line)!;
  const reportLine =
    "1\tREPORT <incoming-target@spot.net> Example\tUnverified reporter\tTue, 14 Nov 2023 22:13:20 +0000\t<incoming-report@spot.net>\t\t100\t1";
  const report = parseReportOverview(reportLine)!;
  const c = await pool.connect();
  try {
    assert.equal(
      (
        await app.inject({
          url: "/api/moderation/incoming",
          headers: { cookie: user },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/moderation/incoming/exception",
          headers: { cookie: user },
          payload: { spotId: notice.spotId, allowed: true },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/moderation/incoming",
          headers: { cookie: admin },
        })
      ).statusCode,
      200,
    );
    await saveBatch(c, "incoming-fixture", 1, [], null, [], [report], [notice]);
    await saveBatch(c, "incoming-fixture", 1, [], null, [], [report], [notice]);
    assert.equal((await store.count(notice.spotId)).count, 1);
    // Notice may arrive before the target: it starts applying when the matching target arrives.
    await saveBatch(c, "incoming-fixture", 2, [
      {
        messageId: notice.spotId,
        title: "Fixture target",
        poster: "Fixture",
        category: 0,
        subcategories: ["z0"],
        tag: "",
        size: "1",
        postedAt: notice.postedAt,
        verification: "signature",
        posterKey: notice.posterKey!,
      },
    ]);
    assert.equal(await repo.get(notice.spotId), null);
    assert.equal(await search.get(notice.spotId, userId), null);
    await store.exception(notice.spotId, true, userId);
    assert.ok(await repo.get(notice.spotId));
    await store.exception(notice.spotId, false, userId);
    assert.equal(await repo.get(notice.spotId), null);
    await pool.query(
      "UPDATE spots SET poster_key='different' WHERE message_id=$1",
      [notice.spotId],
    );
    assert.ok(await repo.get(notice.spotId));
    await pool.query(
      "UPDATE spots SET poster_key=$2,posted_at=$3::timestamptz-interval '6 days' WHERE message_id=$1",
      [notice.spotId, notice.posterKey, notice.postedAt],
    );
    assert.ok(await repo.get(notice.spotId));
    await pool.query(
      "UPDATE spots SET posted_at=$2::timestamptz+interval '1 second' WHERE message_id=$1",
      [notice.spotId, notice.postedAt],
    );
    assert.ok(await repo.get(notice.spotId));
    // Trusted moderator notices apply regardless of author, but local hide still wins an exception.
    await pool.query(
      "UPDATE incoming_notices SET authority='moderator' WHERE message_id=$1",
      [notice.messageId],
    );
    assert.equal(await repo.get(notice.spotId), null);
    await store.exception(notice.spotId, true, userId);
    await pool.query(
      "INSERT INTO moderated_spots(message_id,admin_id) VALUES($1,$2)",
      [notice.spotId, userId],
    );
    assert.equal(await repo.get(notice.spotId), null);
    const server = await fakeNntp((cmd, s) => {
      if (cmd.startsWith("GROUP ")) s.write("211 1 1 1 free.willey\r\n");
      else if (cmd.startsWith("OVER ") || cmd.startsWith("XOVER "))
        s.write(`224 overview\r\n${reportLine}\r\n.\r\n`);
      else s.write("500 unsupported\r\n");
    });
    try {
      const cfg = workerConfigSchema.parse({
        DATABASE_URL: "postgres://unused/test",
        NNTP_HOST: "127.0.0.1",
        NNTP_PORT: server.port,
        NNTP_TLS: "false",
        NNTP_REPORT_GROUP: "free.willey",
      });
      await retrieve(
        pool,
        cfg,
        new AbortController().signal,
        () => {},
        "reports",
      );
      assert.equal((await store.count(notice.spotId)).count, 1);
      assert.equal(
        (
          await pool.query(
            "SELECT last_article FROM retrieval_state WHERE group_name=$1",
            [`127.0.0.1:${server.port}/free.willey`],
          )
        ).rows[0]?.last_article,
        "1",
      );
      await pool.query("DELETE FROM retrieval_state WHERE group_name=$1", [
        `127.0.0.1:${server.port}/free.willey`,
      ]);
    } finally {
      await server.close();
    }
  } finally {
    c.release();
    await pool.query("DELETE FROM incoming_reports WHERE message_id=$1", [
      report.messageId,
    ]);
    await pool.query("DELETE FROM incoming_notices WHERE message_id=$1", [
      notice.messageId,
    ]);
    await pool.query("DELETE FROM notice_exceptions WHERE spot_id=$1", [
      notice.spotId,
    ]);
    await pool.query("DELETE FROM spots WHERE message_id=$1", [notice.spotId]);
    await pool.query(
      "DELETE FROM retrieval_state WHERE group_name='incoming-fixture'",
    );
  }
}
