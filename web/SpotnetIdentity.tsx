import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { t } from "./i18n";
export function SpotnetIdentity() {
  const [identity, setIdentity] = useState<{
    name: string;
    spotterId: string;
  } | null>(null);
  const [name, setName] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    api<{ identity: typeof identity }>("/account/spotnet", {
      signal: abort.signal,
    })
      .then((result) => {
        setIdentity(result.identity);
        setName(result.identity?.name ?? "");
        setReady(true);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const result = await api<{ identity: NonNullable<typeof identity> }>(
        "/account/spotnet",
        { method: "PUT", body: JSON.stringify({ name }) },
      );
      setIdentity(result.identity);
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>{t("Spotnet identity")}</h2>
      <p>
        {t(
          "Choose a public name for your comments. Your signing key is stored encrypted in the database and remains the same when you change this name.",
        )}
      </p>
      <label className="field-label" htmlFor="spotnet-name">
        {t("Public posting name")}
      </label>
      <input
        id="spotnet-name"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setSaved(false);
        }}
        minLength={2}
        maxLength={50}
        pattern="[A-Za-z0-9][A-Za-z0-9 _.\-]{1,49}"
        required
        disabled={!ready || busy}
      />
      <p className="field-help">
        {t(
          "Use 2–50 characters: letters A–Z, numbers, spaces, dots, underscores or hyphens. Start with a letter or number.",
        )}
      </p>
      {identity && (
        <p>
          {t("Spotnet ID")}: <code>{identity.spotterId}</code>
        </p>
      )}
      <div className="settings-actions">
        <button className="primary" disabled={!ready || busy}>
          {busy
            ? t("Saving…")
            : identity
              ? t("Save settings")
              : t("Create identity")}
        </button>
      </div>
      {saved && <p role="status">{t("Identity saved")}</p>}
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
    </form>
  );
}
