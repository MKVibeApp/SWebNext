import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import tls from "node:tls";
import { readFileSync } from "node:fs";
import { NntpClient, NntpError } from "../src/nntp.js";
import { nntpSettingsSchema } from "../src/nntp-settings.js";
const key = readFileSync(
  new URL("./fixtures/tls/server-key.pem", import.meta.url),
);
const cert = readFileSync(
  new URL("./fixtures/tls/server-cert.pem", import.meta.url),
);
async function server(
  mode: "upgrade" | "refuse" | "inject" | "implicit" = "upgrade",
) {
  const sockets = new Set<net.Socket>(),
    plain: string[] = [],
    encrypted: string[] = [];
  function commands(socket: net.Socket, list: string[], secure: boolean) {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    const data = (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      for (;;) {
        const at = buffer.indexOf("\r\n");
        if (at < 0) return;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        list.push(line);
        if (line === "STARTTLS" && !secure) {
          if (mode === "refuse") {
            socket.write("580 cannot start TLS\r\n");
            return;
          }
          if (mode === "inject") {
            socket.write("382 continue\r\n281 injected authentication\r\n");
            return;
          }
          socket.off("data", data);
          socket.write("382 continue\r\n");
          const secured = new tls.TLSSocket(socket, {
            isServer: true,
            secureContext: tls.createSecureContext({ key, cert }),
          });
          commands(secured, encrypted, true);
          return;
        }
        if (line.startsWith("AUTHINFO USER")) socket.write("381 password\r\n");
        else if (line.startsWith("AUTHINFO PASS"))
          socket.write("281 authenticated\r\n");
        else if (line.startsWith("GROUP"))
          socket.write("211 1 1 1 free.pt\r\n");
        else if (line.startsWith("OVER"))
          socket.write("224 overview\r\n1\tfixture\r\n.\r\n");
        else if (line.startsWith("BODY"))
          socket.write("222 body\r\ncontent\r\n.\r\n");
      }
    };
    socket.on("data", data);
  }
  const listener =
    mode === "implicit"
      ? tls.createServer({ key, cert }, (s) => {
          commands(s, encrypted, true);
          s.write("200 ready\r\n");
        })
      : net.createServer((s) => {
          commands(s, plain, false);
          s.write("200 ready\r\n");
        });
  listener.on("tlsClientError", () => {});
  await new Promise<void>((r) => listener.listen(0, r));
  return {
    port: (listener.address() as net.AddressInfo).port,
    plain,
    encrypted,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => listener.close(() => r()));
    },
  };
}
test("STARTTLS authenticates only after verified TLS and supports group, overview and body retrieval", async () => {
  const s = await server();
  const c = new NntpClient({
    host: "localhost",
    port: s.port,
    tls: false,
    starttls: true,
    ca: cert,
    username: "fixture-user",
    password: "fixture-password",
  });
  try {
    await c.authenticate("fixture-user", "fixture-password");
    assert.deepEqual(await c.group("free.pt"), { low: 1, high: 1 });
    assert.deepEqual(await c.overview(1, 1), ["1\tfixture"]);
    assert.deepEqual(await c.read("test@test", "BODY"), ["content"]);
    assert.deepEqual(s.plain, ["STARTTLS"]);
    assert.deepEqual(s.encrypted.slice(0, 2), [
      "AUTHINFO USER fixture-user",
      "AUTHINFO PASS fixture-password",
    ]);
  } finally {
    c.close();
    await s.close();
  }
});
test("STARTTLS refusal and buffered plaintext injection close the connection without sending credentials", async () => {
  for (const mode of ["refuse", "inject"] as const) {
    const s = await server(mode);
    const c = new NntpClient({
      host: "localhost",
      port: s.port,
      tls: false,
      starttls: true,
      ca: cert,
      username: "secret-user",
      password: "secret-password",
    });
    try {
      await assert.rejects(
        c.authenticate("secret-user", "secret-password"),
        mode === "refuse"
          ? (e: unknown) =>
              e instanceof NntpError &&
              e.code === 580 &&
              e.operation === "STARTTLS"
          : /Unexpected plaintext/,
      );
      assert.deepEqual(s.plain, ["STARTTLS"]);
      assert.deepEqual(s.encrypted, []);
    } finally {
      c.close();
      await s.close();
    }
  }
});
test("STARTTLS rejects an untrusted certificate and a mismatched IP identity", async () => {
  for (const trust of [false, true]) {
    const s = await server();
    const c = new NntpClient({
      host: trust ? "127.0.0.1" : "localhost",
      port: s.port,
      tls: false,
      starttls: true,
      ...(trust ? { ca: cert } : {}),
      username: "secret",
      password: "secret",
    });
    try {
      await assert.rejects(
        c.authenticate("secret", "secret"),
        trust ? /IP|Hostname|altnames/i : /self-signed|certificate/i,
      );
      assert.deepEqual(s.plain, ["STARTTLS"]);
      assert.deepEqual(s.encrypted, []);
    } finally {
      c.close();
      await s.close();
    }
  }
});
test("implicit TLS still verifies the certificate and has no STARTTLS command", async () => {
  const s = await server("implicit");
  const c = new NntpClient({
    host: "localhost",
    port: s.port,
    tls: true,
    ca: cert,
    username: "",
    password: "",
  });
  try {
    await c.authenticate("", "");
    assert.deepEqual(await c.group("free.pt"), { low: 1, high: 1 });
    assert.deepEqual(s.encrypted, ["GROUP free.pt"]);
  } finally {
    c.close();
    await s.close();
  }
});
test("NNTP settings reject simultaneous TLS modes and retain legacy TLS-only configurations", () => {
  const base = {
    host: "news.example",
    port: 563,
    tls: true,
    username: "",
    group: "free.pt",
    commentGroup: "free.usenet",
  };
  assert.equal(nntpSettingsSchema.parse(base).tls, true);
  assert.equal(
    nntpSettingsSchema.safeParse({ ...base, starttls: true }).success,
    false,
  );
  assert.equal(
    nntpSettingsSchema.parse({ ...base, tls: false, starttls: true, port: 119 })
      .starttls,
    true,
  );
});
