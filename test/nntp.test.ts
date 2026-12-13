import { test } from "node:test";
import assert from "node:assert/strict";
import { NntpClient, NntpError } from "../src/nntp.js";
import { fakeNntp } from "./fixtures.js";

test("PureUsenet's 400 Unrecognized command falls back once and reuses XOVER", async () => {
  const commands: string[] = [];
  const server = await fakeNntp((command, socket) => {
    commands.push(command);
    if (command.startsWith("OVER "))
      socket.write("400 Unrecognized command\r\n");
    else socket.write("224 overview\r\n1\tarticle\r\n.\r\n");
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
    assert.deepEqual(await client.overview(1, 1), ["1\tarticle"]);
    assert.deepEqual(await client.overview(1, 1), ["1\tarticle"]);
    assert.deepEqual(commands, ["OVER 1-1", "XOVER 1-1", "XOVER 1-1"]);
  } finally {
    client.close();
    await server.close();
  }
});

test("other 400 replies fail with command context without attempting fallback", async () => {
  const commands: string[] = [];
  const server = await fakeNntp((command, socket) => {
    commands.push(command);
    socket.write("400 Service temporarily unavailable\r\n");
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
    await assert.rejects(
      client.overview(1, 1),
      (error: unknown) =>
        error instanceof NntpError &&
        error.code === 400 &&
        error.operation === "OVER",
    );
    assert.deepEqual(commands, ["OVER 1-1"]);
  } finally {
    client.close();
    await server.close();
  }
});

test("authentication failure identifies its stage without logging credentials", async () => {
  const server = await fakeNntp((command, socket) =>
    socket.write(
      command.startsWith("AUTHINFO USER")
        ? "381 password required\r\n"
        : "481 authentication rejected\r\n",
    ),
  );
  const client = new NntpClient({
    host: "127.0.0.1",
    port: server.port,
    tls: false,
    username: "",
    password: "",
  });
  try {
    await assert.rejects(
      client.authenticate("private-user", "private-password"),
      (error: unknown) => {
        assert.ok(error instanceof NntpError);
        assert.equal(error.message, "NNTP AUTHINFO PASS failed (481)");
        return true;
      },
    );
  } finally {
    client.close();
    await server.close();
  }
});

test("authenticates, selects a group and falls back to XOVER with fragmented lines", async () => {
  const commands: string[] = [];
  const server = await fakeNntp((command, socket) => {
    commands.push(command);
    if (command === "AUTHINFO USER user")
      socket.write("381 password required\r\n");
    else if (command === "AUTHINFO PASS password")
      socket.write("281 authenticated\r\n");
    else if (command === "GROUP free.pt") socket.write("211 2 1 2 free.pt\r\n");
    else if (command === "OVER 1-2") socket.write("500 unsupported\r\n");
    else if (command === "XOVER 1-2") {
      socket.write("224 overview\r\n1\tfirst\r");
      setTimeout(() => socket.write("\n2\tsecond\r\n.\r\n"), 5);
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
    await client.authenticate("user", "password");
    assert.deepEqual(await client.group("free.pt"), { low: 1, high: 2 });
    assert.deepEqual(await client.overview(1, 2), ["1\tfirst", "2\tsecond"]);
    assert.deepEqual(commands, [
      "AUTHINFO USER user",
      "AUTHINFO PASS password",
      "GROUP free.pt",
      "OVER 1-2",
      "XOVER 1-2",
    ]);
  } finally {
    client.close();
    await server.close();
  }
});
test("a missing range is empty, and commands cannot inject another NNTP command", async () => {
  const server = await fakeNntp((_command, socket) =>
    socket.write("423 no articles\r\n"),
  );
  const client = new NntpClient({
    host: "127.0.0.1",
    port: server.port,
    tls: false,
    username: "",
    password: "",
  });
  try {
    await client.authenticate("", "");
    assert.deepEqual(await client.overview(1, 2), []);
    await assert.rejects(client.group("free.pt\r\nQUIT"), /Invalid newsgroup/);
  } finally {
    client.close();
    await server.close();
  }
});
test("truncated multiline replies fail rather than accepting a partial batch", async () => {
  const server = await fakeNntp((_command, socket) =>
    socket.end("224 overview\r\n1\tpartial\r\n"),
  );
  const client = new NntpClient({
    host: "127.0.0.1",
    port: server.port,
    tls: false,
    username: "",
    password: "",
  });
  try {
    await client.authenticate("", "");
    await assert.rejects(client.overview(1, 2), /closed/);
  } finally {
    client.close();
    await server.close();
  }
});
test("rejects out-of-range articles and oversized lines", async () => {
  for (const data of ["3\tout of range", "1\t" + "x".repeat(140000)]) {
    const server = await fakeNntp((_command, socket) =>
      socket.write(`224 overview\r\n${data}\r\n.\r\n`),
    );
    const client = new NntpClient({
      host: "127.0.0.1",
      port: server.port,
      tls: false,
      username: "",
      password: "",
    });
    try {
      await client.authenticate("", "");
      await assert.rejects(client.overview(1, 2), /outside|too long/);
    } finally {
      client.close();
      await server.close();
    }
  }
});
