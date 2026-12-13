import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import type { SpamReport } from "../src/spam-reports";
export function WithdrawSpot({ id }: { id: string }) {
  const [state, setState] = useState<{
      eligible: boolean;
      report: SpamReport | null;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
  const path = `/spots/${encodeURIComponent(id)}/withdrawal`;
  useEffect(() => {
    const c = new AbortController();
    api<typeof state>(path, { signal: c.signal })
      .then(setState)
      .catch(() => {});
    return () => c.abort();
  }, [path]);
  if (!state?.eligible && !state?.report) return null;
  async function send() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ report: SpamReport }>(path, {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      });
      setState((s) => (s ? { ...s, report: result.report } : s));
      setConfirm(false);
    } catch (e) {
      setError((e as Error).message);
      try {
        setState(await api(path));
      } catch {}
    } finally {
      setBusy(false);
    }
  }
  const status = state?.report?.status;
  return (
    <details className="withdraw-spot">
      <summary>{t("Withdraw my spot")}</summary>
      <p>
        {t(
          "Publish a signed withdrawal to Usenet. Other indexers may hide this spot. This does not delete binary files and cannot be recalled.",
        )}
      </p>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {status && (
        <p role="status">
          {t("Withdrawal status")}: {t(status)} {state?.report?.nntpCode ?? ""}
        </p>
      )}
      {state?.eligible &&
        (!status || ["failed", "rejected"].includes(status)) && (
          <>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
                disabled={busy}
              />
              {t("I confirm this public withdrawal")}
            </label>
            <button disabled={busy || !confirm} onClick={() => void send()}>
              {t("Publish withdrawal")}
            </button>
          </>
        )}
      {status && (
        <button
          className="secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void api<typeof state>(path)
              .then(setState)
              .catch((e) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          {t("Refresh status")}
        </button>
      )}
    </details>
  );
}
