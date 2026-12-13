import { useEffect, useState, type FormEvent } from "react";
import type {
  RetentionSettings as Policy,
  RetentionPreview,
  RetentionStatus,
} from "../src/retention";
import { api } from "./api";
import { t } from "./i18n";
import { bytes, dateTime } from "./format";
export function RetentionSettings() {
  const [status, setStatus] = useState<RetentionStatus | null>(null),
    [draft, setDraft] = useState<Policy | null>(null),
    [preview, setPreview] = useState<RetentionPreview | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api<RetentionStatus>("/settings/retention", { signal: c.signal })
      .then((value) => {
        setStatus(value);
        setDraft(value.settings);
        setPreview(value.preview);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, []);
  function edit(value: Policy) {
    setDraft(value);
    setPreview(null);
    setSaved(false);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await api("/settings/retention", {
        method: "PUT",
        body: JSON.stringify(draft),
      });
      const value = await api<RetentionStatus>("/settings/retention");
      setStatus(value);
      setPreview(value.preview);
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>{t("Library retention")}</h2>
      <p className="muted">
        {t(
          "Automatically remove old spots and their cached data for all users. Disabled by default. Deletion also removes their read and download history.",
        )}
      </p>
      {draft && (
        <fieldset className="nntp-fields" disabled={busy}>
          <label>
            {t("Keep spots for this many days")}
            <input
              type="number"
              required
              min={0}
              max={36500}
              value={draft.days}
              onChange={(e) => edit({ ...draft, days: Number(e.target.value) })}
            />
            <small>
              {t(
                "0 keeps all spots. Age is measured from the original Usenet posting time.",
              )}
            </small>
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={draft.preserveFavorites}
              onChange={(e) =>
                edit({ ...draft, preserveFavorites: e.target.checked })
              }
            />
            {t("Keep spots favorited by any user")}
          </label>
          <p className="muted">
            {t(
              "Reported or moderated spots are always kept to preserve the audit history. The worker checks hourly and clears a backlog in batches of up to 500 spots and 500 comments per pass.",
            )}
          </p>
          <div className="settings-actions">
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  setPreview(
                    await api<RetentionPreview>("/settings/retention/preview", {
                      method: "POST",
                      body: JSON.stringify(draft),
                    }),
                  );
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t("Preview cleanup")}
            </button>
            <button className="primary">{t("Save retention policy")}</button>
          </div>
        </fieldset>
      )}
      {preview && (
        <p role="status">
          {preview.cutoff
            ? t(
                "Cleanup would remove {spots} spots and {comments} comments; {protected} old spots are protected.",
                {
                  spots: preview.spots,
                  comments: preview.comments,
                  protected: preview.protectedSpots,
                },
              )
            : t("Automatic cleanup is disabled.")}
        </p>
      )}
      {status && (
        <>
          <p className="muted">
            {t("Database disk usage: {size}", {
              size: bytes(status.databaseBytes),
            })}
          </p>
          <p className="muted">
            {t(
              "Deleting data frees space for PostgreSQL to reuse; the database volume may not shrink immediately.",
            )}
          </p>
          {status.lastRun && (
            <p className="muted">
              {t(
                "Last cleanup: {time}. Removed {spots} spots and {comments} comments.",
                {
                  time: dateTime(status.lastRun, true),
                  spots: status.lastDeletedSpots,
                  comments: status.lastDeletedComments,
                },
              )}
            </p>
          )}
        </>
      )}
      {saved && (
        <p className="success" role="status">
          {t("Retention policy saved. The worker applies it on its next pass.")}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
    </form>
  );
}
