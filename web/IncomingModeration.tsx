import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { dateTime } from "./format";
type Entry = {
  messageId: string;
  spotId: string;
  title: string | null;
  postedAt: string;
  reporter?: string;
  command?: string;
  authority?: string;
  applicable?: boolean;
  allowed?: boolean;
};
export function IncomingModeration({ onChange }: { onChange: () => void }) {
  const [kind, setKind] = useState("reports"),
    [offset, setOffset] = useState(0),
    [items, setItems] = useState<Entry[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setError("");
    api<{ items: Entry[] }>(
      `/moderation/incoming?kind=${kind}&offset=${offset}`,
      { signal: c.signal },
    )
      .then((r) => setItems(r.items))
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [kind, offset, revision]);
  async function toggle(item: Entry) {
    setBusy(true);
    setError("");
    try {
      await api("/moderation/incoming/exception", {
        method: "PUT",
        body: JSON.stringify({ spotId: item.spotId, allowed: !item.allowed }),
      });
      setRevision((n) => n + 1);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card">
      <h2>{t("Incoming Usenet moderation")}</h2>
      <p>
        {t(
          "Report headers are unverified signals, not votes. Reports never hide spots automatically.",
        )}
      </p>
      <p>
        {t(
          "Signed withdrawals hide matching spots without deleting them. A local exception does not override other blocks.",
        )}
      </p>
      <label>
        {t("Show")}{" "}
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setOffset(0);
          }}
        >
          <option value="reports">{t("Spam reports")}</option>
          <option value="notices">{t("Signed withdrawals")}</option>
        </select>
      </label>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {loading ? (
        <p role="status">{t("Loading…")}</p>
      ) : items.length === 0 ? (
        <p>{t("No incoming notices yet.")}</p>
      ) : (
        items.map((item) => (
          <article className="moderation-report" key={item.messageId}>
            <h3>{item.title ?? item.spotId}</h3>
            <p>
              {dateTime(item.postedAt)} ·{" "}
              {item.reporter ??
                (item.authority === "moderator"
                  ? t("Moderator signature")
                  : t("Author signature"))}
            </p>
            <p style={{ overflowWrap: "anywhere" }}>{item.messageId}</p>
            {kind === "notices" && (
              <>
                <p>
                  {item.command} ·{" "}
                  {item.allowed
                    ? t("Local exception")
                    : item.applicable
                      ? t("Withdrawal applies")
                      : t("No matching author and date, or spot not indexed")}
                </p>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => void toggle(item)}
                >
                  {item.allowed
                    ? t("Remove exception")
                    : t("Allow this spot locally")}
                </button>
              </>
            )}
          </article>
        ))
      )}
      <div className="form-actions">
        <button
          type="button"
          className="button secondary"
          disabled={loading || busy || offset === 0}
          onClick={() => setOffset((n) => Math.max(0, n - 50))}
        >
          {t("Previous")}
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={loading || busy || items.length < 50}
          onClick={() => setOffset((n) => n + 50)}
        >
          {t("Next")}
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={loading || busy}
          onClick={() => setRevision((n) => n + 1)}
        >
          {t("Refresh")}
        </button>
      </div>
    </section>
  );
}
export function IncomingReportCount({ id }: { id: string }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const c = new AbortController();
    setCount(null);
    api<{ count: number }>(`/spots/${encodeURIComponent(id)}/report-count`, {
      signal: c.signal,
    })
      .then((r) => setCount(r.count))
      .catch(() => {});
    return () => c.abort();
  }, [id]);
  return count === null ? null : (
    <p>
      {t("Usenet report headers")}: <strong>{count}</strong> ·{" "}
      {t("Unverified; not unique reporters")}
    </p>
  );
}
