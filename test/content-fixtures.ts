import { generateKeyPairSync, sign } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 1024,
});
const jwk = publicKey.export({ format: "jwk" });
const modulus = Buffer.from(jwk.n!, "base64url").toString("base64");
export const fixtureId = "content-fixture@spot.net";
export const commentId = "content-fixture.8.reply.hash@spot.net";
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT1sAAAAASUVORK5CYII=",
  "base64",
);
const encoded = (value: Buffer) =>
  value.toString("base64").replaceAll("/", "-s").replaceAll("+", "-p");
export const wireText = (value: string) =>
  Buffer.from(value, "utf8").toString("latin1");
function signature(value: string) {
  return encoded(sign("RSA-SHA1", Buffer.from(value, "latin1"), privateKey));
}
const key = `X-User-Key: <RSAKeyValue><Modulus>${modulus}</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>`;
export function detailHeaders(xml?: string) {
  return [
    `Message-ID: <${fixtureId}>`,
    key,
    `X-User-Signature: ${signature(`<${fixtureId}>`)}`,
    "X-XML: " +
      wireText(
        xml ??
          '<Spotnet><Posting><Title>Film &amp; café</Title><Description><![CDATA[A description with café & details.]]></Description><Website>https://example.org/film</Website><Image Width="1" Height="1"><Segment>image-fixture@spot.net</Segment></Image><NZB><Segment>nzb-fixture@spot.net</Segment></NZB><PREVSPOTS><Spot>previous@spot.net</Spot></PREVSPOTS></Posting></Spotnet>',
      ),
  ];
}
export function commentArticle(body = "A comment with café.", id = commentId) {
  const raw = wireText(body),
    poster = "José";
  return [
    `Message-ID: <${id}>`,
    `From: ${wireText(poster)} <poster@example.org>`,
    "Date: Tue, 14 Nov 2023 22:13:20 +0000",
    key,
    `X-User-Signature: ${signature(`<${id}>${raw}\r\n${poster}`)}`,
    "",
    ...raw.split("\r\n"),
  ];
}
export function binaryLines(data = png) {
  return [
    data
      .toString("latin1")
      .replaceAll("=", "=D")
      .replaceAll("\n", "=C")
      .replaceAll("\r", "=B")
      .replaceAll("\0", "=A"),
  ];
}
