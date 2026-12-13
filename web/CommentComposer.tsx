import { useEffect, useState, type FormEvent } from "react";
import type { PostingResult } from "../src/posting";
import { api, ApiError } from "./api";
import { t } from "./i18n";
import { SpotText } from "./SpotText";
import { dateTime } from "./format";

export function CommentComposer({
  id,
  onPosted,
}: {
  id: string;
  onPosted: () => void;
}) {
  const [identity, setIdentity] = useState<{
    name: string;
    spotterId: string;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [body, setBody] = useState("");
  const [rating, setRating] = useState(0);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [attempted, setAttempted] = useState(false);
  const [items, setItems] = useState<PostingResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/spots/${encodeURIComponent(id)}`;
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      api<{ identity: typeof identity }>("/account/spotnet", {
        signal: abort.signal,
      }),
      api<{ items: PostingResult[] }>(`${base}/submissions`, {
        signal: abort.signal,
      }),
    ])
      .then(([who, history]) => {
        setIdentity(who.identity);
        setItems(history.items);
        setReady(true);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [base]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/.test(body)) {
      setError("Use Latin-1 characters for Spotnet comments");
      return;
    }
    if (body.split(/\r\n|\r|\n/).some((line) => line.length > 900)) {
      setError("Comment lines must not exceed 900 characters");
      return;
    }
    if (body.trim().replace(/\r\n|\r|\n/g, "\r\n").length > 10240) {
      setError("Comment is too long after encoding line breaks");
      return;
    }
    setBusy(true);
    setError("");
    setAttempted(true);
    try {
      const result = await api<PostingResult>(`${base}/comments`, {
        method: "POST",
        body: JSON.stringify({ body, rating, requestId }),
      });
      setItems((previous) => [
        result,
        ...previous.filter((item) => item.requestId !== result.requestId),
      ]);
      if (result.status === "accepted") onPosted();
      setBody("");
      setRating(0);
      setRequestId(crypto.randomUUID());
      setAttempted(false);
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && [400, 401, 403, 404, 429].includes(e.status))
        setAttempted(false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="comment-composer">
      <h3>{t("Write a comment")}</h3>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {ready && !identity && (
        <p>
          <a href="#settings">
            {t("Create your Spotnet identity in account settings first")}
          </a>
        </p>
      )}
      {ready && identity && (
        <form onSubmit={submit}>
          <p>
            {t("Posting as {0} ({1})", {
              0: identity.name,
              1: identity.spotterId,
            })}
          </p>
          <label htmlFor="comment-body">{t("Comment")}</label>
          <textarea
            id="comment-body"
            rows={5}
            minLength={2}
            maxLength={10240}
            required
            value={body}
            disabled={busy || attempted}
            onChange={(event) => setBody(event.target.value)}
          />
          <p className="field-help">
            {t(
              "Spotnet supports Latin-1 text and smiley tags. Emoji are not supported. Keep each line under 900 characters.",
            )}
          </p>
          <label htmlFor="comment-rating">{t("Rating (optional)")}</label>
          <select
            id="comment-rating"
            value={rating}
            disabled={busy || attempted}
            onChange={(event) => setRating(Number(event.target.value))}
          >
            <option value={0}>{t("No rating")}</option>
            {Array.from({ length: 10 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}/10
              </option>
            ))}
          </select>
          <p className="field-help">
            {t(
              "Publishing sends this comment and rating to public Usenet. Published comments cannot be edited or recalled here.",
            )}
          </p>
          <button className="primary" disabled={busy}>
            {busy
              ? t("Sending…")
              : attempted
                ? t("Check submission")
                : t("Publish comment")}
          </button>
          {attempted && !busy && (
            <p>
              {t(
                "The request may have reached the server. Check the same submission before starting another comment.",
              )}
            </p>
          )}
        </form>
      )}
      {items.length > 0 && (
        <details className="submission-history" open>
          <summary>{t("Your recent submissions for this spot")}</summary>
          {items.map((item) => (
            <article className="comment" key={item.requestId}>
              <div>
                <strong>{item.poster}</strong> · {dateTime(item.createdAt)}{" "}
                {item.rating > 0 && <span>★ {item.rating}/10</span>}
                <p role="status">
                  {t(
                    item.status === "accepted"
                      ? "Accepted by your Usenet server; propagation may take time."
                      : item.status === "failed"
                        ? "Nothing was sent. Check your NNTP connection and account settings."
                        : item.status === "rejected"
                          ? "The Usenet server rejected this comment. Check that your account allows posting."
                          : "Delivery is unconfirmed. Do not repost: this comment may already have been accepted.",
                  )}
                </p>
                {item.nntpCode && (
                  <p>{t("NNTP response code: {0}", { 0: item.nntpCode })}</p>
                )}
                <SpotText text={item.body} />
                <code className="message-id">{item.messageId}</code>
              </div>
            </article>
          ))}
        </details>
      )}
    </section>
  );
}
