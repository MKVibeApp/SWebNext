import { NotificationSettings } from "./NotificationSettings";
import { AppearanceSettings } from "./Appearance";
import { SecurityGroups } from "./SecurityGroups";
import { CentralBlocklistSettings } from "./CentralBlocklistSettings";
import { SpotnetIdentity } from "./SpotnetIdentity";
import { RetentionSettings } from "./RetentionSettings";
import { t, locale } from "./i18n";
import { LanguagePicker } from "./LanguagePicker";
import { MetadataSettings, MetadataCredits } from "./MetadataSettings";
import { DownloadSettings } from "./DownloadSettings";
import { UsersSettings } from "./UsersSettings";
import { GeneralSettings, AccountSettings } from "./GeneralSettings";
import { ApiSettings } from "./ApiSettings";
import { CacheSettings } from "./CacheSettings";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { NntpSettings } from "./NntpSettings";
import { api } from "./api";

function RetrievalSettings() {
  const [since, setSince] = useState("");
  const [saved, setSaved] = useState("");
  const [initialArticles, setInitialArticles] = useState(5000);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<{ since: string; initialArticles: number }>("/settings/retrieval", {
      signal: controller.signal,
    })
      .then((settings) => {
        setLoaded(true);
        setSince(settings.since);
        setSaved(settings.since);
        setInitialArticles(settings.initialArticles);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await api("/settings/retrieval", {
        method: "PUT",
        body: JSON.stringify({ since }),
      });
      setSaved(since);
      setMessage(
        "Saved. The worker will apply your settings after its current batch.",
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <form className="settings-card" onSubmit={save}>
        <div className="card-heading">
          <span className="icon-tile">↻</span>
          <div>
            <h2>{t("Library history")}</h2>
            <p>{t("Applied to spots and comments.")}</p>
          </div>
        </div>
        {loading ? (
          <p role="status">{t("Loading settings…")}</p>
        ) : (
          <>
            <label className="field-label" htmlFor="since">
              {t("Retrieve posts from")}
            </label>
            <input
              id="since"
              type="date"
              value={since}
              onChange={(event) => {
                setSince(event.target.value);
                setMessage("");
              }}
              disabled={saving || !loaded}
            />
            <p className="field-help">
              {t(
                "Include posts dated on or after this day, starting at midnight UTC. Leave blank to use the latest",
              )}{" "}
              {initialArticles.toLocaleString(locale())}{" "}
              {t("articles for a new index.")}
            </p>
            <div className="info-note">
              {t(
                "Changing the date starts a resumable scan of available history. It can take a while; your existing posts stay in the library. Saving the same date continues the current scan.",
              )}
            </div>
            <div className="settings-actions">
              <button className="primary" disabled={saving || !loaded}>
                {saving ? t("Saving…") : t("Save settings")}
              </button>
              {since !== saved && (
                <span className="muted">{t("Unsaved changes")}</span>
              )}
            </div>
          </>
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
      <section className="settings-card">
        <h2>{t("All your categories")}</h2>
        <p className="muted">
          {t(
            "Image, Sound, Games and Applications all come from the Spotnet index in",
          )}{" "}
          <code>free.pt</code>
          {t(". Comments are retrieved from")} <code>free.usenet</code>
          {t(". You don’t need to add individual binary newsgroups.")}
        </p>
      </section>
    </>
  );
}

const settingsTabs = [
  {
    id: "account",
    label: "Account",
    description: "Your language and sign-in details.",
  },
  {
    id: "downloads",
    label: "Downloads",
    description: "Choose where NZBs are sent and map download categories.",
  },
  {
    id: "usenet",
    label: "Usenet",
    description: "Connect to your provider and choose where retrieval starts.",
    admin: true,
  },
  {
    id: "library",
    label: "Library",
    description: "Manage background caching and how long spots are kept.",
    admin: true,
  },
  {
    id: "integrations",
    label: "Integrations",
    description: "API access and external metadata services.",
  },
  {
    id: "administration",
    label: "Administration",
    description: "Application defaults and user access.",
    admin: true,
  },
] as const;

export function SettingsPage({
  isAdmin,
  onLibraryChange,
}: {
  isAdmin: boolean;
  onLibraryChange?: () => void;
}) {
  const tabs = settingsTabs.filter((tab) => !("admin" in tab) || isAdmin);
  const [active, setActive] = useState("account");
  const [visited, setVisited] = useState<string[]>(["account"]);
  function select(id: string) {
    setActive(id);
    setVisited((previous) =>
      previous.includes(id) ? previous : [...previous, id],
    );
  }
  return (
    <section className="settings-page">
      <div className="page-heading">
        <div>
          <h1>{t("Settings")}</h1>
          <p className="muted">
            {t("Manage your account, connections and library.")}
          </p>
        </div>
      </div>
      <div
        className="settings-tabs"
        role="tablist"
        aria-label={t("Settings sections")}
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`settings-tab-${tab.id}`}
            aria-controls={`settings-panel-${tab.id}`}
            aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1}
            onClick={() => select(tab.id)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
              else if (event.key === "ArrowLeft")
                next = (index - 1 + tabs.length) % tabs.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = tabs.length - 1;
              else return;
              event.preventDefault();
              select(tabs[next]!.id);
              document
                .getElementById(`settings-tab-${tabs[next]!.id}`)
                ?.focus();
            }}
          >
            {t(tab.label)}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <section
          key={tab.id}
          className="settings-panel"
          role="tabpanel"
          id={`settings-panel-${tab.id}`}
          aria-labelledby={`settings-tab-${tab.id}`}
          hidden={active !== tab.id}
          tabIndex={0}
        >
          {visited.includes(tab.id) && (
            <>
              <p className="settings-section-description">
                {t(tab.description)}
              </p>
              {tab.id === "account" && (
                <>
                  <section className="settings-card">
                    <h2>{t("Language")}</h2>
                    <LanguagePicker signedIn />
                  </section>
                  <AccountSettings />
                  <AppearanceSettings />
                  <NotificationSettings />
                  <SpotnetIdentity />
                </>
              )}
              {tab.id === "downloads" && (
                <>
                  <DownloadSettings />
                  {isAdmin && <DownloadSettings shared />}
                </>
              )}
              {tab.id === "usenet" && isAdmin && (
                <>
                  <NntpSettings />
                  <RetrievalSettings />
                </>
              )}
              {tab.id === "library" && isAdmin && (
                <>
                  <CacheSettings />
                  <RetentionSettings />
                </>
              )}
              {tab.id === "integrations" && (
                <>
                  <ApiSettings />
                  {isAdmin ? <MetadataSettings /> : <MetadataCredits />}
                </>
              )}
              {tab.id === "administration" && isAdmin && (
                <>
                  <GeneralSettings />
                  <UsersSettings />
                  <SecurityGroups />
                  <NotificationSettings admin />
                  <CentralBlocklistSettings onChange={onLibraryChange} />
                  <CentralBlocklistSettings
                    kind="whitelist"
                    onChange={onLibraryChange}
                  />
                </>
              )}
            </>
          )}
        </section>
      ))}
    </section>
  );
}
