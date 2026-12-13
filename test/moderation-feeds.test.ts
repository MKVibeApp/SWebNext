import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  parseCentralList,
  feedUrl,
  fetchCentralList,
} from "../src/central-blocklist.js";
import { commentId, publicParts } from "../src/posting.js";
import { reportArticle, spamReportSchema } from "../src/spam-reports.js";
import { posterIdentity, signatureValid } from "../src/spotnet.js";
import { headers } from "../src/content-parsing.js";
import type { Spot } from "../src/types.js";
const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();
const modulus = publicParts(key).modulus;
test("Spotnet Keys XML imports full fingerprints, not short IDs or names", () => {
  const entries = parseCentralList(
    Buffer.from(
      `<Keys><Key Name="Example">${modulus}</Key><Key Name="Duplicate">${modulus}</Key></Keys>`,
    ),
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.posterKey, posterIdentity(modulus).posterKey);
  assert.equal(entries[0]!.spotterId, posterIdentity(modulus).spotterId);
  assert.deepEqual(parseCentralList(Buffer.from("<Keys/>")), []);
  const legacy = Buffer.alloc(48, 7).toString("base64");
  assert.equal(
    parseCentralList(Buffer.from(`<Keys><Key>${legacy}=</Key></Keys>`))[0]!
      .posterKey,
    posterIdentity(legacy).posterKey,
  );
  assert.equal(
    parseCentralList(Buffer.from(`<Keys><Key>${legacy}S</Key></Keys>`))[0]!
      .posterKey,
    posterIdentity(legacy).posterKey,
  );
  for (const xml of [
    "<html>failed</html>",
    "<!DOCTYPE Keys><Keys/>",
    "<Keys><Key>shortId</Key></Keys>",
    "<Keys><Other>entry</Other></Keys>",
    "<Keys>failure</Keys>",
  ])
    assert.throws(() => parseCentralList(Buffer.from(xml)));
  assert.throws(() => parseCentralList(Buffer.alloc(1048577)));
  for (const url of [
    "http://example.org/list.xml",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://169.254.169.254/",
    "https://u:p@example.org/feed",
    "file:///tmp/feed",
    "https://example.org/#fragment",
  ])
    assert.throws(() => feedUrl(url));
  assert.equal(feedUrl("https://example.org/feed.xml").hostname, "example.org");
});
test("Usenet spam reports follow the REPORT subject, reference, hashcash and signature conventions", async () => {
  const id = await commentId("reportfixture@spot.net");
  assert.equal(id.split(".").length, 4);
  assert.ok(
    createHash("sha1").update(`<${id}>`).digest("hex").startsWith("0000"),
  );
  const spot: Spot = {
    messageId: "reportfixture@spot.net",
    title: "Fixture",
    poster: "Original",
    category: 0,
    subcategories: ["z0"],
    size: "1",
    tag: "",
    postedAt: new Date().toISOString(),
    verification: "signature",
  };
  const article = reportArticle({
    id,
    spot,
    reason: "Spam fixture",
    name: "Reporter",
    userKey: key,
    serverKey: key,
    group: "free.willey",
    date: new Date(),
  });
  const h = headers(article.split("\r\n"));
  assert.equal(h.subject![0], "REPORT <reportfixture@spot.net> Fixture");
  assert.equal(h.references![0], "<reportfixture@spot.net>");
  assert.equal(h.newsgroups![0], "free.willey");
  assert.equal(h["x-user-rating"], undefined);
  assert.ok(signatureValid(`<${id}>`, h["x-user-signature"]![0]!, modulus));
  assert.ok(signatureValid(`<${id}>`, h["x-server-signature"]![0]!, modulus));
  assert.ok(article.endsWith("\r\n\r\nSpam fixture"));
  assert.equal(
    spamReportSchema.safeParse({ reason: "😀emoji" }).success,
    false,
  );
  assert.equal(
    spamReportSchema.safeParse({ reason: "x".repeat(2001) }).success,
    false,
  );
});

test("blocklist DNS resolution rejects localhost before opening an HTTP connection", async () => {
  await assert.rejects(
    fetchCentralList("https://localhost/list.xml"),
    /Non-public feed address/,
  );
});
