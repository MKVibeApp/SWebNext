import {
  t,
  genreLabel,
  getLanguage,
  genreQuery,
  message as msg,
  type Message,
} from "./i18n";
import { downloadClientName } from "./download-client-name";
import { PosterImage } from "./PosterImage";
import { useEffect, useState, type FormEvent } from "react";
import type { Spot, SpotSort } from "../src/types";
import { api } from "./api";
import { bytes, dateTime } from "./format";

function Bookmark({ filled = false }: { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 4h12v17l-6-4-6 4V4Z" />
    </svg>
  );
}
export interface ListFilters {
  poster: string;
  genre: string;
  from: string;
  until: string;
  minMiB: string;
  maxMiB: string;
  minComments: string;
  state: "all" | "favorites" | "unread" | "read" | "downloaded" | "new";
}
export const emptyListFilters: ListFilters = {
  poster: "",
  genre: "",
  from: "",
  until: "",
  minMiB: "",
  maxMiB: "",
  minComments: "",
  state: "all",
};
export function SpotList({
  items,
  sort,
  direction,
  onSort,
  filters,
  onFilters,
  onOpen,
  onChange,
  loading,
  view = "list",
  imageRevision = 0,
}: {
  view?: "list" | "posters";
  imageRevision?: number;
  items: Spot[];
  sort: SpotSort;
  direction: "asc" | "desc";
  onSort: (key: SpotSort) => void;
  filters: ListFilters;
  onFilters: (filters: ListFilters) => void;
  onOpen: (id: string) => void;
  onChange: (id: string, state: Partial<Spot>) => void;
  loading: boolean;
}) {
  const [draft, setDraft] = useState(filters);
  const [selected, setSelected] = useState<string[]>([]);
  const [client, setClient] = useState({ enabled: false, type: "disabled" });
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState<Message>(""),
    [error, setError] = useState<Message>("");
  const [pending, setPending] = useState<string[]>([]);
  const language = getLanguage();
  useEffect(
    () => setDraft({ ...filters, genre: genreLabel(filters.genre) }),
    [filters, language],
  );
  useEffect(() => {
    setSelected((ids) =>
      ids.filter((id) => items.some((spot) => spot.messageId === id)),
    );
  }, [items]);
  useEffect(() => {
    const controller = new AbortController();
    api<{ enabled: boolean; type: string }>("/download-client", {
      signal: controller.signal,
    })
      .then(setClient)
      .catch(() => {});
    return () => controller.abort();
  }, []);
  function apply(event: FormEvent) {
    event.preventDefault();
    onFilters({ ...draft, genre: genreQuery(draft.genre) });
  }
  async function favorite(spot: Spot) {
    setPending((ids) => [...ids, spot.messageId]);
    setError("");
    try {
      await api(`/spots/${encodeURIComponent(spot.messageId)}/state`, {
        method: "PUT",
        body: JSON.stringify({ favorite: !spot.favorite }),
      });
      onChange(spot.messageId, { favorite: !spot.favorite });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending((ids) => ids.filter((id) => id !== spot.messageId));
    }
  }
  async function send(ids: string[]) {
    setBusy(true);
    setError("");
    setMessage("");
    let accepted = 0;
    try {
      for (const id of ids) {
        await api(`/spots/${encodeURIComponent(id)}/send`, { method: "POST" });
        accepted++;
        onChange(id, { downloaded: true });
        setSelected((previous) => previous.filter((value) => value !== id));
        setMessage(
          msg("{0} van {1} geaccepteerd door {2}.", {
            0: accepted,
            1: ids.length,
            2: downloadClientName(client.type),
          }),
        );
      }
    } catch (e) {
      setError(
        msg("{0} geaccepteerd. {1}", { 0: accepted, 1: (e as Error).message }),
      );
    } finally {
      setBusy(false);
    }
  }
  async function downloadSelection() {
    setBusy(true);
    setError("");
    setMessage("");
    const ids = [...selected];
    try {
      const response = await fetch("/api/spots/nzb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? "NZB-download mislukt");
      }
      const blob = await response.blob(),
        url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = "swebnext-selection.nzb";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      for (const id of ids) onChange(id, { downloaded: true });
      setSelected([]);
      setMessage("Gecombineerd NZB-bestand aangeboden aan je browser.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const headings: [SpotSort, string][] = [
    ["title", "Titel"],
    ["comments", "Reacties"],
    ["genre", "Genre"],
    ["poster", "Afzender"],
    ["date", "Datum"],
    ["size", "Omvang"],
  ];
  return (
    <>
      <details className="list-filter-panel">
        <summary>
          <span>
            {t("Filters")}{" "}
            <span className="filter-total">
              {Object.entries(filters).filter(
                ([key, value]) =>
                  value && !(key === "state" && value === "all"),
              ).length || ""}
            </span>
          </span>
          <span className="filter-hint">
            {t("Genre, afzender, datum en omvang")}
          </span>
        </summary>
        <form className="list-filters" onSubmit={apply}>
          <label>
            {t("Genre")}
            <input
              value={draft.genre}
              onChange={(e) => setDraft({ ...draft, genre: e.target.value })}
              placeholder={t("Alle genres")}
              maxLength={100}
            />
          </label>
          <label>
            {t("Afzender")}
            <input
              value={draft.poster}
              onChange={(e) => setDraft({ ...draft, poster: e.target.value })}
              placeholder={t("Alle afzenders")}
              maxLength={200}
            />
          </label>
          <label>
            {t("Vanaf (UTC)")}
            <input
              type="date"
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
          </label>
          <label>
            {t("Tot en met (UTC)")}
            <input
              type="date"
              min={draft.from || undefined}
              value={draft.until}
              onChange={(e) => setDraft({ ...draft, until: e.target.value })}
            />
          </label>
          <label>
            {t("Min. MiB")}
            <input
              type="number"
              min="0"
              step="1"
              max="8796093022207"
              value={draft.minMiB}
              onChange={(e) => setDraft({ ...draft, minMiB: e.target.value })}
            />
          </label>
          <label>
            {t("Max. MiB")}
            <input
              type="number"
              min={draft.minMiB || "0"}
              step="1"
              max="8796093022207"
              value={draft.maxMiB}
              onChange={(e) => setDraft({ ...draft, maxMiB: e.target.value })}
            />
          </label>
          <label>
            {t("Min. reacties")}
            <input
              type="number"
              min="0"
              max="10000000"
              step="1"
              value={draft.minComments}
              onChange={(e) =>
                setDraft({ ...draft, minComments: e.target.value })
              }
            />
          </label>
          <label>
            {t("Mijn bibliotheek")}
            <select
              value={draft.state}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  state: e.target.value as ListFilters["state"],
                })
              }
            >
              <option value="all">{t("Alles")}</option>
              <option value="favorites">{t("Watchlist")}</option>
              <option value="new">{t("Nieuw sinds vorig bezoek")}</option>
              <option value="unread">{t("Ongelezen")}</option>
              <option value="read">{t("Gelezen")}</option>
              <option value="downloaded">{t("Gedownload / verstuurd")}</option>
            </select>
          </label>
          <button className="secondary" disabled={loading}>
            {t("Filteren")}
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setDraft(emptyListFilters);
              onFilters(emptyListFilters);
            }}
          >
            {t("Wissen")}
          </button>
        </form>
      </details>
      <div className="list-actions">
        <span>
          {selected.length} {t("geselecteerd")}
        </span>
        <div className="poster-sort-controls">
          <label>
            {t("Sorteer op")}{" "}
            <select
              value={sort}
              disabled={loading}
              onChange={(e) => onSort(e.target.value as SpotSort)}
            >
              {headings.map(([key, label]) => (
                <option key={key} value={key}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary"
            disabled={loading}
            onClick={() => onSort(sort)}
            aria-label={
              direction === "asc"
                ? t("Sorteer aflopend")
                : t("Sorteer oplopend")
            }
          >
            {direction === "asc" ? t("↑ Oplopend") : t("↓ Aflopend")}
          </button>
          <label className="poster-select-all">
            <input
              type="checkbox"
              checked={items.length > 0 && selected.length === items.length}
              disabled={busy || loading || !items.length}
              onChange={(e) =>
                setSelected(
                  e.target.checked ? items.map((spot) => spot.messageId) : [],
                )
              }
            />
            {t("Alles selecteren")}
          </label>
        </div>
        <button
          className="secondary"
          disabled={!selected.length || busy || loading}
          onClick={() => void downloadSelection()}
        >
          {busy ? t("Bezig…") : t("Selectie als één NZB downloaden")}
        </button>
        {client.enabled && (
          <button
            className="secondary"
            disabled={!selected.length || busy || loading}
            onClick={() => void send(selected)}
          >
            {busy
              ? t("Versturen…")
              : t("Verstuur selectie naar {0}", {
                  0: downloadClientName(client.type),
                })}
          </button>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {message && (
        <p className="success" role="status">
          {t(message)}
        </p>
      )}
      {view === "posters" ? (
        <>
          <p className="poster-cache-note">
            {t(
              "Omslagen worden automatisch opgehaald en gecachet zodra ze in beeld komen.",
            )}
          </p>
          <div className="poster-grid">
            {items.map((spot) => (
              <article
                key={spot.messageId}
                className={`poster-card ${selected.includes(spot.messageId) ? "is-selected" : ""} ${spot.read ? "is-read" : ""}`}
              >
                <div className="poster-art">
                  <a
                    className="poster-open"
                    href={`#post=${encodeURIComponent(spot.messageId)}`}
                    onClick={() => onOpen(spot.messageId)}
                    aria-label={t("Open {0}", { 0: spot.title })}
                  >
                    <PosterImage id={spot.messageId} revision={imageRevision} />
                    <div className="poster-caption">
                      <span className="poster-genre">
                        {genreLabel(spot.genre || "Spotnet")}
                      </span>
                      <h3>
                        {spot.isNew && (
                          <span className="new-badge">{t("Nieuw")}</span>
                        )}
                        {spot.title}
                      </h3>
                    </div>
                  </a>
                  <div className="poster-topline">
                    <button
                      className="poster-bookmark"
                      title={
                        spot.favorite
                          ? t("Verwijder uit watchlist")
                          : t("Bewaar in watchlist")
                      }
                      aria-label={t(
                        spot.favorite
                          ? "Remove from favorites: {title}"
                          : "Add to favorites: {title}",
                        { title: spot.title },
                      )}
                      aria-pressed={Boolean(spot.favorite)}
                      disabled={pending.includes(spot.messageId)}
                      onClick={() => void favorite(spot)}
                    >
                      <Bookmark filled={Boolean(spot.favorite)} />
                    </button>
                    <span className="poster-size">{bytes(spot.size)}</span>
                  </div>
                </div>
                <div className="poster-info">
                  <button
                    className="poster-author"
                    title={t("Filter op {0}", { 0: spot.poster })}
                    onClick={() =>
                      onFilters({ ...filters, poster: spot.poster })
                    }
                  >
                    {spot.poster}
                  </button>
                  <span title={t("Aantal geïndexeerde reacties")}>
                    {t("{count} comments", { count: spot.commentCount ?? 0 })}
                  </span>
                  <time dateTime={spot.postedAt} title={spot.postedAt}>
                    {dateTime(spot.postedAt)}
                  </time>
                  <span className="poster-read-status">
                    {spot.downloaded
                      ? t("✓ Gedownload / verstuurd")
                      : spot.read
                        ? t("Gelezen")
                        : t("Ongelezen")}
                  </span>
                </div>
                <div className="poster-actions">
                  <label className="poster-select">
                    <input
                      type="checkbox"
                      aria-label={t("Selecteer {0}", { 0: spot.title })}
                      disabled={busy || loading}
                      checked={selected.includes(spot.messageId)}
                      onChange={(e) =>
                        setSelected((ids) =>
                          e.target.checked
                            ? [...ids, spot.messageId]
                            : ids.filter((id) => id !== spot.messageId),
                        )
                      }
                    />
                    <span className="visually-hidden">{t("Selecteren")}</span>
                  </label>
                  {client.enabled && (
                    <button
                      className="poster-send"
                      disabled={busy || loading}
                      onClick={() => void send([spot.messageId])}
                      title={t("Verstuur naar {0}", {
                        0: downloadClientName(client.type),
                      })}
                    >
                      {client.type === "sabnzbd"
                        ? "SAB"
                        : downloadClientName(client.type)}{" "}
                      ↗
                    </button>
                  )}
                  <a
                    className="poster-nzb"
                    href={`/api/spots/${encodeURIComponent(spot.messageId)}/nzb`}
                    aria-label={t("Download NZB: {0}", { 0: spot.title })}
                  >
                    ↓ NZB
                  </a>
                </div>
              </article>
            ))}
          </div>
        </>
      ) : (
        <div className="table-scroll">
          <table className="spot-list">
            <colgroup>
              <col style={{ width: "50px" }} />
              <col />
              <col style={{ width: "7%" }} />
              <col style={{ width: "11%" }} />
              <col style={{ width: "11%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "80px" }} />
              <col style={{ width: "40px" }} />
              {client.enabled && <col style={{ width: "50px" }} />}
            </colgroup>
            <thead>
              <tr>
                <th aria-label={t("Watchlist")}>
                  <Bookmark />
                </th>
                {headings.map(([key, label]) => (
                  <th
                    key={key}
                    aria-sort={
                      sort === key
                        ? direction === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                    }
                  >
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => onSort(key)}
                      title={
                        key === "comments"
                          ? t("Sorteer op aantal reacties")
                          : t("Sorteer op {0}", {
                              0: t(label).toLocaleLowerCase(),
                            })
                      }
                    >
                      {t(label)}{" "}
                      <span aria-hidden="true">
                        {sort === key ? (direction === "asc" ? "↑" : "↓") : "↕"}
                      </span>
                    </button>
                  </th>
                ))}
                <th>NZB</th>
                <th>
                  <input
                    type="checkbox"
                    aria-label={t("Selecteer alle zichtbare posts")}
                    disabled={busy || loading || !items.length}
                    checked={
                      items.length > 0 && selected.length === items.length
                    }
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? items.map((spot) => spot.messageId)
                          : [],
                      )
                    }
                  />
                </th>
                {client.enabled && (
                  <th aria-label={t("Verstuur naar downloadclient")}>↓</th>
                )}
              </tr>
            </thead>
            <tbody>
              {items.map((spot) => (
                <tr
                  key={spot.messageId}
                  className={`${spot.read ? "is-read" : "is-unread"} ${selected.includes(spot.messageId) ? "is-selected" : ""} ${spot.downloaded ? "is-downloaded" : ""}`}
                >
                  <td className="list-bookmark">
                    <button
                      className={`list-star ${spot.favorite ? "is-favorite" : ""}`}
                      aria-label={t(
                        spot.favorite
                          ? "Remove from favorites: {title}"
                          : "Add to favorites: {title}",
                        { title: spot.title },
                      )}
                      aria-pressed={Boolean(spot.favorite)}
                      disabled={pending.includes(spot.messageId)}
                      onClick={() => void favorite(spot)}
                    >
                      <Bookmark filled={Boolean(spot.favorite)} />
                    </button>
                  </td>
                  <td className="list-title">
                    <a
                      href={`#post=${encodeURIComponent(spot.messageId)}`}
                      onClick={() => onOpen(spot.messageId)}
                      title={spot.title}
                    >
                      {spot.isNew && (
                        <span className="new-badge">{t("Nieuw")}</span>
                      )}
                      {spot.title}
                    </a>
                  </td>
                  <td
                    className="numeric list-comments"
                    data-label={t("Comments")}
                    title={t("Aantal geïndexeerde reacties")}
                  >
                    {spot.commentCount ?? 0}
                  </td>
                  <td className="list-genre" data-label={t("Genre")}>
                    <button
                      className="cell-filter"
                      onClick={() =>
                        onFilters({ ...filters, genre: spot.genre ?? "" })
                      }
                      title={genreLabel(spot.genre || "Unknown")}
                    >
                      {genreLabel(spot.genre || "—")}
                    </button>
                  </td>
                  <td className="list-poster" data-label={t("Poster")}>
                    <button
                      className="cell-filter"
                      onClick={() =>
                        onFilters({ ...filters, poster: spot.poster })
                      }
                      title={t("Filter op {0}", { 0: spot.poster })}
                    >
                      {spot.poster}
                    </button>
                  </td>
                  <td className="numeric list-date" data-label={t("Date")}>
                    <time dateTime={spot.postedAt} title={spot.postedAt}>
                      {dateTime(spot.postedAt)}
                    </time>
                  </td>
                  <td className="numeric list-size" data-label={t("Size")}>
                    {bytes(spot.size)}
                  </td>
                  <td className="list-download">
                    <a
                      className="list-nzb"
                      href={`/api/spots/${encodeURIComponent(spot.messageId)}/nzb`}
                      title={t("Download NZB: {0}", { 0: spot.title })}
                    >
                      <span aria-hidden="true">↓</span> NZB
                    </a>
                  </td>
                  <td className="list-select">
                    <input
                      type="checkbox"
                      aria-label={t("Selecteer {0}", { 0: spot.title })}
                      disabled={busy || loading}
                      checked={selected.includes(spot.messageId)}
                      onChange={(e) =>
                        setSelected((ids) =>
                          e.target.checked
                            ? [...ids, spot.messageId]
                            : ids.filter((id) => id !== spot.messageId),
                        )
                      }
                    />
                  </td>
                  {client.enabled && (
                    <td className="list-client">
                      <button
                        className="list-send"
                        disabled={busy || loading}
                        onClick={() => void send([spot.messageId])}
                        aria-label={t("Verstuur {0} naar {1}", {
                          0: spot.title,
                          1: client.type,
                        })}
                        title={
                          spot.downloaded
                            ? t("Eerder gedownload of verstuurd")
                            : t("Verstuur naar downloadclient")
                        }
                      >
                        ↗
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
