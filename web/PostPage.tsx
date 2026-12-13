import { WithdrawSpot } from "./WithdrawSpot";
import { SpotMetadata } from "./SpotMetadata";
import { CommentComposer } from "./CommentComposer";
import { IdentityBlocks } from "./IdentityBlocks";
import { t, message as msg, type Message } from "./i18n";
import { downloadClientName } from "./download-client-name";
import { ReportSpot } from "./ModerationPage";
import { PostImage } from "./PostImage";
import { SpotText } from "./SpotText";
import { useEffect, useRef, useState } from "react";
import type { Spot, SpotDetails, CommentPage } from "../src/types";
import { categories } from "../src/types";
import { api } from "./api";
import { bytes, date } from "./format";

function safeLink(value: string) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export function PostPage({
  id,
  onModeration,
  onRead,
  backHref = "#",
}: {
  id: string;
  onModeration: () => void;
  onRead?: () => void;
  backHref?: string;
}) {
  const [client, setClient] = useState<{ enabled: boolean; type: string }>({
    enabled: false,
    type: "disabled",
  });
  const [sending, setSending] = useState(false);
  const [sendMessage, setSendMessage] = useState<Message>("");
  const [sendError, setSendError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setSendMessage("");
    setSendError("");
    api<{ enabled: boolean; type: string }>("/download-client", {
      signal: controller.signal,
    })
      .then(setClient)
      .catch(() => {});
    return () => controller.abort();
  }, [id]);
  async function send() {
    setSending(true);
    setSendMessage("");
    setSendError("");
    try {
      const result = await api<{ jobId: string }>(
        `/spots/${encodeURIComponent(id)}/send`,
        { method: "POST" },
      );
      setSendMessage(
        msg("Accepted by download client (job {0}).", { 0: result.jobId }),
      );
    } catch (e) {
      setSendError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  const [spot, setSpot] = useState<Spot | null>(null);
  const [details, setDetails] = useState<SpotDetails | null>(null);
  const [detailError, setDetailError] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [comments, setComments] = useState<CommentPage | null>(null);
  const [commentError, setCommentError] = useState("");
  const [commentLoading, setCommentLoading] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [commentRefresh, setCommentRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [id]);
  useEffect(() => {
    const controller = new AbortController();
    const base = `/spots/${encodeURIComponent(id)}`;
    setLoading(true);
    setReady(false);
    setError("");
    setDetailError("");
    setDetails(null);
    setImageFailed(false);
    setComments(null);
    setOffset(0);
    api<Spot>(base, { signal: controller.signal })
      .then(async (value) => {
        setSpot(value);
        onRead?.();
        try {
          setDetails(
            await api<SpotDetails>(`${base}/details`, {
              signal: controller.signal,
            }),
          );
        } catch (error) {
          if (!controller.signal.aborted)
            setDetailError((error as Error).message);
        }
        if (!controller.signal.aborted) setReady(true);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, refresh]);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    setCommentLoading(true);
    setCommentError("");
    api<CommentPage>(
      `/spots/${encodeURIComponent(id)}/comments?offset=${offset}`,
      { signal: controller.signal },
    )
      .then((page) =>
        setComments((previous) => ({
          ...page,
          items:
            offset && previous
              ? [...previous.items, ...page.items]
              : page.items,
        })),
      )
      .catch((error) => {
        if (!controller.signal.aborted) setCommentError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setCommentLoading(false);
      });
    return () => controller.abort();
  }, [id, ready, offset, commentRefresh]);
  const hasImage =
    details && (details.image.segments.length || details.image.url);
  return (
    <article className="post-page">
      <a className="back-link" href={backHref}>
        {t(
          backHref === "#downloads"
            ? "← Back to my downloads"
            : "← Back to discoveries",
        )}
      </a>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      <div className="page-heading">
        <div>
          <p className="eyebrow">
            {t(spot ? (categories[spot.category] ?? "POST") : "POST")}
          </p>
          <h1 ref={heading} tabIndex={-1}>
            {details?.title || spot?.title || t("Opening post…")}
          </h1>
          {spot && (
            <p className="muted">
              {t("Shared by")} <strong>{spot.poster}</strong> ·{" "}
              {date(spot.postedAt)} · {bytes(spot.size)}
            </p>
          )}
        </div>
      </div>
      <div className="post-layout">
        <section className="post-content">
          {loading && (
            <div className="loading-panel" role="status">
              {t("Retrieving post details…")}
            </div>
          )}
          {detailError && (
            <div className="error" role="alert">
              {t(detailError)}{" "}
              <button onClick={() => setRefresh((n) => n + 1)}>
                {t("Try again")}
              </button>
            </div>
          )}
          {hasImage && !imageFailed && (
            <PostImage
              key={id}
              src={`/api/spots/${encodeURIComponent(id)}/image`}
              alt={t("Image for {0}", {
                0: details.title || spot?.title || "",
              })}
              onError={() => setImageFailed(true)}
            />
          )}
          {imageFailed && (
            <p className="muted">
              {t("The post image is unavailable from its source.")}
            </p>
          )}
          {details && (
            <>
              <h2>{t("About this post")}</h2>
              <div className="post-description">
                <SpotText
                  text={details.description || t("No description provided.")}
                />
              </div>
              {details.previousMessageIds.length > 0 && (
                <nav aria-label={t("Previous versions")}>
                  <h3>{t("Previous versions")}</h3>
                  {details.previousMessageIds.map((previous) => (
                    <p key={previous}>
                      <a href={`#post=${encodeURIComponent(previous)}`}>
                        {previous}
                      </a>
                    </p>
                  ))}
                </nav>
              )}
              {safeLink(details.website) && (
                <a
                  className="external-link"
                  href={safeLink(details.website)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("Visit website ↗")}
                </a>
              )}
            </>
          )}
        </section>
        <aside className="post-meta">
          <p className="eyebrow">{t("POST INFORMATION")}</p>
          {spot && (
            <dl>
              <dt>{t("Category")}</dt>
              <dd>{t(categories[spot.category] ?? "Post")}</dd>
              <dt>{t("Size")}</dt>
              <dd>{bytes(spot.size)}</dd>
              <dt>{t("Poster")}</dt>
              <dd>{spot.poster}</dd>
              <dt>{t("Posted")}</dt>
              <dd>{date(spot.postedAt)}</dd>
              <dt>{t("Tag")}</dt>
              <dd>{spot.tag || "—"}</dd>
              <dt>{t("Signature")}</dt>
              <dd>
                {details
                  ? details.verified
                    ? t("Verified")
                    : t("Not verified")
                  : spot.verification === "signature"
                    ? t("Header verified")
                    : spot.verification === "legacy"
                      ? t("Legacy unsigned header")
                      : t("Proof of work only")}
              </dd>
              <dt>{t("Message ID")}</dt>
              <dd className="message-id">{id}</dd>
            </dl>
          )}
          {spot && <SpotMetadata id={id} />}
          {spot && <WithdrawSpot id={id} />}
          {spot && (
            <a
              className="primary nzb-download"
              href={`/api/spots/${encodeURIComponent(id)}/nzb`}
            >
              {t("Download NZB ↓")}
            </a>
          )}
          {spot && client.enabled && (
            <button
              className="secondary nzb-download"
              disabled={sending || Boolean(sendMessage)}
              onClick={send}
            >
              {sending
                ? t("Sending…")
                : t("Send to {0}", { 0: downloadClientName(client.type) })}
            </button>
          )}
          {sendMessage && (
            <p className="success" role="status">
              {t(sendMessage)}
            </p>
          )}
          {sendError && (
            <p className="error" role="alert">
              {t(sendError)}
            </p>
          )}
          {spot && (
            <>
              <IdentityBlocks spot={spot} onChange={onModeration} />
              <ReportSpot
                id={id}
                poster={spot.poster}
                onChange={onModeration}
              />
            </>
          )}
        </aside>
      </div>
      <section className="comments-panel">
        <div className="section-heading">
          <h2>
            {t("Comments")}{" "}
            {comments && <span className="count-badge">{comments.total}</span>}
          </h2>
          <button
            className="secondary"
            disabled={commentLoading || !ready}
            onClick={() => {
              setOffset(0);
              setCommentRefresh((n) => n + 1);
            }}
          >
            {t("↻ Refresh comments")}
          </button>
        </div>
        {spot && (
          <CommentComposer
            key={id}
            id={id}
            onPosted={() => {
              setOffset(0);
              setCommentRefresh((n) => n + 1);
            }}
          />
        )}
        {commentError && (
          <p className="error" role="alert">
            {t(commentError)}
          </p>
        )}
        {comments?.items.map((comment) => (
          <article className="comment" key={comment.messageId}>
            <div className="avatar">
              {comment.poster.slice(0, 1).toUpperCase()}
            </div>
            <div>
              <div className="comment-heading">
                <strong>{comment.poster}</strong>
                <time dateTime={comment.postedAt}>
                  {date(comment.postedAt)}
                </time>
                {comment.rating > 0 && (
                  <span className="rating">★ {comment.rating}/10</span>
                )}
              </div>
              <p className="post-description">
                <SpotText text={comment.body} />
              </p>
            </div>
          </article>
        ))}
        {commentLoading && (
          <p className="muted" role="status">
            {t("Retrieving and verifying comments…")}
          </p>
        )}
        {!commentLoading &&
          !commentError &&
          comments &&
          !comments.items.length && (
            <p className="muted">
              {!comments.indexed
                ? t(
                    "The worker is indexing comments. Refresh after the first comment batch completes.",
                  )
                : comments.total
                  ? t(
                      "No verified comments in this page. More indexed comments may be available below.",
                    )
                  : t(
                      "No comments indexed for this post yet. Older comments appear as history retrieval progresses.",
                    )}
            </p>
          )}
        {comments?.nextOffset !== null &&
          comments?.nextOffset !== undefined && (
            <button
              className="secondary"
              disabled={commentLoading}
              onClick={() => setOffset(comments.nextOffset!)}
            >
              {t("Load more comments")}
            </button>
          )}
      </section>
    </article>
  );
}
