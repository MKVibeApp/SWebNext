import { useEffect, useRef, useState } from "react";
import type {
  DownloadQueue as Queue,
  QueueAction,
  QueueItem,
} from "../src/download-queue";
import { api } from "./api";
import { t } from "./i18n";
import { bytes, dateTime } from "./format";
export function DownloadQueue({ isAdmin }: { isAdmin: boolean }) {
  const [view, setView] = useState("queue");
  const [scope, setScope] = useState("personal"),
    [offset, setOffset] = useState(0);
  const [queue, setQueue] = useState<Queue | null>(null),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const mutating = useRef(false);
  const endpoint = `/download-client/queue?${new URLSearchParams({ scope, view, offset: String(offset) })}`;
  useEffect(() => {
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (mutating.current || document.hidden) {
        timer = setTimeout(refresh, 10000);
        return;
      }
      setBusy(true);
      try {
        const data = await api<Queue>(endpoint, { signal: c.signal });
        if (!c.signal.aborted && !mutating.current) {
          setQueue(data);
          setError("");
        }
      } catch (e) {
        if (!c.signal.aborted) setError((e as Error).message);
      } finally {
        if (!c.signal.aborted) {
          setBusy(false);
          timer = setTimeout(refresh, 10000);
        }
      }
    }
    void refresh();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [endpoint, revision]);
  async function act(action: QueueAction) {
    if (mutating.current) return;
    if (
      action.action === "remove" &&
      !window.confirm(
        t(
          "Remove this download from the client queue? NZBGet may delete incomplete files according to its cleanup settings. SABnzbd keeps downloaded files.",
        ),
      )
    )
      return;
    mutating.current = true;
    setBusy(true);
    setError("");
    try {
      setQueue(
        await api<Queue>(endpoint, {
          method: "POST",
          body: JSON.stringify(action),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }
  return (
    <section>
      <div className="page-heading">
        <h1>{t("Download queue")}</h1>
        <button
          className="secondary"
          disabled={busy}
          onClick={() => setRevision((n) => n + 1)}
        >
          {t("Refresh")}
        </button>
      </div>
      <p className="muted">
        {t(
          "Shows the selected client's entire queue, including downloads added elsewhere. Updates every 10 seconds while this page is visible.",
        )}
      </p>
      <div className="history-controls">
        <label>
          {t("Client")}
          <select
            value={scope}
            disabled={busy}
            onChange={(e) => {
              setScope(e.target.value);
              setOffset(0);
              setQueue(null);
              setError("");
            }}
          >
            <option value="personal">{t("Mijn downloadclient")}</option>
            {isAdmin && (
              <option value="shared">{t("Gedeelde downloadclient")}</option>
            )}
          </select>
        </label>
        <label>
          {t("View")}
          <select
            value={view}
            disabled={busy}
            onChange={(e) => {
              setView(e.target.value);
              setOffset(0);
              setQueue(null);
              setError("");
            }}
          >
            <option value="queue">{t("Download queue")}</option>
            <option value="history">{t("Client history")}</option>
          </select>
        </label>
        <a className="secondary" href="#settings">
          {t("Settings")}
        </a>
      </div>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {queue && (
        <>
          <p className="muted">
            {queue.type === "sabnzbd" ? "SABnzbd" : "NZBGet"} ·{" "}
            {view === "history"
              ? t("{count} history entries", { count: queue.total })
              : t("{count} queued downloads", { count: queue.total })}
          </p>
          <ul className="download-history-list">
            {queue.items.map((item) => {
              const percent =
                item.size > 0
                  ? Math.max(
                      0,
                      Math.min(
                        100,
                        (100 * (item.size - item.remaining)) / item.size,
                      ),
                    )
                  : 0;
              const state =
                view === "history"
                  ? item.status === "Completed" ||
                    item.status.startsWith("SUCCESS/")
                    ? t("Completed")
                    : item.status === "Failed" ||
                        item.status.startsWith("FAILURE/")
                      ? t("Failed")
                      : item.status.startsWith("DELETED/")
                        ? t("Removed")
                        : item.status.startsWith("WARNING/")
                          ? t("Warning")
                          : t("Processing")
                  : item.paused
                    ? t("Paused")
                    : ["Downloading", "DOWNLOADING"].includes(item.status)
                      ? t("Downloading")
                      : ["Queued", "QUEUED"].includes(item.status)
                        ? t("Queued")
                        : t("Processing");
              return (
                <li key={item.id}>
                  <strong className="history-title">{item.title}</strong>
                  <dl>
                    <div>
                      <dt>{t("Status")}</dt>
                      <dd>{state}</dd>
                    </div>
                    <div>
                      <dt>{t("Category")}</dt>
                      <dd>{item.category || "—"}</dd>
                    </div>
                    <div>
                      <dt>{view === "history" ? t("Size") : t("Remaining")}</dt>
                      <dd>
                        {view === "history" && item.retryable && (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              void act({ id: item.id, action: "retry" })
                            }
                          >
                            {t("Retry failed download")}
                          </button>
                        )}
                        {view === "queue" && (
                          <>{bytes(String(item.remaining))} / </>
                        )}
                        {bytes(String(item.size))}
                      </dd>
                    </div>
                  </dl>
                  {item.completedAt && (
                    <p>
                      {t("Recorded by client")} ·{" "}
                      {dateTime(item.completedAt, true)}
                    </p>
                  )}
                  {view === "history" && item.retryable && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void act({ id: item.id, action: "retry" })}
                    >
                      {t("Retry failed download")}
                    </button>
                  )}
                  {view === "queue" && (
                    <>
                      <div className="queue-progress">
                        <progress
                          max={100}
                          value={percent}
                          aria-label={t("Download progress")}
                        />
                        <span>{Math.round(percent)}%</span>
                      </div>
                      <QueueEdits item={item} busy={busy} act={act} />
                      <div className="settings-actions">
                        <button
                          className="secondary"
                          disabled={busy || !item.controllable}
                          onClick={() =>
                            void act({
                              id: item.id,
                              action: item.paused ? "resume" : "pause",
                            })
                          }
                        >
                          {item.paused ? t("Resume") : t("Pause")}
                        </button>
                        <button
                          className="secondary"
                          disabled={busy || !item.controllable}
                          onClick={() =>
                            void act({ id: item.id, action: "top" })
                          }
                        >
                          {t("Move to top")}
                        </button>
                        <button
                          className="secondary"
                          disabled={busy || !item.controllable}
                          onClick={() =>
                            void act({ id: item.id, action: "remove" })
                          }
                        >
                          {t("Remove from queue")}
                        </button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {!queue.items.length && (
            <p className="empty">
              {view === "history"
                ? t("No client history found.")
                : t("The download queue is empty.")}
            </p>
          )}
          <footer className="pagination">
            <button
              className="secondary"
              disabled={busy || offset === 0}
              onClick={() => {
                setQueue(null);
                setOffset((n) => Math.max(0, n - 50));
              }}
            >
              {t("← Previous")}
            </button>
            <button
              className="secondary"
              disabled={busy || offset + 50 >= queue.total}
              onClick={() => {
                setQueue(null);
                setOffset((n) => n + 50);
              }}
            >
              {t("Next →")}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}

function QueueEdits({
  item,
  busy,
  act,
}: {
  item: QueueItem;
  busy: boolean;
  act: (a: QueueAction) => Promise<void>;
}) {
  const [category, setCategory] = useState(item.category),
    [priority, setPriority] = useState<"low" | "normal" | "high">("normal");
  useEffect(() => setCategory(item.category), [item.category]);
  return (
    <div className="history-controls">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void act({ id: item.id, action: "category", category });
        }}
      >
        <label>
          {t("Category")}
          <input
            value={category}
            maxLength={200}
            disabled={busy || !item.controllable}
            onChange={(e) => setCategory(e.target.value)}
          />
        </label>
        <button
          className="secondary"
          disabled={busy || !item.controllable || category === item.category}
        >
          {t("Change category")}
        </button>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void act({ id: item.id, action: "priority", priority });
        }}
      >
        <label>
          {t("Priority")}
          <select
            value={priority}
            disabled={busy || !item.controllable}
            onChange={(e) => setPriority(e.target.value as typeof priority)}
          >
            <option value="low">{t("Low")}</option>
            <option value="normal">{t("Normal")}</option>
            <option value="high">{t("High")}</option>
          </select>
        </label>
        <button className="secondary" disabled={busy || !item.controllable}>
          {t("Change priority")}
        </button>
      </form>
    </div>
  );
}
