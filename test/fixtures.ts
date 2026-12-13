import { createHash, generateKeyPairSync, sign } from "node:crypto";
import net from "node:net";
import { once } from "node:events";

export function signedOverview(
  overrides: {
    title?: string;
    poster?: string;
    size?: string;
    article?: number;
    category?: number;
  } = {},
) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 1024,
  });
  const modulus = publicKey.export({ format: "jwk" }).n!;
  const prepared = (value: Buffer) =>
    value
      .toString("base64")
      .replaceAll("/", "-s")
      .replaceAll("+", "-p")
      .replaceAll("=", "");
  const title = overrides.title ?? "Independent film café";
  const poster = overrides.poster ?? "Test poster";
  let counter = 0;
  while (
    !createHash("sha1")
      .update(`<fixture-${counter}@spot.net>`)
      .digest("hex")
      .startsWith("0000")
  )
    counter++;
  const id = `fixture-${counter}@spot.net`;
  const metadata = `${(overrides.category ?? 0) + 1}7a04d02z00.${overrides.size ?? "4294967296"}.random.1700000000.0.0`;
  const signature = prepared(
    sign(
      "RSA-SHA1",
      Buffer.from(title + metadata + poster, "latin1"),
      privateKey,
    ),
  );
  const userSignature = prepared(
    sign("RSA-SHA1", Buffer.from(`<${id}>`), privateKey),
  );
  return `${overrides.article ?? 1}\t${title}|fixture\t${poster} <${prepared(Buffer.from(modulus, "base64url"))}.${userSignature}@${metadata}.${signature}>\tTue, 14 Nov 2023 22:13:20 +0000\t<${id}>\t\t100\t1`;
}

export async function fakeNntp(
  respond: (command: string, socket: net.Socket) => void,
) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.write("200 fixture ready\r\n");
    let buffer = "";
    socket.on("data", (data) => {
      buffer += data.toString("latin1");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const command = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        respond(command, socket);
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as net.AddressInfo;
  return {
    port: address.port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
