import type pg from "pg";
import { z } from "zod";
import {
  PostingService,
  PostingNotSentError,
  commentId,
  commentSchema,
  keyXml,
  signature,
  publicParts,
} from "./posting.js";
import { posterIdentity } from "./spotnet.js";
import { ContentError } from "./content.js";
import { NntpError } from "./nntp.js";
import type { Spot } from "./types.js";
export const spamReportSchema = z
  .object({ reason: commentSchema.shape.body.min(3).max(2000) })
  .strict();
export interface SpamReport {
  messageId: string;
  reason: string;
  status: string;
  nntpCode: number | null;
  createdAt: string;
}
export function reportArticle(input: {
  id: string;
  spot: Spot;
  reason: string;
  name: string;
  userKey: string;
  serverKey: string;
  group: string;
  date: Date;
}) {
  const { id, spot, reason, name, userKey, serverKey, group, date } = input;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/.test(group))
    throw new Error("Invalid report group");
  const body = reason.replace(/\r\n|\r|\n/g, "\r\n");
  return [
    `From: ${name} <${posterIdentity(publicParts(userKey).modulus).spotterId}@spot.net>`,
    `Subject: REPORT <${spot.messageId}> ${spot.title.replace(/[^\x20-\x7e\xa0-\xff]/g, "?").slice(0, 200)}`,
    `Message-ID: <${id}>`,
    `References: <${spot.messageId}>`,
    `Newsgroups: ${group}`,
    `Date: ${date.toUTCString()}`,
    "X-Newsreader: SWebNext",
    "X-No-Archive: yes",
    "Content-Type: text/plain; charset=ISO-8859-1",
    "Content-Transfer-Encoding: 8bit",
    `X-User-Key: ${keyXml(userKey)}`,
    `X-User-Signature: ${signature(userKey, `<${id}>`)}`,
    `X-Server-Key: ${keyXml(serverKey)}`,
    `X-Server-Signature: ${signature(serverKey, `<${id}>`)}`,
    "",
    body,
  ].join("\r\n");
}
export function withdrawalArticle(input: Parameters<typeof reportArticle>[0]) {
  const { id, spot, name, userKey, group, date } = input;
  const title = `DISPOSE ${spot.messageId}`;
  const metadata = `12a00.999.10.${Math.floor(date.getTime() / 1000)}.0.0`;
  const modulus = publicParts(userKey)
    .modulus.replaceAll("/", "-s")
    .replaceAll("+", "-p");
  const from = `${name} <${modulus}.\r\n ${signature(userKey, `<${id}>`)}@${metadata}.${signature(userKey, title + metadata + name)}>`;
  return [
    `From: ${from}`,
    `Subject: ${title}`,
    `Message-ID: <${id}>`,
    `Newsgroups: ${group}`,
    `Date: ${date.toUTCString()}`,
    `X-User-Key: ${keyXml(userKey)}`,
    `X-User-Signature: ${signature(userKey, `<${id}>`)}`,
    "X-Newsreader: SWebNext",
    "Content-Type: text/plain; charset=ISO-8859-1",
    "",
    "Author withdrawal",
  ].join("\r\n");
}
const fields =
  'message_id AS "messageId",reason,status,nntp_code AS "nntpCode",created_at AS "createdAt"';
export class SpamReports {
  constructor(
    private pool: pg.Pool,
    private posting: PostingService,
    private group: () => Promise<string>,
    private deliver: (article: string) => Promise<void>,
    private mode: "report" | "withdrawal" = "report",
  ) {}
  private query(
    client: pg.Pool | pg.PoolClient,
    sql: string,
    values?: unknown[],
  ) {
    return client.query(
      this.mode === "withdrawal"
        ? sql.replaceAll("usenet_reports", "spot_withdrawals")
        : sql,
      values,
    );
  }
  async eligible(userId: number, spot: Spot) {
    if (!(await this.posting.identity(userId))) return false;
    const identity = await this.posting.signingIdentity(userId);
    const age = Date.now() - Date.parse(spot.postedAt);
    return (
      spot.verification === "signature" &&
      spot.posterKey ===
        posterIdentity(publicParts(identity.userKey).modulus).posterKey &&
      age >= 0 &&
      age <= 5 * 86400000
    );
  }

