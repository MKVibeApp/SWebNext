import { t } from "./i18n";
import { LanguagePicker } from "./LanguagePicker";
import { getLanguage } from "./i18n";
import { useState, type FormEvent } from "react";
import { api } from "./api";
export function SetupPage({ onComplete }: { onComplete: () => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (data.get("password") !== data.get("confirm")) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api("/setup", {
        method: "POST",
        body: JSON.stringify({
          language: getLanguage(),
          username: data.get("username"),
          password: data.get("password"),
          publicUrl: data.get("publicUrl"),
          nntp: {
            host: data.get("host"),
            port: Number(data.get("port")),
            tls: data.get("security") === "tls",
            starttls: data.get("security") === "starttls",
            username: data.get("nntpUsername"),
            password: data.get("nntpPassword"),
            group: data.get("group"),
            commentGroup: data.get("commentGroup"),
          },
        }),
      });
      onComplete();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="setup-page">
      <LanguagePicker />
      <p className="eyebrow">{t("SWebNext · AN MKVibe.app PRODUCT")}</p>
      <h1>{t("Make yourself at home.")}</h1>
      <p className="muted">
        {t(
          "Create your administrator account and connect Usenet. Your settings are saved in the database.",
        )}
      </p>
      <form onSubmit={submit}>
        <fieldset disabled={busy} className="settings-card">
          <h2>{t("Administrator account")}</h2>
          <div className="nntp-fields">
            <label>
              {t("Username")}
              <input
                name="username"
                autoComplete="username"
                required
                maxLength={200}
              />
            </label>
            <label>
              {t("Password")}
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={16}
                maxLength={1024}
              />
              <small>{t("At least 16 characters.")}</small>
            </label>
            <label>
              {t("Confirm password")}
              <input
                name="confirm"
                type="password"
                autoComplete="new-password"
                required
              />
            </label>
          </div>
          <h2>{t("Usenet connection")}</h2>
          <p className="field-help">
            {t(
              "You can leave the hostname blank and configure Usenet later in Settings.",
            )}
          </p>
          <div className="nntp-fields">
            <label>
              {t("Server hostname")}
              <input name="host" placeholder="news.example.com" />
            </label>
            <label>
              {t("Port")}
              <input
                name="port"
                type="number"
                min={1}
                max={65535}
                defaultValue={563}
                required
              />
            </label>
            <label>
              {t("Connection security")}
              <select
                name="security"
                defaultValue="tls"
                onChange={(e) => {
                  const port = e.target.form?.elements.namedItem(
                    "port",
                  ) as HTMLInputElement | null;
                  if (port && ["119", "563"].includes(port.value))
                    port.value = e.target.value === "tls" ? "563" : "119";
                }}
              >
                <option value="tls">{t("TLS (usually port 563)")}</option>
                <option value="starttls">
                  {t("STARTTLS (usually port 119)")}
                </option>
                <option value="none">{t("Unencrypted")}</option>
              </select>
            </label>
            <label>
              {t("NNTP username")}
              <input name="nntpUsername" autoComplete="off" />
            </label>
            <label>
              {t("NNTP password")}
              <input name="nntpPassword" type="password" autoComplete="off" />
            </label>
            <label>
              {t("Spot group")}
              <input name="group" defaultValue="free.pt" required />
            </label>
            <label>
              {t("Comment group")}
              <input name="commentGroup" defaultValue="free.usenet" required />
            </label>
          </div>
          <h2>{t("Public address")}</h2>
          <label>
            {t("Public URL (optional)")}
            <input
              name="publicUrl"
              type="url"
              placeholder="https://swebnext.example.com"
            />
          </label>
          <p className="field-help">
            {t(
              "Used in Newznab download links. An HTTPS address enables secure sign-in cookies; open that address to sign in.",
            )}
          </p>
          {error && (
            <p role="alert" className="error">
              {t(error)}
            </p>
          )}
          <div className="settings-actions">
            <button className="primary" disabled={busy}>
              {busy ? t("Saving…") : t("Create account and save settings")}
            </button>
          </div>
        </fieldset>
      </form>
    </main>
  );
}
