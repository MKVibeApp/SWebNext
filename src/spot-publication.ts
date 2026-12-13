import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { deflateRaw } from "node:zlib";
import { promisify } from "node:util";
import { XMLParser } from "fast-xml-parser";
import { fileTypeFromBuffer } from "file-type";
import { z } from "zod";
import type pg from "pg";
import { categoryTree, validSubcategory } from "./categories.js";
import { ContentError } from "./content.js";
import { validateNzb } from "./nzb.js";
import {
  keyXml,
  signature,
  publicParts,
  PostingService,
  PostingNotSentError,
} from "./posting.js";
import { NntpError } from "./nntp.js";
import { parseDetails, decodeBinary } from "./content-parsing.js";
import { parseOverview, posterIdentity } from "./spotnet.js";
import type { Spot } from "./types.js";

const deflate = promisify(deflateRaw);
const printable = /^[\x20-\x7e\xa0-\xff]+$/;
export const publicationSchema = z
  .object({
    previousId: z
      .string()
      .max(998)
      .regex(/^[^\s<>]+@[^\s<>]+$/)
      .optional(),
    title: z
      .string()
      .trim()
      .min(5)
      .max(150)
      .regex(printable)
      .refine((s) => !s.includes("|") && !s.includes("=?")),
    description: z
      .string()
      .trim()
      .min(30)
      .max(9000)
      .refine((s) => !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s)),
    website: z.union([
      z.literal(""),
      z
        .url()
        .max(449)
        .refine((s) => {
          const u = new URL(s);
          return (
            ["http:", "https:"].includes(u.protocol) &&
            !u.username &&
            !u.password
          );
        }),
    ]),
    tag: z
      .string()
      .trim()
      .max(99)
      .refine((s) => !s || (printable.test(s) && !s.includes("|"))),
    category: z.number().int().min(0).max(3),
    subcategories: z.array(z.string()).min(3).max(10),
    nzb: z.string().max(6 * 1024 * 1024),
    image: z.string().max(1400000),
  })
  .strict()
  .refine((v) => {
    const tree = categoryTree.find((c) => c.id === v.category)!;
    const types = v.subcategories.filter((c) => c.startsWith("z"));
    return (
      types.length === 1 &&
      v.subcategories.filter((c) => c.startsWith("a")).length === 1 &&
      new Set(v.subcategories).size === v.subcategories.length &&
      v.subcategories.every((c) => validSubcategory(v.category, c)) &&
      v.subcategories.every(
        (c) =>
          c.startsWith("z") ||
          tree.facets.some((f) =>
            f.options.some((o) => o.code === c && o.types.includes(types[0]!)),
          ),
      )
    );
  }, "Choose compatible categories, one type and one format");
