import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SpotPage } from "../src/types";
import { api } from "./api";
import { t } from "./i18n";
import { dateTime, bytes } from "./format";
export function DownloadHistory({
  active,
  onOpen,
}: {
  active: boolean;
  onOpen: () => void;
}) {
  const [page, setPage] = useState<SpotPage | null>(null),
    [q, setQ] = useState(""),
    [search, setSearch] = useState(""),
    [section, setSection] = useState("library"),
    [offset, setOffset] = useState(0),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const position = useRef<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const c = new AbortController();
    setBusy(true);
    setError("");
    api<SpotPage>(
      `/library/downloads?${new URLSearchParams({ q: search, section, offset: String(offset) })}`,
      { signal: c.signal },
    )
      .then((result) => {
        if (!c.signal.aborted) setPage(result);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [active, search, section, offset, revision]);
  useEffect(() => {
    if (!active || busy || !page || position.current === null) return;
    const y = position.current;
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: "instant" });
      position.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [active, busy, page]);
  function submit(e: FormEvent) {
    e.preventDefault();
    setSearch(q.trim());
    setOffset(0);
  }
  return (
    <section aria-busy={busy}>
      <div className="page-heading">
        <h1>{t("My downloads")}</h1>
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
          "Your NZB downloads and successful submissions to download clients, including your API keys. This does not indicate that the files have finished downloading.",
        )}
      </p>
      <form className="history-controls" onSubmit={submit}>
        <label>
          {t("Search")}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            maxLength={200}
            placeholder={t("Search titles, posters, or tags…")}
          />
        </label>
        <label>
          {t("Section")}
          <select
            value={section}
            onChange={(e) => {
              setSection(e.target.value);
              setOffset(0);
            }}
          >
            <option value="library">{t("Library")}</option>
            <option value="erotica">{t("Erotica")}</option>
          </select>
        </label>
        <button className="primary">{t("Search")}</button>
      </form>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {busy && <p role="status">{t("Loading downloads…")}</p>}
      {page && (
        <>
          <p className="muted">
            {t("{count} downloaded spots", { count: page.total })}
          </p>
          <ul className="download-history-list">
            {page.items.map((spot) => (
              <li key={spot.messageId}>
                <a
                  className="history-title"
                  href={`#post=${encodeURIComponent(spot.messageId)}`}
                  onClick={() => {
                    position.current = window.scrollY;
                    onOpen();
                  }}
                >
                  {spot.title}
                </a>
                <dl>
                  <div>
                    <dt>{t("Last download")}</dt>
                    <dd>
                      {spot.downloadedAt ? (
                        <time dateTime={spot.downloadedAt}>
                          {dateTime(spot.downloadedAt, true)}
                        </time>
                      ) : (
                        t("Date not recorded")
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("Poster")}</dt>
                    <dd>{spot.poster}</dd>
                  </div>
                  <div>
                    <dt>{t("Size")}</dt>
                    <dd>{bytes(spot.size)}</dd>
                  </div>
                </dl>
                <a
                  className="secondary"
                  href={`/api/spots/${encodeURIComponent(spot.messageId)}/nzb`}
                >
                  {t("Download NZB")}
                </a>
              </li>
            ))}
          </ul>
          {!busy && !page.items.length && (
            <p className="empty">{t("No downloads found in this section.")}</p>
          )}
          <footer className="pagination">
            <span>
              {t("{0}–{1} of {2}", {
                0: page.total ? offset + 1 : 0,
                1: Math.min(offset + page.items.length, page.total),
                2: page.total,
              })}
            </span>
            <button
              className="secondary"
              disabled={busy || !offset}
              onClick={() => setOffset((n) => Math.max(0, n - 50))}
            >
              {t("← Previous")}
            </button>
            <button
              className="secondary"
              disabled={busy || offset + 50 >= page.total}
              onClick={() => setOffset((n) => n + 50)}
            >
              {t("Next →")}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
