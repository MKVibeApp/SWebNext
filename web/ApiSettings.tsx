import { t } from "./i18n";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import type { ApiKeyInfo } from "../src/api-keys";
export function ApiSettings() {
  const [keys, setKeys] = useState<ApiKeyInfo[]>([]),
    [name, setName] = useState(""),
    [secret, setSecret] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [revokeId, setRevokeId] = useState<number | null>(null);
  async function refresh() {
    const data = await api<{ items: ApiKeyInfo[] }>("/settings/api-keys");
    setKeys(data.items);
  }
  useEffect(() => {
    const controller = new AbortController();
    api<{ items: ApiKeyInfo[] }>("/settings/api-keys", {
      signal: controller.signal,
    })
      .then((data) => {
        setKeys(data.items);
        setLoaded(true);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, []);
  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSecret("");
    try {
      const result = await api<ApiKeyInfo & { key: string }>(
        "/settings/api-keys",
        { method: "POST", body: JSON.stringify({ name }) },
      );
      setSecret(result.key);
      setName("");
      await refresh();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: number) {
    setBusy(true);
    setError("");
    try {
      await api(`/settings/api-keys/${id}`, { method: "DELETE" });
      setRevokeId(null);
      await refresh();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card">
      <h2>{t("Newznab API")}</h2>
      <p className="muted">
        {t(
          "Connect Sonarr, Radarr or Prowlarr using a Newznab indexer. Use this server’s reachable address and API path",
        )}{" "}
        <code>/api</code>.
      </p>
      <p className="field-help">
        {t(
          "Title and ID searches are available depending on the configured metadata providers.",
        )}
      </p>
      <form className="api-key-form" onSubmit={create}>
        <label>
          {t("Key name")}
          <input
            required
            maxLength={80}
            value={name}
            placeholder={t("e.g. Sonarr")}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button className="primary" disabled={busy || !loaded}>
          {t("Create API key")}
        </button>
      </form>
      {secret && (
        <div className="info-note">
          <p>{t("Copy this key now. It is shown only once.")}</p>
          <code className="api-secret">{secret}</code>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              navigator.clipboard
                .writeText(secret)
                .catch(() => setError("Select and copy the key manually."));
            }}
          >
            {t("Copy key")}
          </button>
        </div>
      )}
      <ul className="api-key-list">
        {keys.map((key) => (
          <li key={key.id}>
            <span>
              <strong>{key.name}</strong> · <code>{key.prefix}…</code>
            </span>
            {revokeId === key.id ? (
              <span>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => revoke(key.id)}
                >
                  {t("Confirm revoke")}
                </button>
                <button
                  className="text-button"
                  onClick={() => setRevokeId(null)}
                >
                  {t("Cancel")}
                </button>
              </span>
            ) : (
              <button
                className="text-button"
                disabled={busy}
                onClick={() => setRevokeId(key.id)}
              >
                {t("Revoke")}
              </button>
            )}
          </li>
        ))}
      </ul>
      {loaded && !keys.length && (
        <p className="muted">{t("No active API keys.")}</p>
      )}
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
    </section>
  );
}
