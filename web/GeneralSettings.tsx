import { t } from "./i18n";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import type { GeneralSettings as Settings } from "../src/installation";
export function GeneralSettings() {
  const [value, setValue] = useState<Settings | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Settings>("/settings/general")
      .then(setValue)
      .catch((e) => setError(e.message));
  }, []);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/settings/general", {
        method: "PUT",
        body: JSON.stringify({
          ...value,
          theme: (await api<Settings>("/settings/general")).theme,
        }),
      });
      setMessage("Saved. Changes apply without restarting.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>{t("Application settings")}</h2>
      {value && (
        <fieldset className="nntp-fields" disabled={busy}>
          <label>
            {t("Public URL (optional)")}
            <input
              type="url"
              value={value.publicUrl}
              placeholder="https://swebnext.example.com"
              onChange={(e) =>
                setValue({ ...value, publicUrl: e.target.value })
              }
            />
            <small>
              {t(
                "HTTPS enables secure login cookies. Sign in using that public address.",
              )}
            </small>
          </label>
          <label>
            {t("Initial articles")}
            <input
              type="number"
              min={1}
              max={1000000}
              required
              value={value.initialArticles}
              onChange={(e) =>
                setValue({ ...value, initialArticles: Number(e.target.value) })
              }
            />
          </label>
          <label>
            {t("Header retrieval interval (seconds)")}
            <input
              type="number"
              min={10}
              max={86400}
              required
              value={value.retrievalIntervalSeconds}
              onChange={(e) =>
                setValue({
                  ...value,
                  retrievalIntervalSeconds: Number(e.target.value),
                })
              }
            />
          </label>
          <label>
            {t("Headers per batch")}
            <input
              type="number"
              min={1}
              max={5000}
              required
              value={value.retrievalBatchSize}
              onChange={(e) =>
                setValue({
                  ...value,
                  retrievalBatchSize: Number(e.target.value),
                })
              }
            />
          </label>
          <div className="settings-actions">
            <button className="primary">
              {busy ? t("Saving…") : t("Save settings")}
            </button>
          </div>
        </fieldset>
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
export function AccountSettings() {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api("/settings/account", {
        method: "PUT",
        body: JSON.stringify({
          username: data.get("username"),
          currentPassword: data.get("currentPassword"),
          ...(data.get("password") ? { password: data.get("password") } : {}),
        }),
      });
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>{t("My account")}</h2>
      <p className="muted">
        {t("Updating your account signs out your sessions.")}
      </p>
      <fieldset className="nntp-fields" disabled={busy}>
        <label>
          {t("Username")}
          <input
            name="username"
            required
            maxLength={200}
            autoComplete="username"
          />
        </label>
        <label>
          {t("Current password")}
          <input
            name="currentPassword"
            required
            type="password"
            autoComplete="current-password"
          />
        </label>
        <label>
          {t("New password (optional)")}
          <input
            name="password"
            type="password"
            minLength={16}
            maxLength={1024}
            autoComplete="new-password"
          />
        </label>
        <div className="settings-actions">
          <button className="primary">
            {busy ? t("Saving…") : t("Save account")}
          </button>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
    </form>
  );
}
