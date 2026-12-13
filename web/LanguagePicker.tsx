import { useState } from "react";
import { api } from "./api";
import { setLanguage, t, useLanguage } from "./i18n";
import type { Language } from "../src/languages";
export function LanguagePicker({ signedIn = false }: { signedIn?: boolean }) {
  const language = useLanguage(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <div className="language-picker">
      <label>
        {t("Language")}
        <select
          aria-label={t("Language")}
          value={language}
          disabled={busy}
          onChange={async (event) => {
            const next = event.target.value as Language;
            setBusy(true);
            setError("");
            try {
              if (signedIn)
                await api("/settings/language", {
                  method: "PUT",
                  body: JSON.stringify({ language: next }),
                });
              setLanguage(next);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <option value="nl">Nederlands</option>
          <option value="en">English</option>
          <option value="fr">Français</option>
          <option value="de">Deutsch</option>
        </select>
      </label>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
    </div>
  );
}
