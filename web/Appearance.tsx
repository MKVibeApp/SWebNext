import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
const changed = "swebnext-appearance";
export function UserStyle({
  username,
  route,
}: {
  username: string;
  route: string;
}) {
  const [css, setCss] = useState("");
  useEffect(() => {
    const c = new AbortController();
    setCss("");
    if (!username) return;
    const load = () => {
      void api<{ css: string }>("/settings/appearance", { signal: c.signal })
        .then((r) => setCss(r.css))
        .catch(() => {});
    };
    load();
    window.addEventListener(changed, load);
    return () => {
      c.abort();
      window.removeEventListener(changed, load);
    };
  }, [username]);
  // Settings are always unstyled so users can recover from accidental hidden controls.
  return username && route !== "settings" && css ? <style>{css}</style> : null;
}
export function AppearanceSettings() {
  const [css, setCss] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api<{ css: string }>("/settings/appearance", { signal: c.signal })
      .then((r) => setCss(r.css))
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, []);
  return (
    <section className="settings-card">
      <h2>{t("Personal appearance")}</h2>
      <p>
        {t(
          "Custom CSS applies only to your account. It is disabled on Settings so you can always repair or clear it. Only use CSS you trust.",
        )}
      </p>
      <div className="settings-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setCss(
              ".spot-list td { padding-top: .45rem; padding-bottom: .45rem; }\n",
            );
            setSaved(false);
          }}
        >
          {t("Compact layout template")}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setCss(
              ".spot-list { font-size: 1.1rem; }\n.spot-list td { padding-top: 1rem; padding-bottom: 1rem; }\n",
            );
            setSaved(false);
          }}
        >
          {t("Large text template")}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([css], { type: "text/css" }),
            );
            const a = document.createElement("a");
            a.href = url;
            a.download = "swebnext-theme.css";
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          {t("Export appearance")}
        </button>
      </div>
      <label>
        {t("Import CSS template")}
        <input
          type="file"
          accept=".css,text/css"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (file.size > 32768) {
              setError("CSS template exceeds 32 KiB");
              return;
            }
            void file
              .text()
              .then((text) => {
                setCss(text);
                setSaved(false);
              })
              .catch((e) => setError(e.message));
          }}
        />
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          setSaved(false);
          void api("/settings/appearance", {
            method: "PUT",
            body: JSON.stringify({ css }),
          })
            .then(() => {
              setSaved(true);
              window.dispatchEvent(new Event(changed));
            })
            .catch((e) => setError(e.message))
            .finally(() => setBusy(false));
        }}
      >
        <label>
          {t("Custom CSS")}
          <textarea
            value={css}
            maxLength={32768}
            rows={12}
            spellCheck={false}
            onChange={(e) => {
              setCss(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <div className="settings-actions">
          <button disabled={busy}>{t("Save appearance")}</button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              setCss("");
              setSaved(false);
            }}
          >
            {t("Clear")}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {saved && <p role="status">{t("Appearance saved")}</p>}
    </section>
  );
}
