import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  randomBytes,
  sign,
} from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import type pg from "pg";
import { z } from "zod";
import { SecretBox } from "./secret-box.js";
import { posterIdentity } from "./spotnet.js";
import { ContentError } from "./content.js";
import { NntpError } from "./nntp.js";
import type { Spot } from "./types.js";
import { writeCache } from "./cache-storage.js";

const keyPair = promisify(generateKeyPair);
export const identitySchema = z
  .object({
    name: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9 _.\-]{1,49}$/),
  })
  .strict();
export const commentSchema = z
  .object({
    requestId: z.uuid(),
    body: z
      .string()
      .trim()
      .min(2)
      .max(10240)
      .refine(
        (value) => value.replace(/\r\n|\r|\n/g, "\r\n").length <= 10240,
        "Comment is too long after encoding line breaks",
      )
      .refine(
        (value) => !/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/.test(value),
        "Use Latin-1 characters for Spotnet comments",
      )
      .refine(
        (value) =>
          value.split(/\r\n|\r|\n/).every((line) => line.length <= 900),
        "Comment lines must not exceed 900 characters",
      ),
    rating: z.number().int().min(0).max(10),
  })
  .strict();
export type CommentInput = z.infer<typeof commentSchema>;
export class PostingNotSentError extends Error {}
export type PostingStatus =
  "pending" | "accepted" | "rejected" | "unknown" | "failed";
export interface PostingResult {
  requestId: string;
  messageId: string;
  status: PostingStatus;
  body: string;
  rating: number;
  poster: string;
  createdAt: string;
  nntpCode?: number | null;
}
async function privatePem() {
  const pair = await keyPair("rsa", { modulusLength: 2048 });
  return pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}
export function publicParts(pem: string) {
  const key = createPublicKey(pem).export({ format: "jwk" });
  return {
    modulus: Buffer.from(key.n!, "base64url").toString("base64"),
    exponent: Buffer.from(key.e!, "base64url").toString("base64"),
  };
}
export function keyXml(pem: string) {
  const { modulus, exponent } = publicParts(pem);
  return `<RSAKeyValue><Modulus>${modulus}</Modulus><Exponent>${exponent}</Exponent></RSAKeyValue>`;
}
export function signature(pem: string, text: string) {
  return sign("RSA-SHA1", Buffer.from(text, "latin1"), createPrivateKey(pem))
    .toString("base64")
    .replaceAll("/", "-s")
    .replaceAll("+", "-p");
}
/** The classic five-part comment ID embeds the score and targets one spot. */
export async function commentId(spotId: string, rating?: number) {
  if (!/^[A-Za-z0-9_-]{1,150}@spot\.net$/.test(spotId))
    throw new ContentError(
      400,
      "This spot ID does not support classic Spotnet replies",
    );
  const prefix = `${spotId.split("@")[0]}.${rating === undefined ? "" : `${rating}.`}${randomBytes(12).toString("hex")}.`;
  for (let n = 0; n < 2000000; n++) {
    const id = `${prefix}${n}@spot.net`;
    if (createHash("sha1").update(`<${id}>`).digest().readUInt16BE(0) === 0)
      return id;
    if (n % 2048 === 0) await setImmediate();
  }
  throw new ContentError(503, "Proof of work timed out; try again");
}
export function commentArticle(input: {
  id: string;
  spotId: string;
  title: string;
  body: string;
  rating: number;
  name: string;
  userKey: string;
  serverKey: string;
  group: string;
  date: Date;
}) {
  const { id, spotId, body, rating, name, userKey, serverKey, group, date } =
    input;
  identitySchema.parse({ name });
  if (!/^[A-Za-z0-9.+_-]{1,200}$/.test(group) || /[\r\n<>\s]/.test(id + spotId))
    throw new Error("Invalid article headers");
  // Bind the text and author as supported by the original verifyComment's second signature form.
  const title = input.title
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "?")
    .slice(0, 200);
  return [
    `From: ${name} <${posterIdentity(publicParts(userKey).modulus).spotterId}@spot.net>`,
    `Subject: Re: ${title}`,
    `Newsgroups: ${group}`,
    `Message-ID: <${id}>`,
    `References: <${spotId}>`,
    `Date: ${date.toUTCString()}`,
    `X-User-Rating: ${rating}`,
    "X-Newsreader: SWebNext",
    "X-No-Archive: yes",
    "Content-Type: text/plain; charset=ISO-8859-1",
    "Content-Transfer-Encoding: 8bit",
    `X-User-Signature: ${signature(userKey, `<${id}>${body}\r\n${name}`)}`,
    `X-User-Key: ${keyXml(userKey)}`,
    `X-Server-Signature: ${signature(serverKey, `<${id}>`)}`,
    `X-Server-Key: ${keyXml(serverKey)}`,
    "",
    body,
  ].join("\r\n");
}

