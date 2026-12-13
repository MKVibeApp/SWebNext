import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { dateTime } from "./format";
interface Status {
  settings: { enabled: boolean; url: string; intervalHours: number };
  count: number;
  lastSuccess: string | null;
  lastAttempt: string | null;
  error: string | null;
}
interface Entry {
  posterKey: string;
  spotterId: string;
  name: string;
  allowed: boolean;
}
export function CentralBlocklistSettings({
  onChange,
  kind = "blocklist",
}: {
  onChange?: () => void;
  kind?: "blocklist" | "whitelist";
}) {
  const path = `/settings/${kind}`;
  const [status, setStatus] = useState<Status | null>(null),
    [entries, setEntries] = useState<Entry[]>([]),
    [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0),
    [q, setQ] = useState(""),
    [query, setQuery] = useState(""),
    [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    const c = new AbortController();
    api<Status>(path, { signal: c.signal })
      .then(setStatus)
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [path]);
  useEffect(() => {
    const c = new AbortController();
    api<{ items: Entry[]; total: number }>(
      `${path}/entries?offset=${offset}&q=${encodeURIComponent(query)}`,
      { signal: c.signal },
    )
      .then((r) => {
        setEntries(r.items);
        setTotal(r.total);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [offset, query, revision, path]);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!status) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setStatus(
        await api<Status>(path, {
          method: "PUT",
          body: JSON.stringify(status.settings),
        }),
      );
      setRevision((n) => n + 1);
      onChange?.();
      setDirty(false);
      setMessage("Blocklist settings saved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setStatus(await api<Status>(`${path}/refresh`, { method: "POST" }));
      setRevision((n) => n + 1);
      onChange?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function exception(entry: Entry) {
    setBusy(true);
    setError("");
    try {
      await api(`${path}/exception`, {
        method: "PUT",
        body: JSON.stringify({
          posterKey: entry.posterKey,
          allowed: !entry.allowed,
        }),
      });
      setRevision((n) => n + 1);
      onChange?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card">
      <h2>
        {t(
          kind === "whitelist"
            ? "Central sender allowlist"
            : "Central sender blocklist",
        )}
      </h2>
      <p>
        {t(
          kind === "whitelist"
            ? "An enabled allowlist overrides the central blocklist for matching signing keys. Personal blocks and moderation still apply."
            : "An enabled feed hides spots signed by listed keys for everyone, including direct links and Newznab. Choose a source you trust. Names and short Spotnet IDs are not used to match senders.",
        )}
      </p>
      {status && (
        <form
          onSubmit={save}
          onChange={() => {
            setDirty(true);
            setMessage("");
          }}
        >
          <fieldset className="nntp-fields" disabled={busy}>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={status.settings.enabled}
                onChange={(e) =>
                  setStatus({
                    ...status,
                    settings: { ...status.settings, enabled: e.target.checked },
                  })
                }
              />
              {t(
                kind === "whitelist"
                  ? "Enable central allowlist"
                  : "Enable central blocklist",
              )}
            </label>
            <label>
              {t("Refresh interval (hours)")}
              <input
                type="number"
                min={1}
                max={168}
                required
                value={status.settings.intervalHours}
                onChange={(e) =>
                  setStatus({
                    ...status,
                    settings: {
                      ...status.settings,
                      intervalHours: Number(e.target.value),
                    },
                  })
                }
              />
            </label>
            <label className="publish-wide">
              {t("Public HTTPS XML feed URL")}
              <input
                type="url"
                placeholder="https://example.org/blacklist.xml"
                required={status.settings.enabled}
                value={status.settings.url}
                onChange={(e) =>
                  setStatus({
                    ...status,
                    settings: { ...status.settings, url: e.target.value },
                  })
                }
              />
            </label>
            <div className="settings-actions">
              <button className="primary">
                {busy ? t("Saving…") : t("Save settings")}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={refresh}
                disabled={busy || dirty || !status.settings.enabled}
              >
                {t("Update feed now")}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {message && <p role="status">{t(message)}</p>}
      {status && (
        <>
          <p>
            {t("{0} listed signing keys", { 0: status.count })} ·{" "}
            {t("Last successful update")}:{" "}
            {status.lastSuccess ? dateTime(status.lastSuccess) : "—"}
          </p>
          {status.error && (
            <p className="error" role="alert">
              {t(status.error)}
            </p>
          )}
        </>
      )}
      <p className="field-help">
        {t(
          kind === "whitelist"
            ? "Updates use Spotnet Keys XML. Excluded keys do not receive an allowlist exception. Personal blocks and moderation always remain effective."
            : "Updates use Spotnet Keys XML. Invalid or unreachable feeds keep the previous list. Local exceptions override this feed only, not personal blocks or moderator decisions.",
        )}
      </p>
      <form
        className="library-tool-row"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setQuery(q);
        }}
      >
        <label>
          {t("Find a listed sender")}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            maxLength={200}
          />
        </label>
        <button className="secondary">{t("Search")}</button>
      </form>
      {entries.map((entry) => (
        <div className="library-tool-row central-entry" key={entry.posterKey}>
          <div>
            <strong>{entry.name || entry.spotterId}</strong>
            <p>
              {t("Spotnet ID")}: {entry.spotterId}
            </p>
            <code>{entry.posterKey}</code>
          </div>
          <button
            className="secondary"
            disabled={busy}
            onClick={() => exception(entry)}
          >
            {entry.allowed
              ? t("Remove local exception")
              : t(
                  kind === "whitelist"
                    ? "Exclude this key from the allowlist"
                    : "Allow this signing key",
                )}
          </button>
        </div>
      ))}
      <div className="settings-actions">
        <button
          className="secondary"
          disabled={offset === 0}
          onClick={() => setOffset((n) => Math.max(0, n - 50))}
        >
          {t("Previous")}
        </button>
        <span>{total}</span>
        <button
          className="secondary"
          disabled={offset + 50 >= total}
          onClick={() => setOffset((n) => n + 50)}
        >
          {t("Next")}
        </button>
      </div>
    </section>
  );
}
