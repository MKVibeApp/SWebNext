import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { PostingService, PostingNotSentError } from "../src/posting.js";
import { NntpError } from "../src/nntp.js";
import { PostgresRepository, saveBatch } from "../src/database.js";
import type { Spot } from "../src/types.js";
import { parseComment } from "../src/content-parsing.js";
export async function checkPosting(
  app: FastifyInstance,
  pool: pg.Pool,
  admin: string,
  user: string,
  userId: number,
) {
  const request = (
    method: "GET" | "PUT" | "POST",
    url: string,
    payload?: unknown,
    cookie = user,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie },
      remoteAddress: "127.0.0.212",
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
  const spot: Spot = {
    messageId: "postingfixture@spot.net",
    title: "Posting fixture",
    poster: "Fixture",
    category: 0,
    subcategories: ["z0"],
    size: "100",
    tag: "",
    postedAt: new Date().toISOString(),
    verification: "signature",
  };
  const connection = await pool.connect();
  try {
    await saveBatch(connection, "posting-test", 1, [spot]);
  } finally {
    connection.release();
  }
  const base = `/api/spots/${spot.messageId}`;
  try {
    assert.equal((await app.inject("/api/account/spotnet")).statusCode, 401);
    assert.equal(
      (await request("GET", "/api/account/spotnet")).json().identity,
      null,
    );
    const input = {
      requestId: randomUUID(),
      body: "Good release, thanks!",
      rating: 8,
    };
    assert.equal(
      (await request("POST", `${base}/comments`, input)).statusCode,
      409,
    );
    const identity = await request("PUT", "/api/account/spotnet", {
      name: "Public Alice",
    });
    assert.equal(identity.statusCode, 200);
    assert.ok(identity.json().identity.spotterId);
    assert.equal(
      (await request("GET", "/api/account/spotnet", undefined, admin)).json()
        .identity,
      null,
    );
    assert.equal(
      (
        await request("PUT", "/api/account/spotnet", {
          name: "Public Alice",
          userId: 1,
        })
      ).statusCode,
      400,
    );
    const stored = (
      await pool.query(
        "SELECT encrypted FROM posting_identities WHERE user_id=$1",
        [userId],
      )
    ).rows[0].encrypted;
    assert.ok(!stored.includes("PRIVATE KEY"));
    await request("PUT", "/api/account/spotnet", { name: "Alice Renamed" });
    assert.equal(
      (
        await pool.query(
          "SELECT encrypted FROM posting_identities WHERE user_id=$1",
          [userId],
        )
      ).rows[0].encrypted,
      stored,
    );
    assert.equal(
      (await request("GET", "/api/account/spotnet")).json().identity.spotterId,
      identity.json().identity.spotterId,
    );
    const [one, two] = await Promise.all([
      request("POST", `${base}/comments`, input),
      request("POST", `${base}/comments`, input),
    ]);
    assert.equal(one.statusCode, 200);
    assert.equal(two.statusCode, 200);
    assert.equal(one.json().messageId, two.json().messageId);
    const result = await request("POST", `${base}/comments`, input);
    assert.equal(result.json().status, "accepted");
    assert.equal(
      (await request("POST", `${base}/comments`, { ...input, body: "changed" }))
        .statusCode,
      409,
    );
    assert.equal(
      (
        await request("POST", `${base}/comments`, {
          ...input,
          requestId: randomUUID(),
        })
      ).statusCode,
      429,
    );
    assert.equal(
      (await request("GET", `${base}/submissions`)).json().items.length,
      1,
    );
    assert.equal(
      (await request("GET", `${base}/submissions`, undefined, admin)).json()
        .items.length,
      0,
    );
    const body = (
      await pool.query("SELECT data FROM comment_bodies WHERE message_id=$1", [
        result.json().messageId,
      ])
    ).rows[0].data;
    assert.equal(body.rating, 8);
    assert.equal(body.poster, "Alice Renamed");
    // New service instance proves identities and retry suppression survive restart.
    const secret = (
      await pool.query("SELECT secret FROM installation_secrets WHERE id=1")
    ).rows[0].secret;
    let sends = 0;
    for (const status of ["rejected", "unknown", "failed"] as const) {
      await pool.query(
        "UPDATE posted_comments SET created_at=now()-interval '2 minutes' WHERE user_id=$1",
        [userId],
      );
      const service = new PostingService(pool, secret, async () => {
        sends++;
        if (status === "failed") throw new PostingNotSentError();
        if (status === "rejected") throw new NntpError(440, "POST");
        throw new Error("connection lost");
      });
      const payload = { ...input, requestId: randomUUID() };
      const result = await service.post(userId, spot, payload);
      assert.equal(result.status, status);
      assert.equal(result.nntpCode, status === "rejected" ? 440 : null);
      assert.equal((await service.post(userId, spot, payload)).status, status);
    }
    assert.equal(sends, 3);
    assert.equal(
      (await new PostgresRepository(pool).get(spot.messageId))?.messageId,
      spot.messageId,
    );
  } finally {
    await pool.query(
      "DELETE FROM retrieval_state WHERE group_name='posting-test'",
    );
    await pool.query("DELETE FROM posted_comments WHERE spot_id=$1", [
      spot.messageId,
    ]);
    await pool.query("DELETE FROM comment_headers WHERE spot_id=$1", [
      spot.messageId,
    ]);
    await pool.query("DELETE FROM spots WHERE message_id=$1", [spot.messageId]);
    await pool.query("DELETE FROM posting_identities WHERE user_id=$1", [
      userId,
    ]);
  }
}
export function fakePostingDelivery() {
  const seen = new Set<string>();
  return async (build: (group: string) => string) => {
    const article = build("free.usenet");
    const id = /Message-ID: <([^>]+)>/.exec(article)![1]!;
    assert.ok(!seen.has(id), "must never send one submission twice");
    seen.add(id);
    assert.ok(parseComment(id, article.split("\r\n"), 8));
  };
}