export class PostingService {
  private box: SecretBox;
  constructor(
    private pool: pg.Pool,
    secret: string,
    private deliver: (build: (group: string) => string) => Promise<void>,
  ) {
    this.box = new SecretBox(secret, "swebnext-posting");
  }
  async identity(userId: number) {
    const row = (
      await this.pool.query(
        'SELECT name,spotter_id AS "spotterId" FROM posting_identities WHERE user_id=$1',
        [userId],
      )
    ).rows[0];
    return row ?? null;
  }
  async saveIdentity(userId: number, name: string) {
    identitySchema.parse({ name });
    const existing = await this.identity(userId);
    if (!existing) {
      const pem = await privatePem();
      await this.pool.query(
        "INSERT INTO posting_identities(user_id,name,encrypted,spotter_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO NOTHING",
        [
          userId,
          name,
          this.box.seal(pem),
          posterIdentity(publicParts(pem).modulus).spotterId,
        ],
      );
    }
    await this.pool.query(
      "UPDATE posting_identities SET name=$2 WHERE user_id=$1",
      [userId, name],
    );
    return this.identity(userId);
  }
  async recent(userId: number, spotId: string): Promise<PostingResult[]> {
    return (
      await this.pool.query(
        `SELECT request_id AS "requestId",message_id AS "messageId",status,nntp_code AS "nntpCode",body,rating,poster,created_at AS "createdAt" FROM posted_comments WHERE user_id=$1 AND spot_id=$2 ORDER BY created_at DESC LIMIT 20`,
        [userId, spotId],
      )
    ).rows;
  }
  async signingIdentity(userId: number) {
    const row = (
      await this.pool.query(
        "SELECT name,encrypted FROM posting_identities WHERE user_id=$1",
        [userId],
      )
    ).rows[0];
    if (!row)
      throw new ContentError(
        409,
        "Create your Spotnet identity in account settings first",
      );
    return {
      name: row.name as string,
      userKey: z.string().parse(this.box.open(row.encrypted)),
      serverKey: await this.serverKey(),
    };
  }
  private async serverKey() {
    let row = (
      await this.pool.query(
        "SELECT encrypted FROM posting_server_key WHERE id=1",
      )
    ).rows[0];
    if (!row) {
      await this.pool.query(
        "INSERT INTO posting_server_key(id,encrypted) VALUES(1,$1) ON CONFLICT DO NOTHING",
        [this.box.seal(await privatePem())],
      );
      row = (
        await this.pool.query(
          "SELECT encrypted FROM posting_server_key WHERE id=1",
        )
      ).rows[0];
    }
    return z.string().parse(this.box.open(row.encrypted));
  }
  async post(
    userId: number,
    spot: Spot,
    raw: CommentInput,
  ): Promise<PostingResult> {
    const input = commentSchema.parse(raw);
    const body = input.body.replace(/\r\n|\r|\n/g, "\r\n");
    const client = await this.pool.connect();
    let id: string, name: string, userKey: string;
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM owner_account WHERE id=$1 FOR UPDATE",
        [userId],
      );
      const existing = (
        await client.query(
          `SELECT request_id AS "requestId",message_id AS "messageId",spot_id,status,nntp_code AS "nntpCode",body,rating,poster,created_at AS "createdAt" FROM posted_comments WHERE user_id=$1 AND request_id=$2`,
          [userId, input.requestId],
        )
      ).rows[0];
      if (existing) {
        if (
          existing.spot_id !== spot.messageId ||
          existing.body !== body ||
          existing.rating !== input.rating
        )
          throw new ContentError(
            409,
            "Submission ID already used for another comment",
          );
        await client.query("COMMIT");
        const { spot_id: _, ...result } = existing;
        return result;
      }
      const recent = await client.query(
        "SELECT 1 FROM posted_comments WHERE user_id=$1 AND created_at>now()-interval '1 minute' LIMIT 1",
        [userId],
      );
      if (recent.rowCount)
        throw new ContentError(
          429,
          "Wait one minute before posting another comment",
        );
      const identity = (
        await client.query(
          "SELECT name,encrypted FROM posting_identities WHERE user_id=$1",
          [userId],
        )
      ).rows[0];
      if (!identity)
        throw new ContentError(
          409,
          "Create your Spotnet identity in account settings first",
        );
      name = identity.name;
      userKey = z.string().parse(this.box.open(identity.encrypted));
      id = await commentId(spot.messageId, input.rating);
      await client.query(
        "INSERT INTO posted_comments(user_id,request_id,spot_id,message_id,body,rating,poster,status) VALUES($1,$2,$3,$4,$5,$6,$7,'pending')",
        [userId, input.requestId, spot.messageId, id, body, input.rating, name],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    let status: PostingStatus = "unknown";
    let nntpCode: number | null = null;
    const now = new Date();
    let dispatchStarted = false;
    try {
      const serverKey = await this.serverKey();
      dispatchStarted = true;
      await this.deliver((group) =>
        commentArticle({
          id,
          spotId: spot.messageId,
          title: spot.title,
          body,
          rating: input.rating,
          name,
          userKey,
          serverKey,
          group,
          date: now,
        }),
      );
      status = "accepted";
    } catch (error) {
      // Explicit protocol rejection is definitive; network failure may follow acceptance.
      if (!dispatchStarted || error instanceof PostingNotSentError)
        status = "failed";
      else if (error instanceof NntpError) {
        status = "rejected";
        nntpCode = error.code;
      }
    }
    await this.pool.query(
      "UPDATE posted_comments SET status=$3,nntp_code=$4 WHERE user_id=$1 AND request_id=$2",
      [userId, input.requestId, status, nntpCode],
    );
    if (status === "accepted") {
      await this.pool.query(
        "INSERT INTO comment_headers(message_id,spot_id,posted_at,rating) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [id, spot.messageId, now, input.rating],
      );
      await writeCache(
        this.pool,
        "INSERT INTO comment_bodies(message_id,data) VALUES($1,$2) ON CONFLICT(message_id) DO UPDATE SET data=EXCLUDED.data,fetched_at=now()",
        [
          id,
          {
            messageId: id,
            poster: name,
            body,
            postedAt: now.toISOString(),
            rating: input.rating,
          },
        ],
      );
    }
    return {
      requestId: input.requestId,
      messageId: id,
      body,
      rating: input.rating,
      poster: name,
      status,
      nntpCode,
      createdAt: now.toISOString(),
    };
  }
}