export type PublicationInput = z.infer<typeof publicationSchema>;
export interface PublicationPart {
  messageId: string;
  group: string;
  article: string;
}
export interface PublicationSummary {
  id: string;
  messageId: string;
  title: string;
  status: string;
  nextPart: number;
  totalParts: number;
  nntpCode: number | null;
  createdAt: string;
  size: string;
  poster: string;
  category: number;
  subcategories: string[];
  hasPayload: boolean;
  description: string;
  website: string;
  tag: string;
}
function base64(value: string, max: number) {
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  )
    throw new ContentError(400, "Invalid upload encoding");
  const data = Buffer.from(value, "base64");
  if (!data.length || data.length > max)
    throw new ContentError(400, "Uploaded file exceeds its size limit");
  return data;
}
export async function imageDimensions(data: Buffer) {
  const type = await fileTypeFromBuffer(data);
  let width = 0,
    height = 0;
  if (
    type?.mime === "image/png" &&
    data.length >= 33 &&
    data.toString("ascii", 12, 16) === "IHDR"
  ) {
    width = data.readUInt32BE(16);
    height = data.readUInt32BE(20);
  } else if (type?.mime === "image/jpeg") {
    let i = 2;
    while (i + 4 < data.length) {
      if (data[i] !== 0xff) break;
      while (data[i] === 0xff) i++;
      const marker = data[i++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = data.readUInt16BE(i);
      if (length < 2 || i + length > data.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
        height = data.readUInt16BE(i + 3);
        width = data.readUInt16BE(i + 5);
        break;
      }
      i += length;
    }
  }
  if (
    !width ||
    !height ||
    width > 10000 ||
    height > 10000 ||
    width * height > 40000000
  )
    throw new ContentError(
      400,
      "Upload a valid PNG or JPEG image (maximum 1 MiB)",
    );
  return { width, height };
}
const xml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replace(/[^\x20-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);
const cdata = (s: string) => `<![CDATA[${xml(s)}]]>`;
const prepared = (s: string) => s.replaceAll("/", "-s").replaceAll("+", "-p");
function chunks(text: string) {
  const result: string[] = [];
  while (text.length) {
    let end = Math.min(900, text.length);
    while (end > 0 && /[ \t]/.test(text[end - 1]!)) end--;
    if (!end) end = Math.min(900, text.length);
    result.push(text.slice(0, end));
    text = text.slice(end);
  }
  return result;
}
function common(id: string, group: string, date: Date) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,199}$/.test(group))
    throw new Error("Invalid publishing group");
  return [
    `Newsgroups: ${group}`,
    `Message-ID: <${id}>`,
    `Date: ${date.toUTCString()}`,
    "X-Newsreader: SWebNext",
    "X-No-Archive: yes",
  ];
}
export function binaryParts(
  data: Buffer,
  group: string,
  name: string,
  date: Date,
): PublicationPart[] {
  const result: PublicationPart[] = [];
  for (let start = 0; start < data.length; start += 48 * 1024) {
    const body = data
      .subarray(start, start + 48 * 1024)
      .toString("latin1")
      .replaceAll("=", "=D")
      .replaceAll("\n", "=C")
      .replaceAll("\r", "=B")
      .replaceAll("\0", "=A");
    const id = `${randomBytes(18).toString("hex")}@spot.net`;
    const article = [
      `From: ${name} <swebnext@spot.net>`,
      `Subject: ${createHash("md5").update(body, "latin1").digest("hex")}`,
      ...common(id, group, date),
      "Content-Type: application/octet-stream",
      "Content-Transfer-Encoding: 8bit",
      "",
      ...chunks(body),
    ].join("\r\n");
    result.push({ messageId: id, group, article });
  }
  return result;
}
async function spotId() {
  const seed = randomBytes(18).toString("hex");
  for (let i = 0; i < 2000000; i++) {
    const id = `${seed}${i}@spot.net`;
    if (createHash("sha1").update(`<${id}>`).digest().readUInt16BE(0) === 0)
      return id;
    if (i % 2048 === 0) await setImmediate();
  }
  throw new ContentError(503, "Proof of work timed out; try again");
}
export async function publicationPlan(
  raw: PublicationInput,
  identity: { name: string; userKey: string; serverKey: string },
  groups: { spot: string; binary: string },
  date = new Date(),
) {
  const input = publicationSchema.parse(raw);
  let nzb: Buffer;
  try {
    nzb = validateNzb(base64(input.nzb, 4 * 1024 * 1024));
  } catch {
    throw new ContentError(400, "Upload a valid NZB file (maximum 4 MiB)");
  }
  const image = base64(input.image, 1024 * 1024),
    dimensions = await imageDimensions(image);
  const parsed = new XMLParser({
    ignoreAttributes: false,
    parseAttributeValue: false,
    parseTagValue: false,
  }).parse(nzb.toString());
  let size = 0n;
  for (const file of [parsed.nzb.file].flat())
    for (const segment of [file.segments.segment].flat()) {
      const raw = String(segment["@_bytes"]);
      if (!/^\d{1,19}$/.test(raw))
        throw new ContentError(400, "Invalid NZB size");
      size += BigInt(raw);
    }
  if (size <= 0n || size > 9223372036854775807n)
    throw new ContentError(400, "Invalid NZB size");
  const imageParts = binaryParts(image, groups.binary, identity.name, date);
  const nzbParts = binaryParts(
    await deflate(nzb),
    groups.binary,
    identity.name,
    date,
  );
  const id = await spotId();
  const category = String(input.category + 1).padStart(2, "0");
  const codes = input.subcategories.map(
    (c) => c[0] + c.slice(1).padStart(2, "0"),
  );
  const description = input.description.replace(/\r\n|\r|\n/g, "[br]");
  const spotXml = `<Spotnet><Posting><Key>7</Key><Created>${Math.floor(date.getTime() / 1000)}</Created><Poster>${xml(identity.name)}</Poster><Size>${size}</Size><Tag>${xml(input.tag)}</Tag><Title>${cdata(input.title)}</Title><Description>${cdata(description)}</Description><Website>${cdata(input.website)}</Website><Category>${category}${codes.map((c) => `<Sub>${category}${c}</Sub>`).join("")}</Category><Image Width="${dimensions.width}" Height="${dimensions.height}">${imageParts.map((p) => `<Segment>${p.messageId}</Segment>`).join("")}</Image><NZB>${nzbParts.map((p) => `<Segment>${p.messageId}</Segment>`).join("")}</NZB>${input.previousId ? `<PREVSPOTS><Spot>${xml(input.previousId)}</Spot></PREVSPOTS>` : ""}</Posting></Spotnet>`;
  if (spotXml.length > 50000)
    throw new ContentError(400, "Description is too large after encoding");
  const metadata = `${input.category + 1}7${codes.join("")}.${size}.10.${Math.floor(date.getTime() / 1000)}.${randomBytes(2).toString("hex")}.${randomBytes(2).toString("hex")}`;
  const modulus = publicParts(identity.userKey).modulus;
  const subject = input.title + (input.tag ? ` | ${input.tag}` : "");
  // The original verifier checks the title without its tag. Fold at a dot to keep physical
  // lines under 998 bytes with a 2048-bit identity; readers unfold whitespace.
  const from = `${identity.name} <${prepared(modulus)}.\r\n ${signature(identity.userKey, `<${id}>`)}@${metadata}.${signature(identity.userKey, input.title + metadata + identity.name)}>`;
  const article = [
    `From: ${from}`,
    `Subject: ${subject}`,
    ...common(id, groups.spot, date),
    `X-User-Key: ${keyXml(identity.userKey)}`,
    `X-User-Signature: ${signature(identity.userKey, `<${id}>`)}`,
    `X-XML-Signature: ${signature(identity.userKey, spotXml)}`,
    `X-Server-Key: ${keyXml(identity.serverKey)}`,
    `X-Server-Signature: ${signature(identity.serverKey, `<${id}>`)}`,
    ...chunks(spotXml).map((c) => `X-XML: ${c}`),
    "",
    "Spot published by SWebNext.",
  ].join("\r\n");
  const spot = parseOverview(
    `1\t${subject}\t${from.replace(/\r\n/g, "")}\t${date.toUTCString()}\t<${id}>\t\t1\t1`,
    date,
  );
  if (!spot || spot.verification !== "signature")
    throw new Error("Outgoing spot failed its own header validation");
  const parts = [
    ...imageParts,
    ...nzbParts,
    { messageId: id, group: groups.spot, article },
  ];
  if (
    parts.some(
      (p) =>
        p.article.length > 128 * 1024 ||
        p.article.split("\r\n").some((line) => line.length > 998),
    )
  )
    throw new Error("Outgoing article exceeds line limits");
  return { spot: { ...spot, ...posterIdentity(modulus) }, parts };
}

