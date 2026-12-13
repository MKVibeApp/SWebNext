import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDetails,
  parseComment,
  parseCommentOverview,
  decodeBinary,
  headers,
} from "../src/content-parsing.js";
import {
  detailHeaders,
  commentArticle,
  fixtureId,
  commentId,
  binaryLines,
  png,
} from "./content-fixtures.js";
import {
  publicAddress,
  imageUrl,
  fetchRemoteImage,
} from "../src/remote-image.js";

test("full spot headers decode XML, UTF-8, images, references and a valid signature", () => {
  const result = parseDetails(fixtureId, detailHeaders());
  assert.equal(result.title, "Film & café");
  assert.equal(result.description, "A description with café & details.");
  assert.equal(result.verified, true);
  assert.deepEqual(result.image.segments, ["image-fixture@spot.net"]);
  assert.deepEqual(result.previousMessageIds, ["previous@spot.net"]);
  assert.equal(parseDetails("other@spot.net", detailHeaders()).verified, false);
  assert.throws(
    () => parseDetails(fixtureId, detailHeaders("<!DOCTYPE bad><Spotnet/>")),
    /XML/,
  );
  assert.throws(
    () =>
      parseDetails(
        fixtureId,
        detailHeaders(
          "<Spotnet><Posting><Image><Segment>bad\r\nID</Segment></Image></Posting></Spotnet>",
        ),
      ),
    /segments/,
  );
});
test("comment signature is checked on original bytes before display conversion or truncation", () => {
  const article = commentArticle();
  const parsed = parseComment(commentId, article, 8);
  assert.equal(parsed?.poster, "José");
  assert.equal(parsed?.body, "A comment with café.");
  assert.equal(parsed?.rating, 8);
  assert.equal(
    parseComment(commentId, [...article.slice(0, -1), "tampered"], 8),
    null,
  );
  assert.equal(
    parseComment(commentId, commentArticle("a".repeat(15000)), 0)?.body.length,
    10240,
  );
  const header = parseCommentOverview(
    `1\tcomment\tposter\tTue, 14 Nov 2023 22:13:20 +0000\t<${commentId}>\tignored\t10\t1`,
  );
  assert.equal(header?.spotId, fixtureId);
  assert.equal(header?.rating, 8);
});
test("image escaping round trips bytes and unfolded headers keep all XML chunks", () => {
  assert.deepEqual(decodeBinary(binaryLines()), png);
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  assert.deepEqual(decodeBinary(binaryLines(all)), all);
  const parsed = headers([
    "X-XML: <Spotnet>",
    "X-XML: <Posting>",
    " </Posting></Spotnet>",
    "constructor: harmless",
  ]);
  assert.equal(
    parsed["x-xml"]?.join(""),
    "<Spotnet><Posting></Posting></Spotnet>",
  );
  assert.deepEqual(parsed.constructor, ["harmless"]);
});
test("remote images reject private addresses, unsafe protocols and embedded credentials", async () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
  ])
    assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress("8.8.8.8"), true);
  for (const url of [
    "file:///etc/passwd",
    "http://127.0.0.1/image",
    "http://[::1]/image",
    "http://user:pass@example.org/image",
  ])
    assert.throws(() => imageUrl(url));
  await assert.rejects(fetchRemoteImage("http://localhost/image"), /Private/);
});
