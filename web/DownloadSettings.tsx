import { t } from "./i18n";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import type { DownloadSettings as Settings } from "../src/download-client";
type PublicSettings = Omit<Settings, "secret"> & {
  secretSet: boolean;
  inherited?: boolean;
};
const categories = {
  movies: "Films",
  series: "Series",
  books: "Boeken",
  erotica: "Erotica",
  images: "Afbeeldingen / overig",
  music: "Muziek",
  games: "Games",
  applications: "Applicaties",
} as const;
export function DownloadSettings({ shared = false }: { shared?: boolean }) {
  const endpoint = shared
    ? "/settings/download-client"
    : "/settings/my-download-client";
  const [settings, setSettings] = useState<PublicSettings | null>(null),
    [secret, setSecret] = useState(""),
    [clear, setClear] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    const c = new AbortController();
    api<PublicSettings>(endpoint, { signal: c.signal })
      .then(setSettings)
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [endpoint]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    await run(async () => {
      const { secretSet, inherited, ...value } = settings;
      setSettings(
        await api<PublicSettings>(endpoint, {
          method: "PUT",
          body: JSON.stringify({
            ...value,
            ...(["file", "command"].includes(value.type)
              ? { directory: value.directory || "/downloads" }
              : {}),
            ...(clear ? { secret: "" } : secret ? { secret } : {}),
          }),
        }),
      );
      setSecret("");
      setClear(false);
      setMessage("Downloadinstellingen opgeslagen.");
    });
  }
  const local = settings && ["file", "command"].includes(settings.type);
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>
        {shared ? t("Gedeelde downloadclient") : t("Mijn downloadclient")}
      </h2>
      <p>
        {shared
          ? t("Standaard voor gebruikers zonder eigen downloadinstellingen.")
          : t(
              "Gebruik de gedeelde client of configureer je eigen client. Je gegevens zijn alleen voor jouw account beschikbaar.",
            )}
      </p>
      {settings?.inherited ? (
        <>
          <p>{t("Je gebruikt de gedeelde instellingen.")}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => setSettings({ ...settings, inherited: false })}
          >
            {t("Eigen client instellen")}
          </button>
        </>
      ) : (
        settings && (
          <>
            {!shared && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(endpoint, { method: "DELETE" });
                    setSettings(await api<PublicSettings>(endpoint));
                    setSecret("");
                    setClear(false);
                    setMessage("Gedeelde client wordt weer gebruikt.");
                  })
                }
              >
                {t("Terug naar gedeelde instellingen")}
              </button>
            )}
            <fieldset className="nntp-fields" disabled={busy}>
              <label>
                {t("Client")}
                <select
                  value={settings.type}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      type: e.target.value as Settings["type"],
                      paused: ["sabnzbd", "nzbget"].includes(e.target.value)
                        ? settings.paused
                        : false,
                    })
                  }
                >
                  <option value="disabled">{t("Uitgeschakeld")}</option>
                  <option value="sabnzbd">SABnzbd</option>
                  <option value="nzbget">NZBGet</option>
                  <option value="nzbvortex">NZBVortex</option>
                  {shared && (
                    <>
                      <option value="file">{t("NZB opslaan op server")}</option>
                      <option value="command">
                        {t("Serverprogramma uitvoeren")}
                      </option>
                    </>
                  )}
                </select>
              </label>
              {!local && settings.type !== "disabled" && (
                <>
                  <label>
                    {t("Server-URL")}
                    <input
                      type="url"
                      required
                      value={settings.url}
                      onChange={(e) =>
                        setSettings({ ...settings, url: e.target.value })
                      }
                      placeholder="http://sabnzbd:8080"
                    />
                    <span className="muted">
                      {t(
                        "Adres bereikbaar vanuit de container, zonder /api of /jsonrpc. Een reverse-proxypad mag wel.",
                      )}
                    </span>
                  </label>
                  {settings.type === "nzbget" && (
                    <label>
                      {t("Gebruikersnaam")}
                      <input
                        value={settings.username}
                        onChange={(e) =>
                          setSettings({ ...settings, username: e.target.value })
                        }
                      />
                    </label>
                  )}
                  <label>
                    {settings.type === "nzbget"
                      ? t("Wachtwoord")
                      : t("API-sleutel")}
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      placeholder={
                        settings.secretSet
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
                    {t("Opgeslagen sleutel verwijderen")}
                  </label>
                </>
              )}
              {local && (
                <label>
                  {t("Uitvoermap in de container")}
                  <input
                    value={settings.directory ?? "/downloads"}
                    onChange={(e) =>
                      setSettings({ ...settings, directory: e.target.value })
                    }
                    required
                  />
                  <span className="muted">
                    {t(
                      "/downloads gebruikt een persistent Docker-volume. Een eigen hostmap kun je hierop mounten. Opgeslagen NZB-bestanden blijven staan tot je ze opruimt.",
                    )}
                  </span>
                </label>
              )}
              {settings.type === "command" && (
                <>
                  <label>
                    {t("Programma (absoluut pad)")}
                    <input
                      required
                      value={settings.executable ?? ""}
                      onChange={(e) =>
                        setSettings({ ...settings, executable: e.target.value })
                      }
                      placeholder="/opt/scripts/process-nzb"
                    />
                  </label>
                  <label>
                    {t("Argumenten (één per regel)")}
                    <textarea
                      required
                      value={(settings.arguments ?? []).join("\n")}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          arguments: e.target.value.split("\n"),
                        })
                      }
                    />
                    <span className="muted">
                      {t("Gebruik")} {"{nzb}"}{" "}
                      {t("voor het NZB-pad; optioneel")} {"{title}"} {t("en")}{" "}
                      {"{category}"}
                      {t(
                        ". Geen shell-expansie. Het programma moet in de container beschikbaar zijn.",
                      )}
                    </span>
                  </label>
                </>
              )}
              <label>
                {t("Standaard downloadcategorie")}
                <input
                  value={settings.category}
                  onChange={(e) =>
                    setSettings({ ...settings, category: e.target.value })
                  }
                />
              </label>
              <details className="download-category-map">
                <summary>{t("Categorieën automatisch toewijzen")}</summary>
                <div className="list-filters">
                  {Object.entries(categories).map(([key, label]) => (
                    <label key={key}>
                      {t(label)}
                      <input
                        maxLength={200}
                        value={
                          settings.categoryMap?.[
                            key as keyof typeof categories
                          ] ?? ""
                        }
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            categoryMap: {
                              ...settings.categoryMap,
                              [key]: e.target.value,
                            },
                          })
                        }
                        placeholder={t("Standaardcategorie")}
                      />
                    </label>
                  ))}
                </div>
              </details>
              {["sabnzbd", "nzbget"].includes(settings.type) && (
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={settings.paused}
                    onChange={(e) =>
                      setSettings({ ...settings, paused: e.target.checked })
                    }
                  />
                  {t("Downloads gepauzeerd toevoegen")}
                </label>
              )}
              <div className="settings-actions">
                <button className="primary">{t("Opslaan")}</button>
                <button
                  type="button"
                  className="secondary"
                  disabled={settings.type === "disabled"}
                  onClick={() =>
                    void run(async () => {
                      await api(endpoint + "/test", { method: "POST" });
                      setMessage(
                        local
                          ? "Map en eventueel programma zijn toegankelijk. Er is geen programma uitgevoerd."
                          : "Verbinding en authenticatie geslaagd.",
                      );
                    })
                  }
                >
                  {t("Opgeslagen instellingen testen")}
                </button>
              </div>
            </fieldset>
          </>
        )
      )}
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {message && (
        <p role="status" className="success">
          {t(message)}
        </p>
      )}
    </form>
  );
}