const summary = `id,message_id AS "messageId",title,status,next_part AS "nextPart",total_parts AS "totalParts",nntp_code AS "nntpCode",created_at AS "createdAt",metadata->>'size' AS size,metadata->>'poster' AS poster,metadata->>'description' AS description,metadata->>'website' AS website,metadata->>'tag' AS tag,(metadata->>'category')::int AS category,metadata->'subcategories' AS subcategories,(plan IS NOT NULL) AS "hasPayload"`;
export class SpotPublications {
  constructor(
    private pool: pg.Pool,
    private posting: PostingService,
    private groups: () => Promise<{ spot: string; binary: string }>,
    private connection: (
      run: (post: (article: string) => Promise<void>) => Promise<void>,
    ) => Promise<void>,
  ) {}
  private async recoverInterrupted(userId: number) {
    await this.pool.query(
      "UPDATE spot_publications SET status='unknown' WHERE user_id=$1 AND status='sending' AND updated_at<now()-interval '5 minutes'",
      [userId],
    );
  }
  async list(userId: number): Promise<PublicationSummary[]> {
    await this.recoverInterrupted(userId);
    return (
      await this.pool.query(
        `SELECT ${summary} FROM spot_publications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`,
        [userId],
      )
    ).rows;
  }
  async get(userId: number, id: string): Promise<PublicationSummary> {
    const row = (
      await this.pool.query(
        `SELECT ${summary} FROM spot_publications WHERE user_id=$1 AND id=$2`,
        [userId, id],
      )
    ).rows[0];
    if (!row) throw new ContentError(404, "Publication not found");
    return row;
  }
  async prepare(userId: number, input: PublicationInput) {
    await this.recoverInterrupted(userId);
    const identity = await this.posting.signingIdentity(userId);
    if (input.previousId) {
      const previous = (
        await this.pool.query(
          "SELECT poster_key FROM spots WHERE message_id=$1 AND verification='signature'",
          [input.previousId],
        )
      ).rows[0];
      if (
        previous?.poster_key !==
        posterIdentity(publicParts(identity.userKey).modulus).posterKey
      )
        throw new ContentError(
          403,
          "Only the original signing identity can replace this spot",
        );
    }
    const groups = await this.groups();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM owner_account WHERE id=$1 FOR UPDATE",
        [userId],
      );
      if (
        (
          await client.query(
            "SELECT 1 FROM spot_publications WHERE user_id=$1 AND status='sending'",
            [userId],
          )
        ).rowCount
      )
        throw new ContentError(
          409,
          "A publication is still sending; check its status first",
        );
      if (
        (
          await client.query(
            "SELECT 1 FROM spot_publications WHERE user_id=$1 AND created_at>now()-interval '1 minute'",
            [userId],
          )
        ).rowCount
      )
        throw new ContentError(
          429,
          "Wait one minute before preparing another spot",
        );
      const { spot, parts } = await publicationPlan(input, identity, groups);
      if (Buffer.byteLength(JSON.stringify(parts)) > 16 * 1024 * 1024)
        throw new ContentError(400, "Publication payload exceeds limit");
      const id = randomUUID();
      // Only the latest draft retains payload; permanent journal rows stay small.
      await client.query(
        "UPDATE spot_publications SET plan=NULL,status=CASE WHEN status IN ('prepared','failed','rejected') THEN 'discarded' ELSE status END WHERE user_id=$1 AND plan IS NOT NULL",
        [userId],
      );
      await client.query(
        "INSERT INTO spot_publications(id,user_id,message_id,title,metadata,plan,status,total_parts) VALUES($1,$2,$3,$4,$5,$6,'prepared',$7)",
        [
          id,
          userId,
          spot.messageId,
          spot.title,
          { ...spot, description: input.description, website: input.website },
          JSON.stringify(parts),
          parts.length,
        ],
      );
      await client.query("COMMIT");
      return this.get(userId, id);
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async previewImage(userId: number, id: string) {
    const row = (
      await this.pool.query(
        "SELECT plan FROM spot_publications WHERE user_id=$1 AND id=$2",
        [userId, id],
      )
    ).rows[0];
    if (!row?.plan)
      throw new ContentError(404, "Publication preview is unavailable");
    const parts = row.plan as PublicationPart[];
    const final = parts.at(-1)!;
    const ids = parseDetails(final.messageId, final.article.split("\r\n")).image
      .segments;
    const data = Buffer.concat(
      ids.map((id) => {
        const part = parts.find((p) => p.messageId === id)!;
        const lines = part.article.split("\r\n");
        return decodeBinary(lines.slice(lines.indexOf("") + 1));
      }),
    );
    const type = await fileTypeFromBuffer(data);
    if (!type || !["image/png", "image/jpeg"].includes(type.mime))
      throw new ContentError(404, "Publication preview is unavailable");
    return { data, contentType: type.mime };
  }
  async discard(userId: number, id: string) {
    const result = await this.pool.query(
      "UPDATE spot_publications SET plan=NULL,status=CASE WHEN status IN ('prepared','failed','rejected') THEN 'discarded' ELSE status END WHERE user_id=$1 AND id=$2 AND status<>'sending' RETURNING id",
      [userId, id],
    );
    if (!result.rowCount)
      throw new ContentError(
        409,
        "Publication cannot be discarded while sending",
      );
  }
  async publish(userId: number, id: string) {
    const client = await this.pool.connect();
    let row;
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM owner_account WHERE id=$1 FOR UPDATE",
        [userId],
      );
      row = (
        await client.query(
          "UPDATE spot_publications SET status='sending',nntp_code=NULL,updated_at=now() WHERE user_id=$1 AND id=$2 AND plan IS NOT NULL AND status IN ('prepared','failed','rejected') RETURNING plan,next_part,metadata",
          [userId, id],
        )
      ).rows[0];
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    if (!row) return this.get(userId, id); // In flight/unknown/accepted never triggers a second send.
    let next: number = row.next_part,
      status = "failed",
      nntpCode: number | null = null;
    let transmitting = false;
    try {
      await this.connection(async (post) => {
        for (; next < row.plan.length; next++) {
          transmitting = true;
          await post((row.plan as PublicationPart[])[next]!.article);
          await this.pool.query(
            "UPDATE spot_publications SET next_part=$3,updated_at=now() WHERE user_id=$1 AND id=$2",
            [userId, id, next + 1],
          );
          transmitting = false;
        }
      });
      status = "accepted";
    } catch (e) {
      status =
        e instanceof NntpError
          ? "rejected"
          : e instanceof PostingNotSentError
            ? "failed"
            : transmitting
              ? "unknown"
              : "failed";
      if (e instanceof NntpError) nntpCode = e.code;
    }
    await this.pool.query(
      "UPDATE spot_publications SET status=$3,nntp_code=$4,plan=CASE WHEN $3='accepted' THEN NULL ELSE plan END,updated_at=now() WHERE user_id=$1 AND id=$2",
      [userId, id, status, nntpCode],
    );
    if (status === "accepted") {
      const spot = row.metadata as Spot;
      await this.pool.query(
        `INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification,poster_key,spotter_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
        [
          spot.messageId,
          spot.title,
          spot.poster,
          spot.category,
          spot.subcategories,
          spot.tag,
          spot.size,
          spot.postedAt,
          spot.verification,
          spot.posterKey,
          spot.spotterId,
        ],
      );
    }
    return this.get(userId, id);
  }
}
