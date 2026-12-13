import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
type Smtp = {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  from: string;
  passwordSet: boolean;
};
export function NotificationSettings({ admin = false }: { admin?: boolean }) {
  const [smtp, setSmtp] = useState<Smtp | null>(null),
    [pref, setPref] = useState({
      enabled: false,
      email: "",
      configured: false,
    }),
    [password, setPassword] = useState(""),
    [clear, setClear] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api(admin ? "/settings/smtp" : "/settings/notification-email", {
      signal: c.signal,
    })
      .then((r) => (admin ? setSmtp(r as Smtp) : setPref(r as typeof pref)))
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [admin]);
  return (
    <section className="settings-card">
      <h2>{t(admin ? "Notification email server" : "Email notifications")}</h2>
      <p>
        {t(
          admin
            ? "SMTP credentials are stored encrypted in the database. TLS is required; no test email is sent when saving."
            : "Receive email for new saved-filter matches. Enable notifications on the filters you want to follow.",
        )}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          setSaved(false);
          const payload =
            admin && smtp
              ? {
                  enabled: smtp.enabled,
                  host: smtp.host,
                  port: smtp.port,
                  secure: smtp.secure,
                  username: smtp.username,
                  from: smtp.from,
                  ...(clear || password
                    ? { password: clear ? "" : password }
                    : {}),
                }
              : { enabled: pref.enabled, email: pref.email };
          void api(admin ? "/settings/smtp" : "/settings/notification-email", {
            method: "PUT",
            body: JSON.stringify(payload),
          })
            .then(() => {
              setSaved(true);
              setPassword("");
              setClear(false);
            })
            .catch((e) => setError(e.message))
            .finally(() => setBusy(false));
        }}
      >
        <fieldset disabled={busy || (admin && !smtp)}>
          {admin && smtp ? (
            <>
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={smtp.enabled}
                  onChange={(e) =>
                    setSmtp({ ...smtp, enabled: e.target.checked })
                  }
                />
                {t("Enable email delivery")}
              </label>
              <div className="nntp-fields">
                <label>
                  {t("SMTP host")}
                  <input
                    value={smtp.host}
                    required={smtp.enabled}
                    maxLength={253}
                    onChange={(e) => setSmtp({ ...smtp, host: e.target.value })}
                  />
                </label>
                <label>
                  {t("Port")}
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={smtp.port}
                    onChange={(e) =>
                      setSmtp({ ...smtp, port: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  {t("TLS mode")}
                  <select
                    value={smtp.secure ? "tls" : "starttls"}
                    onChange={(e) =>
                      setSmtp({ ...smtp, secure: e.target.value === "tls" })
                    }
                  >
                    <option value="starttls">STARTTLS</option>
                    <option value="tls">TLS</option>
                  </select>
                </label>
                <label>
                  {t("Sender email")}
                  <input
                    type="email"
                    value={smtp.from}
                    required={smtp.enabled}
                    onChange={(e) => setSmtp({ ...smtp, from: e.target.value })}
                  />
                </label>
                <label>
                  {t("Username")}
                  <input
                    value={smtp.username}
                    autoComplete="off"
                    onChange={(e) =>
                      setSmtp({ ...smtp, username: e.target.value })
                    }
                  />
                </label>
                <label>
                  {t("Password")}
                  <input
                    type="password"
                    value={password}
                    placeholder={t("Leave blank to keep the saved password")}
                    autoComplete="new-password"
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              </div>
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={clear}
                  onChange={(e) => setClear(e.target.checked)}
                />
                {t("Clear saved credential")}
              </label>
            </>
          ) : (
            <>
              <label>
                {t("Email address")}
                <input
                  type="email"
                  value={pref.email}
                  required={pref.enabled}
                  maxLength={254}
                  onChange={(e) => setPref({ ...pref, email: e.target.value })}
                />
              </label>
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={pref.enabled}
                  disabled={!pref.configured}
                  onChange={(e) =>
                    setPref({ ...pref, enabled: e.target.checked })
                  }
                />
                {t("Enable email delivery")}
              </label>
              {!pref.configured && (
                <p>{t("An administrator must configure SMTP first.")}</p>
              )}
            </>
          )}
          <button disabled={busy}>{t("Save settings")}</button>
        </fieldset>
      </form>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {saved && <p role="status">{t("Settings saved")}</p>}
    </section>
  );
}
