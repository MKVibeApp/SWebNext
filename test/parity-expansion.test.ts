import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  importClassic,
  exportClassic,
  classicSql,
} from "../src/classic-filters.js";
import { parseOverview, posterIdentity } from "../src/spotnet.js";
import { signedOverview } from "./fixtures.js";
import { routePermission, groupSchema } from "../src/permissions.js";
import { withdrawalArticle } from "../src/spam-reports.js";
import { commentId, publicParts } from "../src/posting.js";
import { headers } from "../src/content-parsing.js";
import { parseNoticeOverview } from "../src/incoming-moderation.js";
import { smtpSchema } from "../src/notification-mail.js";

test("classic XML imports paths and facet ORs without entities, cycles or silent unsupported conditions", () => {
  const xml = `<swebnextfilter><version>1.0</version><filters><filter><id>1</id><title>Films</title><parent>0</parent><tree><item type="include">cat0_z0</item></tree></filter><filter><id>2</id><title>HD</title><parent>1</parent><tree><item type="include">cat0_z0_a9</item><item type="include">cat0_z0_a4</item><item type="strongnot">cat0_z1</item></tree><sort><item><fieldname>stamp</fieldname><direction>DESC</direction></item></sort></filter></filters></swebnextfilter>`;
  const items = importClassic(xml);
  assert.deepEqual(
    importClassic(xml.replaceAll("swebnextfilter", "legacyfilter")),
    items,
  );
  assert.equal(items[1]!.name, "Films / HD");
  const params: unknown[] = [];
  const sql = classicSql(items[1]!.query.classic, (v) => {
    params.push(v);
    return `$${params.length}`;
  });
  assert.match(sql, /&&/);
  assert.match(sql, /NOT/);
  assert.ok(
    params.some(
      (v) => Array.isArray(v) && v.includes("a9") && v.includes("a4"),
    ),
  );
  const round = importClassic(exportClassic(items));
  assert.deepEqual(
    round.map((i) => i.query),
    items.map((i) => i.query),
  );
  for (const bad of [
    xml.replace("<parent>0</parent>", "<parent>2</parent>"),
    xml.replace("cat0_z0_a9", "cat0_z0_a9999"),
    xml.replace("<version>1.0", "<version>2.0"),
    "<!DOCTYPE x>" + xml,
  ]) {
    assert.throws(() => {
      for (const i of importClassic(bad))
        classicSql(i.query.classic, () => "$1");
    });
  }
  assert.throws(() =>
    exportClassic([{ name: "Unrepresentable", query: { genre: "Drama" } }]),
  );
});
test("legacy MIME words preserve signatures and pre-2011 unsigned headers are explicitly labelled", () => {
  const line = signedOverview();
  const parts = line.split("\t");
  parts[1] = `=?ISO-8859-1?B?${Buffer.from(parts[1]!, "latin1").toString("base64")}?=`;
  assert.equal(parseOverview(parts.join("\t"))?.verification, "signature");
  const q = line.split("\t");
  q[1] = "=?ISO-8859-1?Q?Independent_film_caf=E9?=|fixture";
  assert.equal(parseOverview(q.join("\t"))?.verification, "signature");
  const old =
    "1\tOld film|metadata|tag\tPoster <random@11a9b4c0d5.42.10.1200000000.0.0.>\tTue, 01 Jan 2008 00:00:00 GMT\t<old@spot.net>\t\t100\t1";
  assert.equal(parseOverview(old)?.verification, "legacy");
  assert.equal(parseOverview(old)?.title, "Old film");
  assert.equal(parseOverview(old.replace("2008", "2020")), null);
});
test("signed personal key-2 withdrawals remain author notices, never trusted moderators", async () => {
  const userKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  const id = await commentId("withdrawfixture@spot.net");
  const now = new Date();
  const article = withdrawalArticle({
    id,
    spot: {
      messageId: "withdrawfixture@spot.net",
      title: "Example",
      poster: "A",
      category: 0,
      subcategories: ["z0"],
      tag: "",
      size: "1",
      postedAt: now.toISOString(),
      verification: "signature",
    },
    reason: "Author withdrawal",
    name: "Author",
    userKey,
    serverKey: userKey,
    group: "free.pt",
    date: now,
  });
  const h = headers(article.split("\r\n"));
  const line = `1\t${h.subject![0]}\t${h.from![0]}\t${h.date![0]}\t${h["message-id"]![0]}\t\t100\t1`;
  const notice = parseNoticeOverview(line)!;
  assert.equal(notice.authority, "author");
  assert.equal(
    notice.posterKey,
    posterIdentity(publicParts(userKey).modulus).posterKey,
  );
  assert.equal(
    parseNoticeOverview(
      line.replace("withdrawfixture@spot.net", "victim@spot.net"),
    ),
    null,
  );
  assert.equal(parseOverview(line), null);
});
test("permission routing covers direct, bulk, API and publication operations", () => {
  for (const p of [
    "/api/spots/nzb",
    "/api/spots/:messageId/nzb",
    "/api/spots/:messageId/send",
  ])
    assert.equal(routePermission(p, "POST"), "download");
  assert.equal(
    routePermission("/api/spots/:messageId/repost-data", "GET"),
    "publish",
  );
  assert.equal(
    routePermission("/api/spots/:messageId/withdrawal", "POST"),
    "publish",
  );
  assert.equal(
    routePermission("/api/spots/:messageId/comments", "POST"),
    "comment",
  );
  assert.equal(
    routePermission("/api/spots/:messageId/comments", "GET"),
    "browse",
  );
  assert.equal(
    groupSchema.safeParse({ name: "x", permissions: ["admin"] }).success,
    false,
  );
  assert.equal(
    smtpSchema.safeParse({
      enabled: true,
      host: "",
      port: 587,
      secure: false,
      from: "",
      username: "",
    }).success,
    false,
  );
});

test("classic exports preserve duplicate named filters and support numeric units and user-state predicates", () => {
  const c = (value: string) =>
    JSON.stringify({
      path: ["Folder", "Same"],
      tree: [],
      values: [{ fieldname: "poster", operator: "=", booloper: "DEF", value }],
    });
  const round = importClassic(
    exportClassic([
      { name: "Folder / Same", query: { classic: c("Alice") } },
      { name: "Folder / Same", query: { classic: c("Bob") } },
    ]),
  );
  assert.equal(round.filter((i) => i.name === "Folder / Same").length, 2);
  const values: unknown[] = [];
  classicSql(
    JSON.stringify({
      tree: [],
      values: [
        {
          fieldname: "filesize",
          operator: ">=",
          booloper: "AND",
          value: "1.5g",
        },
        { fieldname: "seen", operator: "=", booloper: "AND", value: "" },
        {
          fieldname: "commentcount",
          operator: ">",
          booloper: "AND",
          value: "0",
        },
      ],
    }),
    (v) => {
      values.push(v);
      return `$${values.length + 1}`;
    },
  );
  assert.equal(values[0], "1610612736");
});
