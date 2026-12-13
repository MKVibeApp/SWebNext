import { useEffect, useState } from "react";
import type { UnreadCounts } from "../src/types";
import { api } from "./api";
import { t, locale } from "./i18n";
export function useUnreadCounts(
  username: string | null,
  revision: number,
  refresh: number,
) {
  const [counts, setCounts] = useState<UnreadCounts | null>(null);
  useEffect(() => {
    setCounts(null);
    if (!username) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api<UnreadCounts>("/library/unread", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setCounts(result);
      } catch {
        if (!controller.signal.aborted) setCounts(null);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 15000);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [username, revision, refresh]);
  return counts;
}
export function UnreadBadge({ count }: { count: number | undefined }) {
  const label =
    count === undefined
      ? t("Unread count unavailable")
      : t("{count} unread spots", { count });
  return (
    <span className="unread-count" title={label} aria-label={label}>
      {count === undefined ? "—" : count.toLocaleString(locale())}
    </span>
  );
}
export function MarkAllRead({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  return (
    <div className="nav-read-action">
      <button
        className="secondary"
        disabled={busy}
        title={t("All categories, for your account only")}
        onClick={async () => {
          setBusy(true);
          setError("");
          setSaved(false);
          try {
            await api("/library/action", {
              method: "POST",
              body: JSON.stringify({ action: "read-all" }),
            });
            setSaved(true);
            onDone();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? t("Marking as read…") : t("Mark all as read")}
      </button>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {saved && (
        <p className="muted" role="status">
          {t("All spots marked as read")}
        </p>
      )}
    </div>
  );
}
