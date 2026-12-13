import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { dateTime } from "./format";
type Entry = {
  id: string;
  action: "hide" | "restore" | "dismiss";
  createdAt: string;
  administrator: string;
  messageId: string;
  title: string;
  reason: string;
};
export function ModerationLog({ revision }: { revision: number }) {
  const [open, setOpen] = useState(false),
    [offset, setOffset] = useState(0),
    [action, setAction] = useState("");
  const [data, setData] = useState<{ items: Entry[]; hasMore: boolean } | null>(
      null,
    ),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open) return;
    const c = new AbortController();
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ offset: String(offset) });
    if (action) params.set("action", action);
    api<{ items: Entry[]; hasMore: boolean }>(`/moderation/log?${params}`, {
      signal: c.signal,
    })
      .then((r) => {
        if (!c.signal.aborted) setData(r);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [open, offset, action, revision]);
  return (
    <details
      className="settings-card"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{t("Moderation history")}</summary>
      <p>
        {t("Administrator decisions, with the original report and exact time.")}
      </p>
      <label>
        {t("Action")}
        <select
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setOffset(0);
            setData(null);
          }}
        >
          <option value="">{t("All actions")}</option>
          <option value="hide">{t("Hidden")}</option>
          <option value="restore">{t("Restored")}</option>
          <option value="dismiss">{t("Dismissed")}</option>
        </select>
      </label>
      {loading && <p role="status">{t("Laden…")}</p>}
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {data?.items.map((entry) => (
        <article className="moderation-report" key={entry.id}>
          <h3>{entry.title}</h3>
          <p>
            <strong>
              {entry.action === "hide"
                ? t("Hidden")
                : entry.action === "restore"
                  ? t("Restored")
                  : t("Dismissed")}
            </strong>{" "}
            · {entry.administrator} ·{" "}
            <time dateTime={entry.createdAt}>
              {dateTime(entry.createdAt, true)}
            </time>
          </p>
          <p className="post-description">{entry.reason}</p>
          <code>{entry.messageId}</code>
        </article>
      ))}
      {!loading && data && !data.items.length && (
        <p>{t("No moderation actions found.")}</p>
      )}
      <div className="library-tool-row">
        <button
          disabled={loading || !offset}
          onClick={() => setOffset((n) => Math.max(0, n - 50))}
        >
          {t("Vorige")}
        </button>
        <button
          disabled={loading || !data?.hasMore}
          onClick={() => setOffset((n) => n + 50)}
        >
          {t("Volgende")}
        </button>
      </div>
    </details>
  );
}
