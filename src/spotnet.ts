import { decodeHeaderWords, displayHeader } from "./legacy-headers.js";
import { createHash, createPublicKey, verify } from "node:crypto";
import type { Spot } from "./types.js";
import { normalizeSubcategories } from "./categories.js";

// Public trust anchors from Services_Upgrade_Settings::createRsaKeys.
const keys: Record<number, string> = {
  2: "ys8WSlqonQMWT8ubG0tAA2Q07P36E+CJmb875wSR1XH7IFhEi0CCwlUzNqBFhC+P",
  3: "uiyChPV23eguLAJNttC/o0nAsxXgdjtvUvidV2JL+hjNzc4Tc/PPo2JdYvsqUsat",
  4: "1k6RNDVD6yBYWR6kHmwzmSud7JkNV4SMigBrs+jFgOK5Ldzwl17mKXJhl+su/GR9",
};
export function decodeSpotBase64(value: string): Buffer {
  const normalized = value
    .replace(/[ \t\r\n]/g, "")
    .replaceAll("-s", "/")
    .replaceAll("-p", "+");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized))
    throw new Error("Invalid Spotnet base64");
  return Buffer.from(normalized, "base64");
}
export function signatureValid(
  text: string,
  signature: string,
  modulus: string,
  exponent = "AQAB",
) {
  try {
    const key = createPublicKey({
      format: "jwk",
      key: {
        kty: "RSA",
        n: decodeSpotBase64(modulus).toString("base64url"),
        e: decodeSpotBase64(exponent).toString("base64url"),
      },
    });
    // SHA-1 and Latin-1 are part of the Spotnet wire protocol, not new auth choices.
    return verify(
      "RSA-SHA1",
      Buffer.from(text, "latin1"),
      key,
      decodeSpotBase64(signature),
    );
  } catch {
    return false;
  }
}

// The short spotter ID is CRC32; blocking uses the full SHA-256 key fingerprint.
export function posterIdentity(modulus: string) {
  const raw = decodeSpotBase64(modulus);
  let crc = 0xffffffff;
  for (const byte of raw) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const short = Buffer.alloc(4);
  short.writeUInt32LE((crc ^ 0xffffffff) >>> 0);
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start++;
  return {
    spotterId: short.toString("base64").replace(/[+/=]/g, ""),
    posterKey: createHash("sha256").update(raw.subarray(start)).digest("hex"),
  };
}

/** Parse XOVER's standard tab-separated fields, preserving raw Latin-1 bytes for signatures.
 * Pre-2011 key-1 headers are marked legacy/unsigned; supported encoded words
 * are decoded to wire bytes before signature checks.
 */
export function parseOverview(
  line: string,
  now = new Date(),
  allowControl = false,
): Spot | null {
  const parts = line.split("\t");
  if (parts.length < 8) return null;
  const [, rawSubject, from, date, enclosedId] = parts;
  const subject = rawSubject ? decodeHeaderWords(rawSubject) : null;
  if (!subject || !from || !date || !enclosedId) return null;
  const id = /^<([^\s<>]+@[^\s<>]+)>$/.exec(enclosedId)?.[1];
  if (!id || id.length > 998) return null;
  const fromMatch = /^(.*?)\s*<([^<>@]+)@([^<>]+)>$/.exec(from);
  if (!fromMatch) return null;
  const poster = fromMatch[1]!.trim();
  const [modulus, userSignature] = fromMatch[2]!.split(".");
  const header = fromMatch[3]!;
  const fields = header.split(".");
  const metadata = fields[0]!;
  if (fields.length < 6 || !/^[1-4][1-9](?:[abcdzABCDZ]\d+)*$/.test(metadata))
    return null;
  const category = Number(metadata[0]) - 1;
  const keyId = Number(metadata[1]);
  const size = fields[1]!;
  if (!/^\d{1,19}$/.test(size) || BigInt(size) > 9223372036854775807n)
    return null;
  const subjectParts = subject.split("|");
  const [rawTitle, rawTag = ""] =
    keyId === 1
      ? [subjectParts.slice(0, -2).join("|"), subjectParts.at(-1) ?? ""]
      : subjectParts;
  const title = rawTitle!.trim();
  if (!title || title.length > 1000 || !poster || poster.length > 500)
    return null;
  // Control notices are not content posts; never execute their removal requests here.
  if (
    !allowControl &&
    /^(dispose|delete|remove)\s+<?[^\s<>]+@[^\s<>]+>?/i.test(title)
  )
    return null;
  const stamp = Date.parse(date);
  if (!Number.isFinite(stamp)) return null;
  const signature = fields.at(-1)!;
  const legacy = keyId === 1 && stamp <= 1293870080 * 1000;
  if (!signature && !legacy) return null;
  const signedText = title + header.slice(0, -signature.length - 1) + poster;
  let verification: Spot["verification"] = "signature";
  if (legacy) verification = "legacy";
  else if (keyId === 7) {
    if (!createHash("sha1").update(`<${id}>`).digest("hex").startsWith("0000"))
      return null;
    // The original PHP implementation accepts proof-of-work even for an invalid key-7 header signature.
    if (!signatureValid(signedText, signature, modulus!))
      verification = "hashcash";
  } else {
    if (!trustedHeaderSignature(keyId, signedText, signature)) {
      if (!(
        allowControl &&
        keyId === 2 &&
        /^(dispose|delete|remove)\s/i.test(title) &&
        createHash("sha1").update(`<${id}>`).digest("hex").startsWith("0000") &&
        signatureValid(signedText, signature, modulus!)
      ))
        return null;
    }
  }
  if (userSignature && !signatureValid(`<${id}>`, userSignature, modulus!))
    return null;
  return {
    messageId: id,
    ...((userSignature ||
      (allowControl &&
        keyId === 2 &&
        !trustedHeaderSignature(keyId, signedText, signature))) &&
    verification === "signature"
      ? posterIdentity(modulus!)
      : {}),
    title: displayHeader(title),
    poster: displayHeader(poster),
    category,
    subcategories: normalizeSubcategories(
      category,
      [...metadata.slice(2).matchAll(/([abcdz])(\d+)/gi)].map(
        (m) => `${m[1]!.toLowerCase()}${Number(m[2])}`,
      ),
    ),
    tag: displayHeader(rawTag.trim()),
    size: BigInt(size).toString(),
    postedAt: new Date(Math.min(stamp, now.getTime())).toISOString(),
    verification,
  };
}

export function trustedHeaderSignature(
  keyId: number,
  text: string,
  signature: string,
) {
  return Boolean(keys[keyId] && signatureValid(text, signature, keys[keyId]!));
}
