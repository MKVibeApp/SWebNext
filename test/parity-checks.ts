import { SpotPublications } from "../src/spot-publication.js";
import { fixturePublication } from "./publication-checks.js";
import { ApiKeys } from "../src/api-keys.js";
import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { Installation } from "../src/installation.js";
import { NotificationMail } from "../src/notification-mail.js";
import { PostingService, publicParts } from "../src/posting.js";
import { SpamReports } from "../src/spam-reports.js";
import { posterIdentity } from "../src/spotnet.js";
import { PostgresRepository, saveBatch } from "../src/database.js";
import { CentralBlocklist } from "../src/central-blocklist.js";
import { NewznabSearch } from "../src/newznab.js";
import { importClassic } from "../src/classic-filters.js";
import { spotQuerySchema } from "../src/search-query.js";
export async function checkParity(
  app: FastifyInstance,
  pool: pg.Pool,
  user: string,
  admin: string,
  userId: number,
) {
  const installation = new Installation(pool),
    repo = new PostgresRepository(pool),
    search = new NewznabSearch(pool),
    secret = await installation.secret();
  let address = 1;
  const request = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    payload?: unknown,
    cookie = user,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie },
      remoteAddress: `127.0.3.${address++}`,
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
  const posting = new PostingService(pool, secret, async () => {});
  const id = "parity-expansion@spot.net";
  let groupId: number | undefined, filterId: number | undefined;
  try {
    await posting.saveIdentity(userId, "Parity Author");
    const identity = await posting.signingIdentity(userId);
    const key = posterIdentity(publicParts(identity.userKey).modulus);
    const spot = {
      messageId: id,
      title: "Parity unique title",
      poster: "Parity Author",
      category: 0,
      subcategories: ["z0", "a9", "d2"],
      tag: "",
      size: "1234",
      postedAt: new Date().toISOString(),
      verification: "signature" as const,
      ...key,
    };
    const c = await pool.connect();
    try {
      await saveBatch(c, "parity-fixture", 1, [spot]);
    } finally {
      c.release();
    }
    const imported = importClassic(
      '<swebnextfilter><version>1.0</version><filters><filter><id>1</id><title>Parity</title><parent>0</parent><tree><item type="include">cat0_z0_a9</item><item type="include">cat0_z0_a4</item></tree><values><item><fieldname>title</fieldname><operator>=</operator><booloper>AND</booloper><value>Parity unique</value></item></values></filter></filters></swebnextfilter>',
    )[0]!;
    const parsed = spotQuerySchema.parse(imported.query);
    assert.equal(
      (await repo.list({ ...parsed, userId })).items[0]?.messageId,
      id,
    );
    const importedRoute = await request(
      "POST",
      "/api/library/filters/import.xml",
      { xml: "<!DOCTYPE x><bad/>" },
    );
    assert.equal(importedRoute.statusCode, 400);
    filterId = (
      await installation.library.saveFilter(userId, "Parity alert", {
        q: "Parity unique",
      })
    ).id;
    await installation.notifications.enable(userId, filterId!, true);
    await pool.query(
      "UPDATE saved_filters SET checked_at=now()-interval '2 minutes' WHERE id=$1",
      [filterId],
    );
    await installation.notifications.run();
    assert.equal(
      (await installation.notifications.list(userId)).items.filter(
        (i) => i.name === "Parity alert",
      ).length,
      1,
    );
    await installation.notifications.run();
    assert.equal(
      (await installation.notifications.list(userId)).items.filter(
        (i) => i.name === "Parity alert",
      ).length,
      1,
    );
    const notices = await installation.notifications.list(userId);
    await installation.notifications.read(userId, Number(notices.items[0].id));
    assert.equal((await installation.notifications.list(userId)).unread, 0);
    const before = (
      await request("GET", "/api/settings/appearance", undefined, admin)
    ).json();
    assert.equal(
      (
        await request("PUT", "/api/settings/appearance", {
          css: ".custom { color: red }",
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (await request("GET", "/api/settings/appearance")).json().css,
      ".custom { color: red }",
    );
    assert.deepEqual(
      (
        await request("GET", "/api/settings/appearance", undefined, admin)
      ).json(),
      before,
    );
    assert.equal(
      (
        await request("POST", "/api/settings/groups", {
          name: "No rights",
          permissions: [],
        })
      ).statusCode,
      403,
    );
    const group = await request(
      "POST",
      "/api/settings/groups",
      { name: "No rights", permissions: [] },
      admin,
    );
    assert.equal(group.statusCode, 200, group.body);
    groupId = group.json().id;
    assert.equal(
      (
        await request(
          "PUT",
          "/api/settings/group-member",
          { userId, groupId },
          admin,
        )
      ).statusCode,
      204,
    );
    for (const [method, url, payload] of [
      ["GET", "/api/spots"],
      ["GET", `/api/spots/${id}/nzb`],
      ["POST", `/api/spots/${id}/send`, {}],
      ["GET", "/api/download-client/queue"],
      ["POST", `/api/spots/${id}/comments`, {}],
      ["GET", "/api/publications"],
    ] as const) {
      assert.equal((await request(method, url, payload)).statusCode, 403, url);
    }
    assert.equal(await installation.permissions.allowed(userId, "api"), false);
    const keys = new ApiKeys(pool),
      apiKey = await keys.create("permission-fixture", userId);
    const denied = await app.inject(`/api?t=search&apikey=${apiKey.key}`);
    assert.match(denied.body, /code="102"/);
    await keys.revoke(apiKey.id, userId);
    await assert.rejects(installation.permissions.remove(groupId!));
    await installation.permissions.assign(userId, null);
    await installation.permissions.remove(groupId!);
    groupId = undefined;
    const feed = Buffer.from(
      `<Keys><Key>${publicParts(identity.userKey).modulus}</Key></Keys>`,
    );
    const block = new CentralBlocklist(pool, async () => feed),
      allow = new CentralBlocklist(pool, async () => feed, "whitelist");
    await block.save({
      enabled: true,
      url: "https://example.org/blocked.xml",
      intervalHours: 24,
    });
    await block.sync(true);
    assert.equal(await repo.get(id), null);
    await allow.save({
      enabled: true,
      url: "https://example.org/allowed.xml",
      intervalHours: 24,
    });
    await allow.sync(true);
    assert.ok(await repo.get(id));
    await allow.exception(key.posterKey, true);
    assert.equal(await repo.get(id), null);
    await allow.exception(key.posterKey, false);
    assert.ok(await repo.get(id));
    await pool.query(
      "INSERT INTO blocked_identities(user_id,poster_key,spotter_id,poster) VALUES($1,$2,$3,$4)",
      [userId, key.posterKey, key.spotterId, "Parity"],
    );
    assert.equal(
      (await repo.list({ q: "Parity unique", userId, limit: 50, offset: 0 }))
        .total,
      0,
    );
    await pool.query(
      "DELETE FROM blocked_identities WHERE user_id=$1 AND poster_key=$2",
      [userId, key.posterKey],
    );
    await installation.metadata.save(id, userId, {
      family: "movie",
      ids: { imdbid: "tt1234567" },
    });
    assert.equal(
      (
        await search.search(
          { t: "movie", o: "xml", imdbid: "1234567", limit: 50, offset: 0 },
          userId,
        )
      ).items[0]?.messageId,
      id,
    );
    assert.equal(
      (
        await search.search(
          {
            t: "movie",
            o: "xml",
            imdbid: "9999999",
            resolvedTitles: ["Parity unique title"],
            limit: 50,
            offset: 0,
          },
          userId,
        )
      ).total,
      0,
    );
    assert.equal(
      (
        await request("PUT", `/api/spots/${id}/external-ids`, {
          family: "movie",
          ids: { imdbid: "1234567" },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (await request("GET", `/api/spots/${id}/ownership`)).json().owned,
      true,
    );
    const publications = new SpotPublications(
      pool,
      posting,
      async () => ({ spot: "free.pt", binary: "alt.binaries.ftd" }),
      async () => {},
    );
    await assert.rejects(
      publications.prepare(userId, {
        ...fixturePublication,
        previousId: "not-owned@spot.net",
      }),
    );
    const replacement = await publications.prepare(userId, {
      ...fixturePublication,
      previousId: id,
    });
    assert.equal(replacement.status, "prepared");
    await pool.query("DELETE FROM spot_publications WHERE id=$1", [
      replacement.id,
    ]);
    let sent = 0;
    const withdrawals = new SpamReports(
      pool,
      posting,
      async () => "free.pt",
      async () => {
        sent++;
      },
      "withdrawal",
    );
    await assert.rejects(
      withdrawals.post(
        userId,
        { ...spot, posterKey: "wrong" },
        { reason: "Author withdrawal" },
      ),
    );
    assert.equal(sent, 0);
    const withdrawal = await withdrawals.post(userId, spot, {
      reason: "Author withdrawal",
    });
    assert.equal(withdrawal?.status, "accepted");
    await withdrawals.post(userId, spot, { reason: "Author withdrawal" });
    assert.equal(sent, 1);
    let mails = 0;
    const mail = new NotificationMail(pool, secret, async () => {
      mails++;
    });
    await mail.save({
      enabled: true,
      host: "smtp.example.org",
      port: 587,
      secure: false,
      username: "fixture",
      password: "secret-test-mail",
      from: "indexer@example.org",
    });
    assert.ok(
      !(
        await pool.query("SELECT encrypted FROM smtp_settings")
      ).rows[0].encrypted.includes("secret-test-mail"),
    );
    assert.equal((await mail.settings()).passwordSet, true);
    await mail.savePreference(userId, {
      enabled: true,
      email: "reader@example.org",
    });
    await pool.query(
      "UPDATE filter_notifications SET mail_state='pending' WHERE user_id=$1",
      [userId],
    );
    await mail.deliver();
    await mail.deliver();
    assert.equal(mails, 1);
    assert.equal((await request("GET", "/api/settings/smtp")).statusCode, 403);
  } finally {
    await pool.query(
      "UPDATE owner_account SET security_group=NULL,custom_css='' WHERE id=$1",
      [userId],
    );
    if (groupId)
      await pool.query("DELETE FROM security_groups WHERE id=$1", [groupId]);
    if (filterId)
      await pool.query("DELETE FROM saved_filters WHERE id=$1", [filterId]);
    for (const table of [
      "central_whitelist_exceptions",
      "central_whitelist",
      "central_whitelist_settings",
      "central_blocklist_exceptions",
      "central_blocklist",
      "central_blocklist_settings",
      "smtp_settings",
    ])
      await pool.query(`DELETE FROM ${table}`);
    await pool.query("DELETE FROM notification_email WHERE user_id=$1", [
      userId,
    ]);
    await pool.query("DELETE FROM spot_withdrawals WHERE user_id=$1", [userId]);
    await pool.query("DELETE FROM spots WHERE message_id=$1", [id]);
    await pool.query("DELETE FROM posting_identities WHERE user_id=$1", [
      userId,
    ]);
    await pool.query(
      "DELETE FROM retrieval_state WHERE group_name='parity-fixture'",
    );
  }
}
