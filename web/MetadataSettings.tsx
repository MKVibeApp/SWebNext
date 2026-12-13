import { t } from "./i18n";
import { useEffect, useState } from "react";
import { api } from "./api";
export function MetadataSettings() {
  const [value, setValue] = useState<{
      tvmaze: boolean;
      tokenSet: boolean;
    } | null>(null),
    [token, setToken] = useState(""),
    [clear, setClear] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    const c = new AbortController();
    api<{ tvmaze: boolean; tokenSet: boolean }>("/settings/metadata", {
      signal: c.signal,
    })
      .then(setValue)
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, []);
  return (
    <form
      className="settings-card"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!value) return;
        setBusy(true);
        setError("");
        setMessage("");
        try {
          setValue(
            await api("/settings/metadata", {
              method: "PUT",
              body: JSON.stringify({
                tvmaze: value.tvmaze,
                ...(clear
                  ? { tmdbToken: "" }
                  : token
                    ? { tmdbToken: token }
                    : {}),
              }),
            }),
          );
          setToken("");
          setClear(false);
          setMessage("Metadata-instellingen opgeslagen.");
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>{t("Newznab metadata")}</h2>
      <p>
        {t(
          "Zoeken op externe ID’s vertaalt een film of serie naar titels in je lokale index. De brondata worden kort gecachet; resultaten blijven afhankelijk van de naam van de spot.",
        )}
      </p>
      {value && (
        <fieldset className="nntp-fields" disabled={busy}>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={value.tvmaze}
              onChange={(e) => setValue({ ...value, tvmaze: e.target.checked })}
            />
            {t("TVmaze gebruiken voor series (TVDB, IMDb, TVmaze en TVRage)")}
          </label>
          <label>
            {t("TMDB API Read Access Token")}
            <input
              type="password"
              autoComplete="new-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                value.tokenSet
                  ? t("Opgeslagen — leeg laten om te behouden")
                  : t("Niet ingesteld")
              }
            />
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={clear}
              onChange={(e) => setClear(e.target.checked)}
            />
            {t("Opgeslagen token verwijderen")}
          </label>
          <p>
            {t(
              "Met een TMDB-token worden IMDb- en TMDB-ID’s voor films ondersteund, plus TMDB-ID’s voor series.",
            )}
          </p>
          <div className="settings-actions">
            <button className="primary">{t("Opslaan")}</button>
          </div>
        </fieldset>
      )}
      <MetadataCredits />
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {message && <p role="status">{t(message)}</p>}
    </form>
  );
}

export function MetadataCredits() {
  return (
    <aside className="metadata-credits">
      <h3>{t("Metadata-bronnen")}</h3>
      <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer">
        <img src="/brands/tmdb.svg" alt="TMDB" width="100" />
      </a>
      <p lang="en">
        This product uses the TMDB API but is not endorsed or certified by TMDB.
      </p>
      <p>
        {t("Seriegegevens van")}{" "}
        <a href="https://www.tvmaze.com" target="_blank" rel="noreferrer">
          TVmaze
        </a>{" "}
        (
        <a
          href="https://creativecommons.org/licenses/by-sa/4.0/"
          target="_blank"
          rel="noreferrer"
        >
          CC BY-SA
        </a>
        ).
      </p>
    </aside>
  );
}
