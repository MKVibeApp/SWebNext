import { t } from "./i18n";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import type { CacheSettings as Settings } from "../src/cache-settings";
export function CacheSettings() {
  const [settings, setSettings] = useState<Settings | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api<Settings>("/settings/cache", { signal: controller.signal })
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
      setSettings(
        await api<Settings>("/settings/cache", {
          method: "PUT",
          body: JSON.stringify(settings),
        }),
      );
      setMessage(
        "Saved. Sleeping jobs wake immediately; an active batch finishes before applying changes.",
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="settings-card" onSubmit={save}>
      <h2>{t("Background caching")}</h2>
      <p className="muted">
        {t("Prepare descriptions, images and comments before you open posts.")}
      </p>
      {!settings && !error && (
        <p role="status">{t("Loading cache settings…")}</p>
      )}
      {settings && (
        <fieldset className="nntp-fields" disabled={saving}>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) =>
                setSettings({ ...settings, enabled: e.target.checked })
              }
            />
            {t("Enable background caching")}
          </label>
          <label>
            {t("Maximum cache size (MiB)")}
            <input
              type="number"
              min="1"
              max="1048576"
              required
              value={settings.maxSizeMiB}
              onChange={(e) =>
                setSettings({ ...settings, maxSizeMiB: Number(e.target.value) })
              }
            />
            <span className="muted">
              {t(
                "1024 MiB = 1 GiB. Oldest cached images, NZBs, descriptions and comments are removed automatically. Posts remain available. Background caching pauses at 90% capacity; uncached content loads when opened.",
              )}
            </span>
          </label>
          <label>
            {t("Pause between batches (seconds)")}
            <input
              type="number"
              min="0"
              max="86400"
              required
              value={settings.pauseSeconds}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  pauseSeconds: Number(e.target.value),
                })
              }
            />
            <span className="muted">
              {t("Set 0 to work continuously while posts are waiting.")}
            </span>
          </label>
          <label>
            {t("Check for new work every (seconds)")}
            <input
              type="number"
              min="5"
              max="86400"
              required
              value={settings.frequencySeconds}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  frequencySeconds: Number(e.target.value),
                })
              }
            />
            <span className="muted">
              {t("Frequency when caught up or background caching is disabled.")}
            </span>
          </label>
          <label>
            {t("Post retrieval connections")}
            <input
              type="number"
              min="1"
              max="500"
              required
              value={settings.retrievalConnections}
              onChange={(event) =>
                setSettings({
                  ...settings,
                  retrievalConnections: Number(event.target.value),
                })
              }
            />
            <span className="muted">
              {t(
                "Shared by opening posts and retrieving spot/comment headers.",
              )}
            </span>
          </label>
          <label>
            {t("Cache retrieval connections")}
            <input
              type="number"
              min="1"
              max="500"
              required
              value={settings.connections}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  connections: Number(e.target.value),
                })
              }
            />
            <span className="muted">
              {t(
                "Maximum parallel connections for background content caching.",
              )}
            </span>
          </label>
          <label>
            {t("Posts per batch")}
            <input
              type="number"
              min="1"
              max="500"
              required
              value={settings.batchSize}
              onChange={(e) =>
                setSettings({ ...settings, batchSize: Number(e.target.value) })
              }
            />
            <span className="muted">
              {t(
                "Choose at least as many posts as connections to use them all.",
              )}
            </span>
          </label>
          <button className="primary">
            {saving ? t("Saving…") : t("Save cache settings")}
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
