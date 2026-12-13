import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { generateKeyPairSync } from "node:crypto";
import { CentralBlocklist } from "../src/central-blocklist.js";
import { PostingService, publicParts } from "../src/posting.js";
import { SpamReports } from "../src/spam-reports.js";
import { NntpError } from "../src/nntp.js";
import { posterIdentity } from "../src/spotnet.js";
import { PostgresRepository } from "../src/database.js";
import { NewznabSearch } from "../src/newznab.js";
import { LibraryStore } from "../src/library.js";
export async function checkCentralModeration(
  app: FastifyInstance,
  pool: pg.Pool,
  user: string,
  admin: string,
  userId: number,
) {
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
      remoteAddress: "127.0.0.211",
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString(),
    modulus = publicParts(pem).modulus,
    identity = posterIdentity(modulus);
  let feed = Buffer.from(`<Keys><Key Name="Fixture">${modulus}</Key></Keys>`),
    calls = 0;
  const store = new CentralBlocklist(pool, async () => {
    calls++;
    return feed;
  });
  const repo = new PostgresRepository(pool),
    search = new NewznabSearch(pool),
    library = new LibraryStore(pool);
  const id = "centralfixture@spot.net";
  try {
    assert.equal((await app.inject("/api/settings/blocklist")).statusCode, 401);
    for (const [method, url, payload] of [
      ["GET", "/api/settings/blocklist"],
      [
        "PUT",
        "/api/settings/blocklist",
        { enabled: false, url: "", intervalHours: 24 },
      ],
      ["POST", "/api/settings/blocklist/refresh"],
      ["GET", "/api/settings/blocklist/entries"],
      [
        "PUT",
        "/api/settings/blocklist/exception",
        { posterKey: identity.posterKey, allowed: true },
      ],
    ] as const)
      assert.equal((await request(method, url, payload)).statusCode, 403);
    await pool.query(
      "INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification,poster_key,spotter_id) VALUES($1,'centraltestfixture','Fixture',0,ARRAY['z0'],'',10,now(),'signature',$2,$3)",
      [id, identity.posterKey, identity.spotterId],
    );
    assert.ok(await repo.get(id));
    const before = (await library.unreadCounts(userId)).total;
    await store.save({
      enabled: true,
      url: "https://example.org/list.xml",
      intervalHours: 24,
    });
    await store.sync();
    assert.equal(calls, 1);
    await store.sync();
    assert.equal(calls, 1);
    assert.equal((await store.status()).count, 1);
    assert.equal(await repo.get(id), null);
    assert.equal(
      (
        await repo.list({
          q: "centraltestfixture",
          userId,
          limit: 50,
          offset: 0,
        })
      ).total,
      0,
    );
    assert.equal((await library.unreadCounts(userId)).total, before - 1);
    assert.equal(await search.get(id, userId), null);
    feed = Buffer.from("<html>Failed</html>");
    await store.sync(true);
    assert.equal((await store.status()).count, 1);
    assert.ok((await store.status()).error);
    assert.equal(await repo.get(id), null);
    await store.exception(identity.posterKey, true);
    assert.ok(await repo.get(id));
    assert.ok(await search.get(id, userId));
    assert.equal((await library.unreadCounts(userId)).total, before);
    await pool.query(
      "INSERT INTO moderated_spots(message_id,admin_id) VALUES($1,$2)",
      [id, userId],
    );
    assert.equal(await repo.get(id), null);
    await pool.query("DELETE FROM moderated_spots WHERE message_id=$1", [id]);
    await store.exception(identity.posterKey, false);
    assert.equal(await repo.get(id), null);
    await store.save({
      enabled: false,
      url: "https://example.org/list.xml",
      intervalHours: 24,
    });
    assert.ok(await repo.get(id));
    const row = (
      await request("GET", "/api/settings/blocklist/entries", undefined, admin)
    ).json().items[0];
    assert.equal(row.posterKey, identity.posterKey);
    // Changing the source while a request is in flight cannot install the old list.
    await store.save({
      enabled: true,
      url: "https://example.org/old",
      intervalHours: 24,
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const start = new Promise<void>((r) => (started = r));
    const delayed = new CentralBlocklist(pool, async () => {
      started();
      await gate;
      return Buffer.from(`<Keys><Key>${modulus}</Key></Keys>`);
    });
    const sync = delayed.sync(true);
    await start;
    await store.save({
      enabled: true,
      url: "https://example.org/new",
      intervalHours: 24,
    });
    release();
    await sync;
    assert.equal((await store.status()).count, 0);
    await store.save({ enabled: false, url: "", intervalHours: 24 });
    const secret = (
      await pool.query("SELECT secret FROM installation_secrets WHERE id=1")
    ).rows[0].secret;
    const posting = new PostingService(pool, secret, async () => {});
    await posting.saveIdentity(userId, "Reporter");
    let attempts = 0;
    const articles: string[] = [];
    const reports = new SpamReports(
      pool,
      posting,
      async () => "free.willey",
      async (article) => {
        articles.push(article);
        attempts++;
        if (attempts === 1) throw new NntpError(440, "POST");
      },
    );
    const spot = (await repo.get(id))!;
    let result = await reports.post(userId, spot, {
      reason: "Spam test fixture",
    });
    assert.equal(result?.status, "rejected");
    assert.equal(result?.nntpCode, 440);
    await assert.rejects(
      reports.post(userId, spot, { reason: "Changed reason" }),
    );
    await pool.query(
      "UPDATE usenet_reports SET attempted_at=now()-interval '2 minutes' WHERE user_id=$1",
      [userId],
    );
    const originalId = result!.messageId;
    result = await reports.post(userId, spot, { reason: "Spam test fixture" });
    assert.equal(result?.status, "accepted");
    assert.equal(result?.messageId, originalId);
    assert.equal(articles[0], articles[1]);
    await reports.post(userId, spot, { reason: "Spam test fixture" });
    assert.equal(attempts, 2);
    assert.equal(
      (await request("GET", `/api/spots/${id}/usenet-report`)).json().report
        .status,
      "accepted",
    );
    assert.equal(
      (
        await request("GET", `/api/spots/${id}/usenet-report`, undefined, admin)
      ).json().report,
      null,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM comment_headers WHERE spot_id=$1",
          [id],
        )
      ).rows[0].count,
      0,
    );
    // Unknown acknowledgement is never retried, including after a new service instance.
    await pool.query(
      "UPDATE usenet_reports SET status='unknown' WHERE user_id=$1 AND spot_id=$2",
      [userId, id],
    );
    const restarted = new SpamReports(
      pool,
      posting,
      async () => "free.willey",
      async () => {
        throw new Error("must not send");
      },
    );
    assert.equal(
      (await restarted.post(userId, spot, { reason: "Spam test fixture" }))
        ?.status,
      "unknown",
    );
  } finally {
    await pool.query("DELETE FROM usenet_reports WHERE user_id=$1", [userId]);
    await pool.query("DELETE FROM posting_identities WHERE user_id=$1", [
      userId,
    ]);
    await pool.query("DELETE FROM spots WHERE message_id=$1", [id]);
    await pool.query(
      "TRUNCATE central_blocklist,central_blocklist_settings,central_blocklist_exceptions",
    );
  }
}
