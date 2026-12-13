import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
const providers = ["imdbid", "tmdbid", "tvdbid", "tvmazeid", "rid"] as const;
type Entry = { family: string; provider: string; externalId: string };
export function SpotMetadata({ id }: { id: string }) {
  const [data, setData] = useState<{ items: Entry[]; editable: boolean }>({
      items: [],
      editable: false,
    }),
    [family, setFamily] = useState("movie"),
    [ids, setIds] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [owned, setOwned] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    api<{ owned: boolean }>(`/spots/${encodeURIComponent(id)}/ownership`, {
      signal: c.signal,
    })
      .then((r) => setOwned(r.owned))
      .catch(() => {});
    return () => c.abort();
  }, [id]);
  const path = `/spots/${encodeURIComponent(id)}/external-ids`;
  useEffect(() => {
    const c = new AbortController();
    api<typeof data>(path, { signal: c.signal })
      .then(setData)
      .catch(() => {});
    return () => c.abort();
  }, [path]);
  useEffect(
    () =>
      setIds(
        Object.fromEntries(
          data.items
            .filter((i) => i.family === family)
            .map((i) => [i.provider, i.externalId]),
        ),
      ),
    [data, family],
  );
  if (!data.editable && !data.items.length && !owned) return null;
  return (
    <details className="metadata-associations">
      <summary>{t("Confirmed external IDs")}</summary>
      <p>
        {t(
          "These links are confirmed by an administrator and take precedence over title matching in Newznab.",
        )}
      </p>
      {data.items.map((i) => (
        <p key={i.family + i.provider}>
          {i.family} · {i.provider}: {i.externalId}
        </p>
      ))}
      {owned && (
        <p>
          <a className="secondary" href={`#publish=${encodeURIComponent(id)}`}>
            {t("Replace or repost my spot")}
          </a>
        </p>
      )}
      {data.editable && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            void api(path, {
              method: "PUT",
              body: JSON.stringify({
                family,
                ids: Object.fromEntries(
                  Object.entries(ids).filter(([, v]) => v.trim()),
                ),
              }),
            })
              .then(() => api<typeof data>(path))
              .then(setData)
              .catch((e) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          <fieldset disabled={busy}>
            <label>
              {t("Type")}
              <select
                value={family}
                onChange={(e) => setFamily(e.target.value)}
              >
                <option value="movie">{t("Movies")}</option>
                <option value="tv">{t("Series")}</option>
              </select>
            </label>
            {providers
              .filter(
                (p) => family === "tv" || ["imdbid", "tmdbid"].includes(p),
              )
              .map((p) => (
                <label key={p}>
                  {p}
                  <input
                    value={ids[p] ?? ""}
                    maxLength={14}
                    onChange={(e) =>
                      setIds((v) => ({ ...v, [p]: e.target.value }))
                    }
                  />
                </label>
              ))}
            <button>{t("Confirm associations")}</button>
          </fieldset>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
    </details>
  );
}
