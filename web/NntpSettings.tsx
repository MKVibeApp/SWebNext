import { t } from "./i18n";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import type { NntpSettings as Settings } from "../src/nntp-settings";
type PublicSettings = Omit<Settings, "password"> & { passwordSet: boolean };
export function NntpSettings() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<PublicSettings>("/settings/nntp", { signal: controller.signal })
      .then(setSettings)
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { passwordSet, ...values } = settings;
      const result = await api<PublicSettings>("/settings/nntp", {
        method: "PUT",
        body: JSON.stringify({
          ...values,
          ...(clearPassword ? { password: "" } : password ? { password } : {}),
        }),
      });
      setSettings(result);
      setPassword("");
      setClearPassword(false);
      setMessage(
        "Saved. New content requests use these settings; retrieval switches after its current cycle.",
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>{t("Usenet connection")}</h2>
      <p className="muted">
        {t(
          "Configure the server used for posts, images and comments. Leave the host empty to pause new connections.",
        )}
      </p>
      {!settings && !error && (
        <p role="status">{t("Loading connection settings…")}</p>
      )}
      {settings && (
        <fieldset className="nntp-fields" disabled={saving}>
          <label>
            {t("Server hostname")}
            <input
              value={settings.host}
              placeholder="news.example.com"
              onChange={(e) =>
                setSettings({ ...settings, host: e.target.value })
              }
              autoComplete="off"
            />
          </label>
          <label>
            {t("Port")}
            <input
              type="number"
              min="1"
              max="65535"
              required
              value={settings.port}
              onChange={(e) =>
                setSettings({ ...settings, port: Number(e.target.value) })
              }
            />
          </label>
          <label>
            {t("Connection security")}
            <select
              value={
                settings.tls ? "tls" : settings.starttls ? "starttls" : "none"
              }
              onChange={(e) =>
                setSettings({
                  ...settings,
                  tls: e.target.value === "tls",
                  starttls: e.target.value === "starttls",
                  port: [119, 563].includes(settings.port)
                    ? e.target.value === "tls"
                      ? 563
                      : 119
                    : settings.port,
                })
              }
            >
              <option value="tls">{t("TLS (usually port 563)")}</option>
              <option value="starttls">
                {t("STARTTLS (usually port 119)")}
              </option>
              <option value="none">{t("Unencrypted")}</option>
            </select>
            <small>
              {t(
                "STARTTLS must succeed before signing in; certificate verification remains enabled.",
              )}
            </small>
          </label>
          <label>
            {t("Username")}
            <input
              value={settings.username}
              onChange={(e) =>
                setSettings({ ...settings, username: e.target.value })
              }
              autoComplete="off"
            />
          </label>
          <label>
            {t("Password")}
            <input
              type="password"
              value={password}
              disabled={clearPassword}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                settings.passwordSet
                  ? t("Saved password — leave blank to keep")
                  : t("Enter provider password")
              }
              autoComplete="new-password"
            />
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={clearPassword}
              onChange={(e) => setClearPassword(e.target.checked)}
            />
            {t("Clear saved password")}
          </label>
          <label>
            {t("Spot group")}
            <input
              required
              value={settings.group}
              onChange={(e) =>
                setSettings({ ...settings, group: e.target.value })
              }
            />
          </label>
          <label>
            {t("Comment group")}
            <input
              required
              value={settings.commentGroup}
              onChange={(e) =>
                setSettings({ ...settings, commentGroup: e.target.value })
              }
            />
          </label>
          <label>
            {t("Binary posting group")}
            <input
              required
              value={settings.binaryGroup}
              onChange={(e) =>
                setSettings({ ...settings, binaryGroup: e.target.value })
              }
            />
          </label>
          <label>
            {t("Spam report group")}
            <input
              required
              value={settings.reportGroup}
              onChange={(e) =>
                setSettings({ ...settings, reportGroup: e.target.value })
              }
            />
          </label>
          <button className="primary" type="submit">
            {saving ? t("Saving…") : t("Save connection")}
          </button>
        </fieldset>
      )}
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {message && (
        <p className="success" role="status">
          {t(message)}
        </p>
      )}
    </form>
  );
}
