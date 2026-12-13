import { inflateRaw } from "node:zlib";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { XMLBuilder, XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
const inflate = promisify(inflateRaw);
export const MAX_NZB_BYTES = 32 * 1024 * 1024;
export async function unpackNzb(compressed: Buffer): Promise<Buffer> {
  if (compressed.length > 10 * 1024 * 1024)
    throw new Error("Compressed NZB exceeds limit");
  const data = await inflate(compressed, { maxOutputLength: MAX_NZB_BYTES });
  return validateNzb(data);
}
export function validateNzb(data: Buffer): Buffer {
  if (data.length > MAX_NZB_BYTES) throw new Error("NZB exceeds limit");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  if (/<!ENTITY/i.test(text)) throw new Error("NZB entities are not allowed");
  // The standard external NZB DTD is a declaration only; never fetch it.
  const clean = text.replace(
    /<!DOCTYPE\s+nzb\s+(?:PUBLIC\s+"-\/\/newzBin\/\/DTD NZB (?:0\.9|1\.0|1\.1)\/\/EN"\s+)?(?:SYSTEM\s+)?["']https?:\/\/www\.newzbin\.com\/DTD\/nzb\/nzb-(?:0\.9|1\.0|1\.1)\.dtd["']\s*>/i,
    "",
  );
  if (/<!DOCTYPE/i.test(clean) || SyntaxValidator.validate(clean) !== true)
    throw new Error("Invalid NZB XML");
  const parsed = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
  }).parse(clean);
  const files = parsed.nzb?.file;
  if (!files) throw new Error("NZB has no files");
  for (const file of Array.isArray(files) ? files : [files]) {
    const segments = file?.segments?.segment,
      groups = file?.groups?.group;
    if (!segments || !groups)
      throw new Error("NZB file has no segments or groups");
    for (const segment of Array.isArray(segments) ? segments : [segments]) {
      if (
        !segment ||
        typeof segment !== "object" ||
        !/^\d+$/.test(String(segment["@_number"])) ||
        Number(segment["@_number"]) < 1 ||
        !/^\d+$/.test(String(segment["@_bytes"])) ||
        !String(segment["#text"] ?? "").trim()
      )
        throw new Error("Invalid NZB segment");
    }
  }
  return Buffer.from(clean, "utf8");
}

export function mergeNzbs(inputs: Buffer[]): Buffer {
  if (!inputs.length) throw new Error("No NZBs selected");
  if (inputs.reduce((n, b) => n + b.length, 0) > MAX_NZB_BYTES)
    throw new Error("Combined NZB exceeds limit");
  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    parseAttributeValue: false,
  });
  const builder = new XMLBuilder({ ignoreAttributes: false });
  const files: string[] = [],
    seen = new Set<string>();
  for (const input of inputs) {
    const parsed = parser.parse(validateNzb(input).toString()).nzb;
    for (const file of Array.isArray(parsed.file)
      ? parsed.file
      : [parsed.file]) {
      const xml = builder.build({ file });
      const hash = createHash("sha256").update(xml).digest("hex");
      if (!seen.has(hash)) {
        seen.add(hash);
        files.push(xml);
      }
    }
  }
  return validateNzb(
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">' +
        files.join("") +
        "</nzb>",
    ),
  );
}
