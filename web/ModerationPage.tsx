import { IncomingModeration, IncomingReportCount } from "./IncomingModeration";
import { UsenetReport } from "./UsenetReport";
import { ModerationLog } from "./ModerationLog";
import { IdentityBlocks } from "./IdentityBlocks";
import { t } from "./i18n";
import { useEffect, useState } from "react";
import { api } from "./api";
import { dateTime } from "./format";
type Report = {
  id: number;
  messageId: string;
  title: string;
  poster: string;
  reporter: string;
  reason: string;
  createdAt: string;
  hidden: boolean;
};
export function ModerationPage({
  isAdmin,
  onChange,
}: {
  isAdmin: boolean;
  onChange: () => void;
}) {
  const [blocks, setBlocks] = useState<{ poster: string }[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [status, setStatus] = useState("open");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    Promise.all([
      api<{ items: { poster: string }[] }>("/library/blocks", {
        signal: controller.signal,
      }),
      isAdmin
        ? api<{ items: Report[] }>(
            `/moderation/reports?status=${status}&offset=${offset}`,
            { signal: controller.signal },
          )
        : Promise.resolve({ items: [] }),
    ])
      .then(([b, r]) => {
        setBlocks(b.items);
        setReports(r.items);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [isAdmin, status, offset, refresh]);
  async function act(url: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(url, { method: "PUT", body: JSON.stringify(body) });
      setRefresh((n) => n + 1);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="moderation-page">
      {isAdmin && <IncomingModeration onChange={onChange} />}
      <h1>
        {t("Blokkades")}
        {isAdmin ? " " + t("& moderation") : ""}
      </h1>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      <section className="settings-card">
        <h2>{t("Geblokkeerde afzenders")}</h2>
        <p>
          {t(
            "Deze namen worden alleen uit jouw zoekresultaten verborgen. Een afzendernaam is geen geverifieerde identiteit.",
          )}
        </p>
        {!loading && !blocks.length && (
          <p>{t("Je hebt geen afzenders geblokkeerd.")}</p>
        )}
        {blocks.map((b) => (
          <div className="library-tool-row" key={b.poster}>
            <strong>{b.poster}</strong>
            <button
              disabled={busy}
              onClick={() =>
                void act("/library/blocks", {
                  poster: b.poster,
                  blocked: false,
                })
              }
            >
              {t("Deblokkeren")}
            </button>
          </div>
        ))}
      </section>
      <IdentityBlocks onChange={onChange} />
      {isAdmin && (
        <section className="settings-card">
          <h2>{t("Gemelde spots")}</h2>
          <p>
            {t(
              "Meldingen zijn lokaal. Verbergen geldt voor alle gebruikers, directe spotlinks en Newznab. Herstellen maakt de spot weer beschikbaar.",
            )}
          </p>
          <label>
            {t("Status")}
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
            >
              <option value="open">{t("Open")}</option>
              <option value="resolved">{t("Afgehandeld")}</option>
            </select>
          </label>
          {loading ? (
            <p role="status">{t("Laden…")}</p>
          ) : !reports.length ? (
            <p>{t("Geen meldingen.")}</p>
          ) : (
            reports.map((r) => (
              <article className="moderation-report" key={r.id}>
                <h3>
                  {r.hidden ? (
                    r.title
                  ) : (
                    <a href={`#post=${encodeURIComponent(r.messageId)}`}>
                      {r.title}
                    </a>
                  )}
                </h3>
                <p>
                  {r.poster} {t("· Gemeld door")} {r.reporter} ·{" "}
                  {dateTime(r.createdAt)}
                </p>
                <p className="post-description">{r.reason}</p>
                <div className="library-tool-row">
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(`/moderation/reports/${r.id}`, {
                        action: r.hidden ? "restore" : "hide",
                      })
                    }
                  >
                    {r.hidden
                      ? t("Spot herstellen")
                      : t("Spot voor iedereen verbergen")}
                  </button>
                  {status === "open" && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void act(`/moderation/reports/${r.id}`, {
                          action: "dismiss",
                        })
                      }
                    >
                      {t("Melding afhandelen")}
                    </button>
                  )}
                </div>
              </article>
            ))
          )}
          <div className="library-tool-row">
            <button
              disabled={!offset || loading || busy}
              onClick={() => setOffset((n) => Math.max(0, n - 50))}
            >
              {t("Vorige")}
            </button>
            <button
              disabled={reports.length < 50 || loading || busy}
              onClick={() => setOffset((n) => n + 50)}
            >
              {t("Volgende")}
            </button>
          </div>
        </section>
      )}
      {isAdmin && <ModerationLog revision={refresh} />}
    </div>
  );
}
export function ReportSpot({
  id,
  poster,
  onChange,
}: {
  id: string;
  poster: string;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [blocked, setBlocked] = useState(false);
  const [reason, setReason] = useState(""),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    const c = new AbortController();
    api<{ items: { poster: string }[] }>("/library/blocks", {
      signal: c.signal,
    })
      .then((r) =>
        setBlocked(
          r.items.some((b) => b.poster.toLowerCase() === poster.toLowerCase()),
        ),
      )
      .catch(() => {});
    return () => c.abort();
  }, [poster]);
  async function run(report: boolean) {
    setBusy(true);
    setError("");
    try {
      if (report) {
        await api(`/spots/${encodeURIComponent(id)}/report`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        setMessage("Melding verstuurd naar de beheerder.");
        setOpen(false);
      } else {
        await api("/library/blocks", {
          method: "PUT",
          body: JSON.stringify({ poster, blocked: !blocked }),
        });
        setBlocked(!blocked);
        setMessage(
          blocked
            ? "Afzender gedeblokkeerd."
            : "Afzender verborgen uit jouw zoekresultaten.",
        );
        onChange();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="post-moderation">
      <IncomingReportCount id={id} />
      <h3>{t("Moderatie")}</h3>
      <button disabled={busy} onClick={() => void run(false)}>
        {blocked ? t("Afzender deblokkeren") : t("Afzender blokkeren")}
      </button>{" "}
      <button onClick={() => setOpen(!open)}>{t("Spot melden")}</button>
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(true);
          }}
        >
          <label>
            {t("Reden")}
            <textarea
              required
              minLength={3}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <button disabled={busy || reason.trim().length < 3}>
            {t("Melding versturen")}
          </button>
        </form>
      )}
      <UsenetReport key={id} id={id} />
      {message && <p role="status">{t(message)}</p>}
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
    </div>
  );
}
