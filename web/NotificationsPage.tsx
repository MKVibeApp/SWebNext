import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { dateTime } from "./format";
import type { SavedQuery } from "./LibraryTools";
type Notice = {
  id: number;
  name: string;
  query: SavedQuery;
  matches: number;
  read: boolean;
  mailState?: string;
  createdAt: string;
};
export function NotificationsPage({
  onApply,
}: {
  onApply: (q: SavedQuery) => void;
}) {
  const [items, setItems] = useState<Notice[]>([]),
    [offset, setOffset] = useState(0),
    [unread, setUnread] = useState(0),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const c = new AbortController();
    setBusy(true);
    api<{ items: Notice[]; unread: number }>(
      `/library/notifications?offset=${offset}`,
      { signal: c.signal },
    )
      .then((r) => {
        setItems(r.items);
        setUnread(r.unread);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [offset, revision]);
  async function mark(id?: number) {
    setBusy(true);
    try {
      await api("/library/notifications/read", {
        method: "PUT",
        body: JSON.stringify(id ? { id } : {}),
      });
      setRevision((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <div className="page-heading">
        <h1>
          {t("Notifications")} · {unread}
        </h1>
        <button
          className="secondary"
          disabled={busy}
          onClick={() => setRevision((n) => n + 1)}
        >
          {t("Refresh")}
        </button>
      </div>
      <p>
        {t(
          "Enable notifications on a saved filter to hear about newly indexed matching spots. Existing spots are not included.",
        )}
      </p>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {items.map((n) => (
        <article className="settings-card" key={n.id}>
          <h2>
            {n.name}
            {!n.read ? " •" : ""}
          </h2>
          <p>
            {t("{0} new matching spots", { 0: n.matches })} ·{" "}
            {dateTime(n.createdAt)}
            {n.mailState && n.mailState !== "disabled" && (
              <>
                {" "}
                · {t("Email delivery")}: {t(n.mailState)}
              </>
            )}
          </p>
          <button
            disabled={busy}
            onClick={() => {
              void mark(n.id);
              onApply(n.query);
              window.location.hash = "";
            }}
          >
            {t("Open saved search")}
          </button>
          {!n.read && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void mark(n.id)}
            >
              {t("Mark as read")}
            </button>
          )}
        </article>
      ))}
      {!items.length && !busy && <p>{t("No notifications yet.")}</p>}
      <div className="pagination">
        <button
          disabled={busy || offset === 0}
          onClick={() => setOffset((n) => Math.max(0, n - 50))}
        >
          {t("Previous")}
        </button>
        <button
          disabled={busy || items.length < 50}
          onClick={() => setOffset((n) => n + 50)}
        >
          {t("Next")}
        </button>
        <button disabled={busy || !unread} onClick={() => void mark()}>
          {t("Mark all notifications as read")}
        </button>
      </div>
    </section>
  );
}
