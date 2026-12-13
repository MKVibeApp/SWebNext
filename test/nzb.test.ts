import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  unpackNzb,
  MAX_NZB_BYTES,
  mergeNzbs,
  validateNzb,
} from "../src/nzb.js";
import { nzbXml } from "./nzb-fixtures.js";
test("NZB decompression validates files and blocks malformed XML, entities and oversized output", async () => {
  assert.equal((await unpackNzb(deflateRawSync(nzbXml))).toString(), nzbXml);
  for (const version of ["0.9", "1.0", "1.1"]) {
    const dtd = nzbXml.replace(
      "?><nzb",
      `?><!DOCTYPE nzb PUBLIC "-//newzBin//DTD NZB ${version}//EN" "http://www.newzbin.com/DTD/nzb/nzb-${version}.dtd"><nzb`,
    );
    assert.equal((await unpackNzb(deflateRawSync(dtd))).toString(), nzbXml);
  }
  for (const value of [
    "<error>Unavailable</error>",
    "<nzb/>",
    "<nzb><file/></nzb>",
    '<!DOCTYPE nzb [<!ENTITY x SYSTEM "file:///etc/passwd">]><nzb>&x;</nzb>',
    nzbXml.replace('number="1"', 'number="0"'),
    "<nzb><file></nzb>",
  ])
    await assert.rejects(unpackNzb(deflateRawSync(value)));
  await assert.rejects(unpackNzb(Buffer.from("not deflate")));
  await assert.rejects(
    unpackNzb(deflateRawSync(Buffer.alloc(MAX_NZB_BYTES + 1, 65))),
  );
});

test("combined NZBs retain file/segment XML and deduplicate repeated files", () => {
  const a = Buffer.from(nzbXml),
    b = Buffer.from(
      nzbXml
        .replace("file-segment@spot.net", "second&amp;segment@spot.net")
        .replace("Public domain sample", "Sample &amp; other"),
    );
  const merged = mergeNzbs([a, a, b]).toString();
  assert.equal((merged.match(/<file /g) ?? []).length, 2);
  assert.ok(merged.includes("second&amp;segment@spot.net"));
  assert.ok(merged.includes("Sample &amp; other"));
  assert.doesNotThrow(() => validateNzb(Buffer.from(merged)));
  assert.throws(() => mergeNzbs([]));
  assert.throws(() => mergeNzbs([a, Buffer.from("<nzb/>")]));
  assert.throws(() => mergeNzbs([Buffer.alloc(MAX_NZB_BYTES), a]));
});