  async get(userId: number, spotId: string): Promise<SpamReport | null> {
    await this.query(
      this.pool,
      "UPDATE usenet_reports SET status='unknown' WHERE user_id=$1 AND spot_id=$2 AND status='pending' AND attempted_at<now()-interval '5 minutes'",
      [userId, spotId],
    );
    return (
      (
        await this.query(
          this.pool,
          `SELECT ${fields} FROM usenet_reports WHERE user_id=$1 AND spot_id=$2`,
          [userId, spotId],
        )
      ).rows[0] ?? null
    );
  }
  async post(userId: number, spot: Spot, raw: { reason: string }) {
    const { reason } = spamReportSchema.parse(raw);
    if (this.mode === "withdrawal" && !(await this.eligible(userId, spot)))
      throw new ContentError(
        403,
        "Only the original signing identity can withdraw a spot within five days",
      );
    const identity = await this.posting.signingIdentity(userId),
      group = await this.group();
    const c = await this.pool.connect();
    let article: string;
    try {
      await this.query(c, "BEGIN");
      await this.query(
        c,
        "SELECT id FROM owner_account WHERE id=$1 FOR UPDATE",
        [userId],
      );
      const existing = (
        await this.query(
          c,
          "SELECT * FROM usenet_reports WHERE user_id=$1 AND spot_id=$2 FOR UPDATE",
          [userId, spot.messageId],
        )
      ).rows[0];
      if (existing && existing.reason !== reason)
        throw new ContentError(
          409,
          "This spot already has a report with a different reason",
        );
      if (existing && !["failed", "rejected"].includes(existing.status)) {
        await this.query(c, "COMMIT");
        return this.get(userId, spot.messageId);
      }
      if (
        (
          await this.query(
            c,
            "SELECT 1 FROM usenet_reports WHERE user_id=$1 AND attempted_at>now()-interval '1 minute'",
            [userId],
          )
        ).rowCount
      )
        throw new ContentError(
          429,
          "Wait one minute before sending another spam report",
        );
      if (existing) {
        article = existing.article;
        await this.query(
          c,
          "UPDATE usenet_reports SET status='pending',attempted_at=now(),nntp_code=NULL WHERE user_id=$1 AND spot_id=$2",
          [userId, spot.messageId],
        );
      } else {
        const id = await commentId(spot.messageId);
        article = (
          this.mode === "withdrawal" ? withdrawalArticle : reportArticle
        )({
          id,
          spot,
          reason,
          ...identity,
          group,
          date: new Date(),
        });
        await this.query(
          c,
          "INSERT INTO usenet_reports(user_id,spot_id,message_id,reason,article,status) VALUES($1,$2,$3,$4,$5,'pending')",
          [userId, spot.messageId, id, reason, article],
        );
      }
      await this.query(c, "COMMIT");
    } catch (e) {
      await this.query(c, "ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
    let status = "accepted",
      code: number | null = null;
    try {
      await this.deliver(article);
    } catch (e) {
      status =
        e instanceof NntpError
          ? "rejected"
          : e instanceof PostingNotSentError
            ? "failed"
            : "unknown";
      if (e instanceof NntpError) code = e.code;
    }
    await this.query(
      this.pool,
      "UPDATE usenet_reports SET status=$3,nntp_code=$4,article=CASE WHEN $3='accepted' THEN NULL ELSE article END WHERE user_id=$1 AND spot_id=$2",
      [userId, spot.messageId, status, code],
    );
    return this.get(userId, spot.messageId);
  }
}
