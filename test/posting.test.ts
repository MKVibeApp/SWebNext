import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  commentArticle,
  commentId,
  commentSchema,
  identitySchema,
} from "../src/posting.js";
import { parseComment, parseCommentOverview } from "../src/content-parsing.js";
import { NntpClient, NntpError } from "../src/nntp.js";
import { fakeNntp } from "./fixtures.js";

const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();
const date = new Date("2026-11-08T10:00:00Z");
test("posted comments carry classic rating IDs, hashcash and body-bound signatures", async () => {
  for (const rating of [0, 1, 10]) {
    const id = await commentId("original@spot.net", rating);
    assert.ok(
      createHash("sha1").update(`<${id}>`).digest("hex").startsWith("0000"),
    );
    const input = {
      id,
      spotId: "original@spot.net",
      title: "Example",
      body: "Merci, café!\r\n.\r\n[img=vlag]",
      rating,
      name: "Public User",
      userKey: pem,
      serverKey: pem,
      group: "free.usenet",
      date,
    };
    const article = commentArticle(input);
    const header = parseCommentOverview(
      `1\tRe: Example\tPublic User\t${date.toUTCString()}\t<${id}>`,
    );
    assert.equal(header?.spotId, input.spotId);
    assert.equal(header?.rating, rating);
    const parsed = parseComment(id, article.split("\r\n"), rating);
    assert.equal(parsed?.body, input.body);
    assert.equal(parsed?.poster, input.name);
    assert.equal(parsed?.rating, rating);
    assert.equal(
      parseComment(id, article.replace("Merci", "False").split("\r\n"), rating),
      null,
    );
    assert.equal(
      parseComment(
        id,
        article.replace("From: Public User", "From: Impostor").split("\r\n"),
        rating,
      ),
      null,
    );
    assert.equal(
      parseComment(id.replace(`.${rating}.`, ".9."), article.split("\r\n"), 9),
      null,
    );
  }
});
test("outgoing input refuses injection, invalid scores and lossy Unicode", async () => {
  const valid = {
    requestId: "08f39bcc-d0f4-4d32-a479-b5ce3ad69e8d",
    body: "Très bien",
    rating: 5,
  };
  assert.equal(commentSchema.parse(valid).body, "Très bien");
  for (const body of [
    "x",
    "Hi😀",
    "a\0b",
    "x".repeat(901),
    "a".repeat(10241),
    "a\n".repeat(4000),
  ])
    assert.equal(commentSchema.safeParse({ ...valid, body }).success, false);
  for (const rating of [-1, 11, 1.5])
    assert.equal(commentSchema.safeParse({ ...valid, rating }).success, false);
  for (const name of ["A\r\nBcc: spam", "x<y>", "a@b", "😀", "a"])
    assert.equal(identitySchema.safeParse({ name }).success, false);
  await assert.rejects(commentId("other@invalid.test", 0));
});
test("NNTP POST waits for permission, dot-stuffs the article and requires final acceptance", async () => {
  for (const reply of [240, 441, 0]) {
    const received: string[] = [];
    const server = await fakeNntp((line, socket) => {
      received.push(line);
      if (line === "POST") socket.write("340 send article\r\n");
      else if (line === ".") {
        if (reply) socket.write(`${reply} final\r\n`);
        else socket.destroy();
      }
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
      const pending = client.post("Subject: test\r\n\r\n.\r\n..text");
      if (reply === 240) await pending;
      else await assert.rejects(pending);
      assert.deepEqual(received, [
        "POST",
        "Subject: test",
        "",
        "..",
        "...text",
        ".",
      ]);
    } finally {
      client.close();
      await server.close();
    }
  }
});
test("NNTP rejection sends no body and local validation sends no command", async () => {
  const received: string[] = [];
  const server = await fakeNntp((line, socket) => {
    received.push(line);
    socket.write("440 posting forbidden\r\n");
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
    await assert.rejects(client.post("Subject: bad\n\ninvalid"));
    assert.deepEqual(received, []);
    await assert.rejects(
      client.post("Subject: test\r\n\r\nbody"),
      (e) => e instanceof NntpError && e.code === 440 && e.operation === "POST",
    );
    assert.deepEqual(received, ["POST"]);
  } finally {
    client.close();
    await server.close();
  }
});
