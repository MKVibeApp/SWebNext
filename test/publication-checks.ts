import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import {
  SpotPublications,
  type PublicationInput,
} from "../src/spot-publication.js";
import { PostingService } from "../src/posting.js";
import { NntpError } from "../src/nntp.js";
import { png } from "./content-fixtures.js";
import { nzbXml } from "./nzb-fixtures.js";
export const fixturePublication: PublicationInput = {
  title: "Public domain publication",
  description: "This is a public domain fixture for a publication test.",
  tag: "test",
  website: "",
  category: 0,
  subcategories: ["z0", "a4", "d2"],
  nzb: Buffer.from(nzbXml).toString("base64"),
  image: png.toString("base64"),
};
export async function checkPublications(
  app: FastifyInstance,
  pool: pg.Pool,
  user: string,
  admin: string,
  userId: number,
) {
  let address = 140;
  const request = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    payload?: unknown,
    cookie = user,
  ) =>
    app.inject({
      method,
      url,
      remoteAddress: `127.0.0.${address++}`,
      headers: { cookie },
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
  const secret = (
    await pool.query("SELECT secret FROM installation_secrets WHERE id=1")
  ).rows[0].secret;
  const posting = new PostingService(pool, secret, async () => {});
  try {
    assert.equal((await app.inject("/api/publications")).statusCode, 401);
    assert.equal(
      (await request("POST", "/api/publications", fixturePublication))
        .statusCode,
      409,
    );
    await posting.saveIdentity(userId, "Fixture Publisher");
    assert.equal(
      (
        await request("POST", "/api/publications", {
          ...fixturePublication,
          category: 6,
        })
      ).statusCode,
      400,
    );
    const prepared = await request(
      "POST",
      "/api/publications",
      fixturePublication,
    );
    assert.equal(prepared.statusCode, 200, prepared.body);
    const draft = prepared.json();
    assert.equal(draft.status, "prepared");
    assert.equal(draft.nextPart, 0);
    assert.equal(draft.totalParts, 3);
    assert.equal(draft.size, "10");
    assert.equal(draft.description, fixturePublication.description);
    assert.equal(
      (await request("GET", `/api/publications/${draft.id}`, undefined, admin))
        .statusCode,
      404,
    );
    assert.equal(
      (
        await request(
          "POST",
          `/api/publications/${draft.id}/publish`,
          undefined,
          admin,
        )
      ).statusCode,
      404,
    );
    assert.equal(
      (
        await request(
          "GET",
          `/api/publications/${draft.id}/image`,
          undefined,
          admin,
        )
      ).statusCode,
      404,
    );
    const preview = await request("GET", `/api/publications/${draft.id}/image`);
    assert.equal(preview.statusCode, 200);
    assert.deepEqual(preview.rawPayload, png);
    assert.equal(
      (await request("POST", "/api/publications", fixturePublication))
        .statusCode,
      429,
    );
    assert.ok(
      !prepared.body.includes("PRIVATE KEY") &&
        !prepared.body.includes("article"),
    );
    let attempts = 0;
    const sent: string[] = [];
    const service = new SpotPublications(
      pool,
      posting,
      async () => ({ spot: "free.pt", binary: "alt.binaries.ftd" }),
      async (run) =>
        run(async (article) => {
          attempts++;
          if (attempts === 2) throw new NntpError(441, "POST");
          sent.push(article);
        }),
    );
    let result = await service.publish(userId, draft.id);
    assert.equal(result.status, "rejected");
    assert.equal(result.nntpCode, 441);
    assert.equal(result.nextPart, 1);
    assert.equal(sent.length, 1);
    result = await service.publish(userId, draft.id);
    assert.equal(result.status, "accepted");
    assert.equal(result.nextPart, 3);
    assert.equal(sent.length, 3);
    assert.equal(attempts, 4);
    assert.equal(
      new Set(sent.map((a) => /Message-ID: <([^>]+)>/.exec(a)![1])).size,
      3,
    );
    await service.publish(userId, draft.id);
    assert.equal(attempts, 4);
    assert.equal(
      (
        await pool.query("SELECT plan FROM spot_publications WHERE id=$1", [
          draft.id,
        ])
      ).rows[0].plan,
      null,
    );
    assert.ok(
      (
        await pool.query("SELECT 1 FROM spots WHERE message_id=$1", [
          draft.messageId,
        ])
      ).rowCount,
    );
    await pool.query(
      "UPDATE spot_publications SET created_at=now()-interval '2 minutes' WHERE user_id=$1",
      [userId],
    );
    const uncertain = await service.prepare(userId, fixturePublication);
    let unknownSends = 0;
    const uncertainService = new SpotPublications(
      pool,
      posting,
      async () => ({ spot: "free.pt", binary: "alt.binaries.ftd" }),
      async (run) =>
        run(async () => {
          unknownSends++;
          throw new Error("lost final acknowledgement");
        }),
    );
    assert.equal(
      (await uncertainService.publish(userId, uncertain.id)).status,
      "unknown",
    );
    await uncertainService.publish(userId, uncertain.id);
    assert.equal(unknownSends, 1);
    assert.equal(
      (
        await pool.query("SELECT 1 FROM spots WHERE message_id=$1", [
          uncertain.messageId,
        ])
      ).rowCount,
      0,
    );
    // A crash leaves sending. Stale recovery never retransmits it and releases the draft lock.
    await pool.query(
      "UPDATE spot_publications SET status='sending',updated_at=now()-interval '6 minutes',created_at=now()-interval '2 minutes' WHERE id=$1",
      [uncertain.id],
    );
    assert.equal(
      (await uncertainService.list(userId)).find((p) => p.id === uncertain.id)
        ?.status,
      "unknown",
    );
    const next = await service.prepare(userId, fixturePublication);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM spot_publications WHERE user_id=$1 AND plan IS NOT NULL",
          [userId],
        )
      ).rows[0].count,
      1,
    );
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    let count = 0;
    const concurrent = new SpotPublications(
      pool,
      posting,
      async () => ({ spot: "free.pt", binary: "alt.binaries.ftd" }),
      async (run) =>
        run(async () => {
          count++;
          await wait;
        }),
    );
    const running = concurrent.publish(userId, next.id);
    for (let i = 0; i < 100 && count === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await concurrent.publish(userId, next.id)).status, "sending");
    await assert.rejects(concurrent.discard(userId, next.id));
    release();
    assert.equal((await running).status, "accepted");
    assert.equal(count, 3);
  } finally {
    await pool.query(
      "DELETE FROM spots WHERE message_id IN (SELECT message_id FROM spot_publications WHERE user_id=$1)",
      [userId],
    );
    await pool.query("DELETE FROM spot_publications WHERE user_id=$1", [
      userId,
    ]);
    await pool.query("DELETE FROM posting_identities WHERE user_id=$1", [
      userId,
    ]);
  }
}
