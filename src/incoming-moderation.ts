import type pg from "pg";
import { parseOverview, trustedHeaderSignature } from "./spotnet.js";

export interface IncomingReport {
  messageId: string;
  spotId: string;
  reporter: string;
  postedAt: string;
}
export interface IncomingNotice {
  messageId: string;
  spotId: string;
  command: string;
  authority: "moderator" | "author";
  posterKey: string | null;
  postedAt: string;
}
const idPattern = /^[^\s<>\x00-\x1f]{1,990}@[^\s<>\x00-\x1f]+$/;
function validId(id: string) {
  return id.length <= 998 && idPattern.test(id);
}
// Classic report headers are references, not authenticated votes. Never use these to hide a spot.
export function parseReportOverview(line: string): IncomingReport | null {
  const fields = line.split("\t");
  if (fields.length < 8) return null;
  const match = /^REPORT <([^<>]+)> .+/i.exec(fields[1] ?? "");
  const id = /^<([^<>]+)>$/.exec(fields[4] ?? "")?.[1];
  const stamp = Date.parse(fields[3] ?? "");
  const reporter = fields[2] ?? "";
  if (
    !match ||
    !id ||
    !validId(id) ||
    !validId(match[1]!) ||
    id === match[1] ||
    !Number.isFinite(stamp) ||
    !reporter ||
    reporter.length > 1000
  )
    return null;
  return {
    messageId: id,
    spotId: match[1]!,
    reporter,
    postedAt: new Date(stamp).toISOString(),
  };
}
export function parseNoticeOverview(line: string): IncomingNotice | null {
  const fields = line.split("\t");
  const match =
    /^(DELETE|DISPOSE|REMOVE)\s+(?:<([^<>\s]+)>|([^<>\s]+))(?:\s|$)/i.exec(
      fields[1] ?? "",
    );
  if (!match) return null;
  const target = match[2] ?? match[3]!;
  if (!validId(target)) return null;
  const spot = parseOverview(line, new Date(), true);
  if (!spot || spot.verification !== "signature" || spot.messageId === target)
    return null;
  const header = /<[^<>@]+@([^<>]+)>$/.exec(fields[2] ?? "")?.[1];
  const keyId = header?.[1];
  const signature = header?.split(".").at(-1) ?? "";
  const title = (fields[1] ?? "").split("|")[0]!.trim();
  const poster = /^(.*?)\s*</.exec(fields[2] ?? "")?.[1]?.trim() ?? "";
  const moderator =
    keyId === "2" &&
    trustedHeaderSignature(
      2,
      title + header!.slice(0, -signature.length - 1) + poster,
      signature,
    );
  if (!moderator && (!["2", "7"].includes(keyId ?? "") || !spot.posterKey))
    return null;
  const signedStamp = header?.split(".")[3];
  const stamp =
    signedStamp && /^\d{1,11}$/.test(signedStamp)
      ? Number(signedStamp) * 1000
      : NaN;
  // Do not turn future-dated notices into valid author withdrawals by clamping dates.
  if (!Number.isFinite(stamp) || stamp > Date.now() + 300000) return null;
  return {
    messageId: spot.messageId,
    spotId: target,
    command: match[1]!.toLowerCase(),
    authority: moderator ? "moderator" : "author",
    posterKey: spot.posterKey ?? null,
    postedAt: new Date(stamp).toISOString(),
  };
}
export function noticeApplies(spot: string, notice: string) {
  return `(${notice}.authority='moderator' OR (${notice}.poster_key=${spot}.poster_key AND ${spot}.verification='signature' AND ${notice}.posted_at>=${spot}.posted_at AND ${notice}.posted_at<=${spot}.posted_at+interval '5 days'))`;
}
export function noticeVisible(alias: string) {
  return `NOT EXISTS(SELECT 1 FROM incoming_notices n WHERE n.spot_id=${alias}.message_id AND ${noticeApplies(alias, "n")} AND NOT EXISTS(SELECT 1 FROM notice_exceptions e WHERE e.spot_id=n.spot_id))`;
}
export async function saveIncoming(
  client: pg.PoolClient,
  reports: IncomingReport[],
  notices: IncomingNotice[],
) {
  if (reports.length)
    await client.query(
      `INSERT INTO incoming_reports(message_id,spot_id,reporter,posted_at) SELECT "messageId","spotId",reporter,"postedAt" FROM jsonb_to_recordset($1::jsonb) AS b("messageId" text,"spotId" text,reporter text,"postedAt" timestamptz) ON CONFLICT DO NOTHING`,
      [JSON.stringify(reports)],
    );
  if (notices.length)
    await client.query(
      `INSERT INTO incoming_notices(message_id,spot_id,command,authority,poster_key,posted_at) SELECT "messageId","spotId",command,authority,"posterKey","postedAt" FROM jsonb_to_recordset($1::jsonb) AS b("messageId" text,"spotId" text,command text,authority text,"posterKey" text,"postedAt" timestamptz) ON CONFLICT DO NOTHING`,
      [JSON.stringify(notices)],
    );
}
export class IncomingModeration {
  constructor(private pool: pg.Pool) {}
  async count(id: string) {
    return (
      await this.pool.query(
        "SELECT count(*)::int AS count FROM incoming_reports WHERE spot_id=$1",
        [id],
      )
    ).rows[0];
  }
  async list(kind: "reports" | "notices", offset: number) {
    if (kind === "reports")
      return {
        items: (
          await this.pool.query(
            `SELECT r.message_id AS "messageId",r.spot_id AS "spotId",r.reporter,r.posted_at AS "postedAt",s.title FROM incoming_reports r LEFT JOIN spots s ON s.message_id=r.spot_id ORDER BY r.posted_at DESC,r.message_id LIMIT 50 OFFSET $1`,
            [offset],
          )
        ).rows,
      };
    return {
      items: (
        await this.pool.query(
          `SELECT n.message_id AS "messageId",n.spot_id AS "spotId",n.command,n.authority,n.posted_at AS "postedAt",s.title,coalesce(${noticeApplies("s", "n")},false) AS applicable,EXISTS(SELECT 1 FROM notice_exceptions e WHERE e.spot_id=n.spot_id) AS allowed FROM incoming_notices n LEFT JOIN spots s ON s.message_id=n.spot_id ORDER BY n.posted_at DESC,n.message_id LIMIT 50 OFFSET $1`,
          [offset],
        )
      ).rows,
    };
  }
  async exception(id: string, allowed: boolean, adminId: number) {
    if (allowed)
      await this.pool.query(
        "INSERT INTO notice_exceptions(spot_id,admin_id) SELECT $1,$2 WHERE EXISTS(SELECT 1 FROM incoming_notices WHERE spot_id=$1) ON CONFLICT(spot_id) DO UPDATE SET admin_id=EXCLUDED.admin_id,updated_at=now()",
        [id, adminId],
      );
    else
      await this.pool.query("DELETE FROM notice_exceptions WHERE spot_id=$1", [
        id,
      ]);
  }
}
