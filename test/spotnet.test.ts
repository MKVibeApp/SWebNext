import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOverview, decodeSpotBase64 } from "../src/spotnet.js";
import { signedOverview } from "./fixtures.js";

const line = signedOverview();
test("parses a signed header without changing Latin-1 bytes before verification", () => {
  const spot = parseOverview(line);
  assert.ok(spot);
  assert.equal(spot.title, "Independent film café");
  assert.equal(spot.verification, "signature");
  assert.equal(spot.size, "4294967296");
  assert.deepEqual(spot.subcategories, ["a4", "d2", "z0"]);
  assert.equal(spot.postedAt, "2023-11-14T22:13:20.000Z");
});
test("invalid key-7 header signature is explicitly marked proof-of-work only", () => {
  const spot = parseOverview(
    line.replace("Independent film café", "Changed title"),
  );
  assert.equal(spot?.verification, "hashcash");
});
test("invalid message ID proof and user signatures are rejected", () => {
  assert.equal(
    parseOverview(line.replace(/<fixture-\d+@spot.net>/, "<invalid@spot.net>")),
    null,
  );
  const parts = line.split("\t");
  parts[2] = parts[2]!.replace(/\.[^.@]+@/, ".AAAA@");
  assert.equal(parseOverview(parts.join("\t")), null);
});
test("invalid sizes, malformed categories and unsupported MIME headers are skipped", () => {
  assert.equal(
    parseOverview(line.replace("4294967296", "9223372036854775808")),
    null,
  );
  assert.equal(parseOverview(line.replace("@17a04", "@97a04")), null);
  assert.equal(
    parseOverview(
      line.replace("Independent film café", "=?unsupported?B?dGVzdA==?="),
    ),
    null,
  );
  assert.equal(parseOverview("1\tgarbage"), null);
});
test("future dates are clamped and Spotnet base64 escapes round trip", () => {
  assert.equal(
    parseOverview(line, new Date("2020-01-01"))?.postedAt,
    "2020-01-01T00:00:00.000Z",
  );
  assert.deepEqual(decodeSpotBase64("-s-p8"), Buffer.from("/+8=", "base64"));
  assert.throws(() => decodeSpotBase64("invalid!"));
});

test("moderation notices are not imported as posts", () => {
  for (const command of ["DISPOSE", "delete", "REMOVE"])
    assert.equal(
      parseOverview(
        signedOverview({ title: `${command} target@spot.net - old title` }),
      ),
      null,
    );
  assert.ok(parseOverview(signedOverview({ title: "Remove the doubt" })));
});

test("sender identities require both a valid header signature and a message-ID signature", async () => {
  const { posterIdentity } = await import("../src/spotnet.js");
  assert.equal(
    posterIdentity(Buffer.from("123456789").toString("base64")).spotterId,
    "Jjn0yw",
  );
  const verified = parseOverview(line)!;
  assert.match(verified.posterKey!, /^[a-f0-9]{64}$/);
  assert.ok(verified.spotterId);
  assert.equal(
    parseOverview(line.replace("Independent film café", "Changed title"))
      ?.posterKey,
    undefined,
  );
  const parts = line.split("\t");
  parts[2] = parts[2]!.replace(/\.[^.@]+@/, "@");
  assert.equal(parseOverview(parts.join("\t"))?.posterKey, undefined);
  const other = parseOverview(signedOverview())!;
  assert.notEqual(verified.posterKey, other.posterKey);
});
