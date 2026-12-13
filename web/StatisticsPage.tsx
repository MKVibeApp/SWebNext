import { useEffect, useState } from "react";
import type { Statistics } from "../src/statistics";
import { categories } from "../src/types";
import { api } from "./api";
import { t, locale } from "./i18n";
import { bytes, dateTime, number } from "./format";
function Bars({
  title,
  items,
}: {
  title: string;
  items: { label: string; value: number }[];
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <section className="settings-card statistics-chart">
      <h2>{title}</h2>
      <ul>
        {items.map((item) => (
          <li key={item.label}>
            <span>{item.label}</span>
            <span className="statistics-bar" aria-hidden="true">
              <i style={{ width: `${(item.value / max) * 100}%` }} />
            </span>
            <strong>{number(item.value)}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function StatisticsPage() {
  const [days, setDays] = useState(30),
    [revision, setRevision] = useState(0),
    [data, setData] = useState<Statistics | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setData(null);
    setError("");
    api<Statistics>(`/library/statistics?days=${days}`, { signal: c.signal })
      .then((result) => {
        if (!c.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [days, revision]);
  return (
    <section aria-busy={loading}>
      <div className="page-heading">
        <h1>{t("Statistics")}</h1>
        <button
          className="secondary"
          disabled={loading}
          onClick={() => setRevision((n) => n + 1)}
        >
          {t("Refresh")}
        </button>
      </div>
      <p className="muted">
        {t(
          "Statistics cover your visible library. Adult posts, hidden spots and blocked senders are excluded.",
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {loading && <p role="status">{t("Loading statistics…")}</p>}
      {data && (
        <>
          <div className="statistics-summary">
            {[
              ["Library spots", number(data.total)],
              ["Unread", number(data.unread)],
              ["Watchlist", number(data.favorites)],
              ["Downloaded", number(data.downloaded)],
              ["Indexed content size", bytes(data.totalSize)],
            ].map(([label, value]) => (
              <div className="overview-card" key={label}>
                <span className="card-label">{t(label!)}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          <p className="muted">
            {t(
              "Content size describes the indexed downloads, not database disk usage.",
            )}
          </p>
          <Bars
            title={t("Spots by category")}
            items={categories.map((name, category) => ({
              label: t(name),
              value:
                data.categories.find((c) => c.category === category)?.count ??
                0,
            }))}
          />
          <div className="statistics-controls">
            <label>
              {t("Period")}{" "}
              <select
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {[7, 30, 90].map((n) => (
                  <option key={n} value={n}>
                    {t("Last {days} days", { days: n })}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted">
              {t(
                "Daily and hourly statistics use UTC. Imports and original posting dates are shown separately.",
              )}
            </p>
          </div>
          <div className="statistics-grid">
            <Bars
              title={t("Spots posted per day")}
              items={data.daily.map((d) => ({
                label: new Intl.DateTimeFormat(locale(), {
                  day: "numeric",
                  month: "short",
                  timeZone: "UTC",
                }).format(new Date(d.date + "T00:00:00Z")),
                value: d.posted,
              }))}
            />
            <Bars
              title={t("Spots imported per day")}
              items={data.daily.map((d) => ({
                label: new Intl.DateTimeFormat(locale(), {
                  day: "numeric",
                  month: "short",
                  timeZone: "UTC",
                }).format(new Date(d.date + "T00:00:00Z")),
                value: d.indexed,
              }))}
            />
          </div>
          <div className="statistics-grid">
            <Bars
              title={t("Posting activity by weekday")}
              items={data.weekdays.map((d) => ({
                label: new Intl.DateTimeFormat(locale(), {
                  weekday: "long",
                  timeZone: "UTC",
                }).format(new Date(Date.UTC(2026, 10, 8 + d.day))),
                value: d.count,
              }))}
            />
            <Bars
              title={t("Posting activity by hour")}
              items={data.hours.map((h) => ({
                label: `${String(h.hour).padStart(2, "0")}:00`,
                value: h.count,
              }))}
            />
          </div>
          <p className="muted">
            {t("Updated at {time}", { time: dateTime(data.generatedAt, true) })}
          </p>
        </>
      )}
    </section>
  );
}
