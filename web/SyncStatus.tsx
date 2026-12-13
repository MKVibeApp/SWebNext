import { t } from "./i18n";
import { useEffect, useState } from "react";
import type { SyncStatus as Status } from "../src/types";
import { api } from "./api";
import { dateTime } from "./format";
export function SyncStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const result = await api<Status>("/sync-status", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setStatus(result);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(update, 10000);
      }
    }
    void update();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  const label = failed
    ? "Status niet bereikbaar"
    : !status
      ? "Status laden…"
      : status.status === "active"
        ? status.phase === "reports"
          ? "Retrieving spam reports"
          : status.phase === "comments"
            ? "Retrieving comments"
            : "Retrieving posts"
        : status.status === "waiting"
          ? "Wacht op volgende ophaalronde"
          : status.status === "error"
            ? "Ophalen mislukt — probeert opnieuw"
            : status.status === "unconfigured"
              ? "NNTP nog niet ingesteld"
              : "Ophaalproces niet actief";
  return (
    <div className="overview-card sync-card">
      <div className="card-label">
        {t("LATEST SYNC")}
        <span
          className={`sync-dot ${!failed && status?.status === "active" ? "active" : ""}`}
        />
      </div>
      <strong className="sync-value">
        {status?.lastBatch ? (
          <time dateTime={status.lastBatch} title={status.lastBatch}>
            {dateTime(status.lastBatch, true)}
          </time>
        ) : (
          t("Nog geen afgeronde batch")
        )}
      </strong>
      <p>
        {t("Last saved batch · local time ({zone})", {
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })}
      </p>
      <p className="sync-state" role="status">
        {t(label)}
      </p>
    </div>
  );
}
