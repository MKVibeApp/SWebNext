import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { decode } from "html-entities";
import { signatureValid } from "./spotnet.js";
import type { SpotDetails, SpotComment, CommentHeader } from "./types.js";

type XmlObject = Record<string, unknown>;
const object = (value: unknown): XmlObject =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as XmlObject)
    : {};
const value = (input: unknown): string =>
  typeof input === "string"
    ? input
    : typeof input === "number"
      ? String(input)
      : String(object(input)["#text"] ?? "");
const array = (input: unknown): unknown[] =>
  input === undefined ? [] : Array.isArray(input) ? input : [input];
const validId = (id: string) =>
  id.length <= 998 && /^[^\s<>]+@[^\s<>]+$/.test(id);
export function decodeText(text: string) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(text, "latin1"),
    );
  } catch {
    return text;
  }
}
function xml(text: string): XmlObject {
  if (text.length > 51200 || /<!DOCTYPE|<!ENTITY/i.test(text))
    throw new Error("Invalid Spotnet XML");
  if (SyntaxValidator.validate(text) !== true)
    throw new Error("Invalid Spotnet XML");
  return object(
    new XMLParser({
      ignoreAttributes: false,
      parseTagValue: false,
      parseAttributeValue: false,
      trimValues: false,
    }).parse(text),
  );
}
export function headers(lines: string[]) {
  const result: Record<string, string[]> = Object.create(null);
  let current = "";
  for (const line of lines) {
    if (/^[ \t]/.test(line) && current) {
      result[current]![result[current]!.length - 1] += line.trimStart();
      continue;
    }
    const index = line.indexOf(":");
    if (index < 1) continue;
    current = line.slice(0, index).toLowerCase();
    (result[current] ??= []).push(line.slice(index + 1).replace(/^ /, ""));
  }
  return result;
}
function keyFrom(header: Record<string, string[]>) {
  try {
    const key = object(xml(header["x-user-key"]?.join("") ?? "").RSAKeyValue);
    return { modulus: value(key.Modulus), exponent: value(key.Exponent) };
  } catch {
    return { modulus: "", exponent: "" };
  }
}
export function parseDetails(id: string, lines: string[]): SpotDetails {
  const header = headers(lines);
  const key = keyFrom(header);
  const signature = header["x-user-signature"]?.[0] ?? "";
  const xmlSignature = header["x-xml-signature"]?.[0] ?? "";
  const verified = Boolean(
    signature &&
    key.modulus &&
    (signatureValid(`<${id}>`, signature, key.modulus, key.exponent) ||
      (xmlSignature &&
        signatureValid(xmlSignature, signature, key.modulus, key.exponent))),
  );
  // Match the legacy parser’s recovery for clients that omit CDATA around free text.
  const text = decodeText(header["x-xml"]?.join("") ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replace(
      /<(Title|Description|Tag|Website)>([\s\S]*?)<\/\1>/gi,
      (all, tag: string, content: string) =>
        content.includes("<![CDATA[")
          ? all
          : `<${tag}><![CDATA[${content.replaceAll("]]>", "]]]]><![CDATA[>")}]]></${tag}>`,
    );
  const posting = object(object(xml(text).Spotnet).Posting);
  if (!Object.keys(posting).length) throw new Error("Spot XML has no posting");
  const image = object(posting.Image);
  const segments = array(image.Segment).map(value);
  if (segments.length > 100 || segments.some((id) => !validId(id)))
    throw new Error("Invalid image segments");
  const nzbSegments = array(object(posting.NZB).Segment).map(value);
  if (nzbSegments.length > 200 || nzbSegments.some((id) => !validId(id)))
    throw new Error("Invalid NZB segments");
  const previousMessageIds = array(object(posting.PREVSPOTS).Spot)
    .map(value)
    .filter(validId)
    .slice(0, 100);
  return {
    title: decode(value(posting.Title)),
    description: decode(value(posting.Description)),
    website: decode(value(posting.Website)),
    image: {
      segments,
      url: segments.length ? "" : value(posting.Image).trim(),
    },
    nzbSegments,
    previousMessageIds,
    verified,
  };
}
export function parseCommentOverview(line: string): CommentHeader | null {
  const parts = line.split("\t");
  const id = /^<([^\s<>]+@[^\s<>]+)>$/.exec(parts[4] ?? "")?.[1];
  if (!id || !validId(id)) return null;
  const dot = id.indexOf("."),
    at = id.indexOf("@");
  if (dot < 1 || dot > at) return null;
  const stamp = Date.parse(parts[3] ?? "");
  if (!Number.isFinite(stamp)) return null;
  const fields = id.split(".");
  const rating =
    fields.length === 5 && /^\d+$/.test(fields[1]!) ? Number(fields[1]) : 0;
  return {
    messageId: id,
    spotId: id.slice(0, dot) + id.slice(at),
    postedAt: new Date(stamp).toISOString(),
    rating: rating >= 1 && rating <= 10 ? rating : 0,
  };
}
export function parseComment(
  id: string,
  lines: string[],
  rating: number,
): SpotComment | null {
  const split = lines.indexOf("");
  if (split < 0) return null;
  const header = headers(lines.slice(0, split));
  const body = lines.slice(split + 1).join("\r\n");
  const rawPoster = (header.from?.[0] ?? "").split("<")[0]!.trim();
  const poster = decodeText(rawPoster);
  const key = keyFrom(header);
  const signature = header["x-user-signature"]?.[0] ?? "";
  if (!signature || !key.modulus) return null;
  const signed = [
    `<${id}>`,
    `<${id}>${body}\r\n${poster}`,
    `<${id}>${body}\r\n${rawPoster}`,
  ];
  if (
    !signed.some((text) =>
      signatureValid(text, signature, key.modulus, key.exponent),
    )
  )
    return null;
  const stamp = Date.parse(header.date?.[0] ?? "");
  if (!Number.isFinite(stamp)) return null;
  return {
    messageId: id,
    poster,
    body: decodeText(body).slice(0, 10240),
    postedAt: new Date(stamp).toISOString(),
    rating,
  };
}
export function decodeBinary(lines: string[]) {
  // Replacement order matches Services_Format_Util::unspecialZipStr.
  return Buffer.from(
    lines
      .join("")
      .replaceAll("=C", "\n")
      .replaceAll("=B", "\r")
      .replaceAll("=A", "\0")
      .replaceAll("=D", "="),
    "latin1",
  );
}
