import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  binaryParts,
  publicationPlan,
  publicationSchema,
  imageDimensions,
  type PublicationInput,
} from "../src/spot-publication.js";
import { parseDetails, decodeBinary, headers } from "../src/content-parsing.js";
import { parseOverview, signatureValid } from "../src/spotnet.js";
import { unpackNzb } from "../src/nzb.js";
import { publicParts } from "../src/posting.js";
import { nzbXml } from "./nzb-fixtures.js";
import { png } from "./content-fixtures.js";
const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();
const identity = { name: "Publishing User", userKey: key, serverKey: key };
export const publicationInput: PublicationInput = {
  title: "Public domain example",
  description:
    "A description of this public domain example.\nCafé & a <tag> and 日本語.",
  tag: "example",
  website: "https://example.com",
  category: 0,
  subcategories: ["z0", "a4", "d2"],
  nzb: Buffer.from(nzbXml).toString("base64"),
  image: png.toString("base64"),
};
test("full spot round-trips signed headers, XML, categories, image and deflated NZB", async () => {
  const { spot, parts } = await publicationPlan(publicationInput, identity, {
    spot: "free.pt",
    binary: "alt.binaries.ftd",
  });
  assert.equal(parts.length, 3);
  const last = parts.at(-1)!;
  const lines = last.article.split("\r\n"),
    h = headers(lines);
  assert.ok(lines.every((line) => line.length <= 998));
  assert.match(last.article, /\r\n /);
  assert.equal(spot.verification, "signature");
  assert.equal(spot.size, "10");
  assert.equal(spot.tag, "example");
  assert.equal(spot.poster, "Publishing User");
  const overview = `1\t${h.subject![0]}\t${h.from![0]}\t${h.date![0]}\t<${spot.messageId}>\t\t1\t1`;
  assert.equal(parseOverview(overview)?.posterKey, spot.posterKey);
  const details = parseDetails(spot.messageId, lines);
  assert.equal(details.title, publicationInput.title);
  assert.equal(details.verified, true);
  assert.equal(
    details.description,
    publicationInput.description.replaceAll("\n", "[br]"),
  );
  assert.equal(details.website, publicationInput.website);
  assert.ok(
    signatureValid(
      h["x-xml"]!.join(""),
      h["x-xml-signature"]![0]!,
      publicParts(key).modulus,
    ),
  );
  const read = (ids: string[]) =>
    Buffer.concat(
      ids.map((id) => {
        const lines = parts
          .find((p) => p.messageId === id)!
          .article.split("\r\n");
        return decodeBinary(lines.slice(lines.indexOf("") + 1));
      }),
    );
  assert.deepEqual(read(details.image.segments), png);
  assert.equal(
    (await unpackNzb(read(details.nzbSegments!))).toString(),
    nzbXml,
  );
  assert.equal(
    parseOverview(overview.replace(publicationInput.title, "Changed title"))
      ?.verification,
    "hashcash",
  );
});
test("binary attachments preserve every byte including whitespace and split into bounded parts", () => {
  const data = Buffer.concat([
    Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
    Buffer.alloc(100000, 32),
    Buffer.from("\t"),
  ]);
  const parts = binaryParts(data, "alt.binaries.ftd", "Fixture", new Date());
  assert.ok(parts.length > 1);
  const result = Buffer.concat(
    parts.map((part) => {
      assert.ok(part.article.length < 128 * 1024);
      const lines = part.article.split("\r\n");
      assert.ok(lines.every((line) => line.length <= 998));
      return decodeBinary(lines.slice(lines.indexOf("") + 1));
    }),
  );
  assert.deepEqual(result, data);
});
test("publication validation rejects malformed files, incompatible categories and header injection", async () => {
  for (const change of [
    { title: "Valid\r\nInjected" },
    { title: "bad | tag" },
    { subcategories: ["z0", "a4", "a5"] },
    { subcategories: ["z0", "a4", "d75"] },
    { category: 8 },
    { tag: "bad\nline" },
    { website: "javascript:alert(1)" },
  ])
    assert.equal(
      publicationSchema.safeParse({ ...publicationInput, ...change }).success,
      false,
    );
  for (const change of [
    { nzb: Buffer.from("<!ENTITY bad 'x'><nzb/>").toString("base64") },
    { image: Buffer.from("not an image").toString("base64") },
    { image: Buffer.alloc(1024 * 1024 + 1).toString("base64") },
    { nzb: "!!!" },
  ])
    await assert.rejects(
      publicationPlan({ ...publicationInput, ...change }, identity, {
        spot: "free.pt",
        binary: "alt.binaries.ftd",
      }),
    );
  const huge = Buffer.from(png);
  huge.writeUInt32BE(100000, 16);
  await assert.rejects(imageDimensions(huge));
});

test("complete publication travels over NNTP with folded headers and binary dot stuffing intact", async () => {
  const { fakeNntp } = await import("./fixtures.js");
  const { NntpClient } = await import("../src/nntp.js");
  const { parts } = await publicationPlan(publicationInput, identity, {
    spot: "free.pt",
    binary: "alt.binaries.ftd",
  });
  const received: string[] = [];
  let current: string[] | undefined;
  const server = await fakeNntp((line, socket) => {
    if (current) {
      if (line === ".") {
        received.push(current.join("\r\n"));
        current = undefined;
        socket.write("240 accepted\r\n");
      } else current.push(line.startsWith("..") ? line.slice(1) : line);
    } else if (line === "POST") {
      current = [];
      socket.write("340 send article\r\n");
    } else socket.write("500 unexpected\r\n");
  });
  const client = new NntpClient({
    host: "127.0.0.1",
    port: server.port,
    tls: false,
    username: "",
    password: "",
  });
  try {
    await client.authenticate("", "");
    for (const part of parts) await client.post(part.article);
    assert.deepEqual(
      received,
      parts.map((p) => p.article),
    );
  } finally {
    client.close();
    await server.close();
  }
});

test("replacement publications bind the previous spot ID into signed XML", async () => {
  const plan = await publicationPlan(
    { ...publicationInput, previousId: "original@spot.net" },
    identity,
    { spot: "free.pt", binary: "alt.binaries.ftd" },
  );
  assert.deepEqual(
    parseDetails(plan.spot.messageId, plan.parts.at(-1)!.article.split("\r\n"))
      .previousMessageIds,
    ["original@spot.net"],
  );
  assert.equal(
    publicationSchema.safeParse({
      ...publicationInput,
      previousId: "bad\r\nHeader: injected",
    }).success,
    false,
  );
});
