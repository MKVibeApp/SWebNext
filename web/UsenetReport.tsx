import { useEffect, useState, type FormEvent } from "react";
import type { SpamReport } from "../src/spam-reports";
import { api } from "./api";
import { t } from "./i18n";
export function UsenetReport({ id }: { id: string }) {
  const [open, setOpen] = useState(false),
    [report, setReport] = useState<SpamReport | null>(null),
    [identity, setIdentity] = useState(false),
    [ready, setReady] = useState(false),
    [reason, setReason] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const base = `/spots/${encodeURIComponent(id)}/usenet-report`;
  useEffect(() => {
    if (!open) return;
    const c = new AbortController();
    setReady(false);
    Promise.all([
      api<{ report: SpamReport | null }>(base, { signal: c.signal }),
      api<{ identity: unknown }>("/account/spotnet", { signal: c.signal }),
    ])
      .then(([r, who]) => {
        setReport(r.report);
        if (r.report) setReason(r.report.reason);
        setIdentity(Boolean(who.identity));
        setReady(true);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [base, open, revision]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api<{ report: SpamReport }>(base, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      setReport(result.report);
    } catch (e) {
      setError((e as Error).message);
      setRevision((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="usenet-report"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{t("Public Usenet spam report")}</summary>
      <p>
        {t(
          "This publishes a signed spam report to Usenet under your Spotnet identity. It is separate from reporting to the local administrator and cannot be recalled here.",
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {ready && !identity && (
        <a href="#settings">
          {t("Create your Spotnet identity in account settings first")}
        </a>
      )}
      {ready && identity && (
        <form onSubmit={submit}>
          <label>
            {t("Reden")}
            <textarea
              value={reason}
              disabled={Boolean(report) || busy}
              onChange={(e) => setReason(e.target.value)}
              required
              minLength={3}
              maxLength={2000}
            />
          </label>
          <p className="field-help">
            {t(
              "Use Latin-1 text, at most 2,000 characters. A rejected report can be retried with the same message ID and reason.",
            )}
          </p>
          {(!report || ["failed", "rejected"].includes(report.status)) && (
            <button className="secondary" disabled={busy}>
              {busy
                ? t("Sending…")
                : report
                  ? t("Retry public spam report")
                  : t("Publish spam report to Usenet")}
            </button>
          )}
        </form>
      )}
      {report && (
        <>
          <p role="status">
            {t(
              report.status === "accepted"
                ? "Spam report accepted by the Usenet server"
                : report.status === "rejected"
                  ? "Spam report rejected by the Usenet server"
                  : report.status === "failed"
                    ? "Nothing was sent. Check your NNTP connection and account settings."
                    : "Spam report delivery is unconfirmed. Do not send another report.",
            )}
          </p>
          {report.nntpCode && (
            <p>{t("NNTP response code: {0}", { 0: report.nntpCode })}</p>
          )}
          <code className="message-id">{report.messageId}</code>
        </>
      )}
      <button
        className="secondary"
        disabled={busy}
        onClick={() => {
          setError("");
          setRevision((n) => n + 1);
        }}
      >
        {t("Refresh status")}
      </button>
    </details>
  );
}
