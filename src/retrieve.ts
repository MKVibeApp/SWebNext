import {
  parseReportOverview,
  parseNoticeOverview,
} from "./incoming-moderation.js";
import type pg from "pg";
import type { WorkerConfig } from "./config.js";
import { saveBatch, readRetrievalSince } from "./database.js";
import { NntpClient } from "./nntp.js";
import { parseOverview } from "./spotnet.js";
import type { Spot } from "./types.js";
import { parseCommentOverview } from "./content-parsing.js";
import {
  retrievalWindow,
  overviewSince,
  type RetrievalCheckpoint,
} from "./retrieval-window.js";

export async function retrieve(
  pool: pg.Pool,
  config: WorkerConfig,
  signal: AbortSignal,
  report = console.log,
  kind: "spots" | "comments" | "reports" = "spots",
) {
  const database = await pool.connect();
  const group =
    kind === "reports"
      ? config.NNTP_REPORT_GROUP
      : kind === "comments"
        ? config.NNTP_COMMENT_GROUP
        : config.NNTP_GROUP;
  const source = `${config.NNTP_HOST}:${config.NNTP_PORT}/${group}`;
  let nntp: NntpClient | undefined;
  let locked = false;
  const close = () => nntp?.close();
  try {
    const lock = await database.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [source],
    );
    locked = lock.rows[0]!.locked;
    if (!locked || signal.aborted) return;
    nntp = new NntpClient({
      host: config.NNTP_HOST,
      port: config.NNTP_PORT,
      tls: config.NNTP_TLS,
      starttls: config.NNTP_STARTTLS,
      username: config.NNTP_USERNAME,
      password: config.NNTP_PASSWORD,
    });
    signal.addEventListener("abort", close, { once: true });
    await nntp.authenticate(config.NNTP_USERNAME, config.NNTP_PASSWORD);
    const { low, high } = await nntp.group(group);
    if (high === 0 || high < low) return;
    const state = await database.query<RetrievalCheckpoint>(
      "SELECT last_article, initial_since FROM retrieval_state WHERE group_name=$1",
      [source],
    );
    const since = await readRetrievalSince(database, config.RETRIEVE_SINCE);
    const window = retrievalWindow(
      low,
      high,
      config.RETRIEVE_INITIAL_ARTICLES,
      since,
      state.rows[0],
    );
    if (window.restarting)
      report(
        `Starting history scan for spots dated ${since} or later (UTC); scanning retained headers ${window.first}-${high}. Existing spots are preserved.`,
      );
    let batches = 0;
    for (
      let first = window.first;
      first <= high && !signal.aborted;
      first += config.RETRIEVE_BATCH_SIZE
    ) {
      // Alternate spot and comment history so neither stream blocks the other.
      if (batches++ >= 20) return true;
      if (
        (await readRetrievalSince(database, config.RETRIEVE_SINCE)) !== since
      ) {
        report("Retrieval settings changed; restarting from the new settings.");
        return true;
      }
      const last = Math.min(high, first + config.RETRIEVE_BATCH_SIZE - 1);
      const lines = await nntp.overview(first, last);
      const eligible = lines.filter((line) =>
        overviewSince(line, window.cutoff),
      );
      const spots =
        kind === "spots"
          ? eligible
              .map((line) => parseOverview(line))
              .filter((spot): spot is Spot => spot !== null)
          : [];
      const comments =
        kind === "comments"
          ? eligible
              .map(parseCommentOverview)
              .filter((comment) => comment !== null)
          : [];
      const reports =
        kind === "reports"
          ? eligible.map(parseReportOverview).filter((x) => x !== null)
          : [];
      const notices =
        kind === "spots"
          ? eligible.map(parseNoticeOverview).filter((x) => x !== null)
          : [];
      signal.throwIfAborted();
      // Advance only after a complete response and the insert transaction succeeds.
      await saveBatch(
        database,
        source,
        last,
        spots,
        since || null,
        comments,
        reports,
        notices,
      );
      report(
        `Retrieved ${group} ${first}-${last}: ${spots.length + comments.length + reports.length + notices.length} accepted, ${eligible.length - spots.length - comments.length - reports.length - notices.length} skipped, ${lines.length - eligible.length} excluded by date`,
      );
    }
  } finally {
    signal.removeEventListener("abort", close);
    nntp?.close();
    try {
      if (locked)
        await database.query("SELECT pg_advisory_unlock(hashtext($1))", [
          source,
        ]);
    } finally {
      database.release();
    }
  }
}
