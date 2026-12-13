import { t } from "./i18n";
import { useEffect, useState } from "react";
import { api } from "./api";
export type SavedQuery = Record<string, string | number>;
type Saved = { id: number; name: string; query: SavedQuery; notify?: boolean };
export function LibraryTools({
  query,
  onClearClassic,
  onApply,
  onRefresh,
}: {
  query: SavedQuery;
  onClearClassic?: () => void;
  onApply: (q: SavedQuery) => void;
  onRefresh: () => void;
}) {
  const [items, setItems] = useState<Saved[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"read-all" | "clear-downloads" | null>(
    null,
  );
  async function load() {
    setItems((await api<{ items: Saved[] }>("/library/filters")).items);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(update: boolean) {
    await run(async () => {
      await api(`/library/filters${update ? `/${selected}` : ""}`, {
        method: update ? "PUT" : "POST",
        body: JSON.stringify({ name, query }),
      });
      await load();
      setMessage("Filter opgeslagen.");
    });
  }
  return (
    <details className="list-filter-panel library-tools">
      <summary>
        {t("Opgeslagen filters & bibliotheek")}
        {query.classic ? " · filter XML" : ""}
      </summary>
      <div className="library-tools-body">
        {query.classic && (
          <p>
            {t("Classic filter active")}{" "}
            <button className="secondary" onClick={onClearClassic}>
              {t("Clear classic filter")}
            </button>
          </p>
        )}
        <div className="library-tool-row">
          <label>
            {t("Opgeslagen filter")}
            <select
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setName(
                  items.find((i) => String(i.id) === e.target.value)?.name ??
                    "",
                );
              }}
            >
              <option value="">{t("Kies een filter")}</option>
              {items.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={!selected || busy}
            onClick={() => {
              const item = items.find((i) => String(i.id) === selected);
              if (item) onApply(item.query);
            }}
          >
            {t("Toepassen")}
          </button>
          <button
            disabled={!selected || busy}
            onClick={() =>
              void run(async () => {
                await api(`/library/filters/${selected}`, { method: "DELETE" });
                setSelected("");
                setName("");
                await load();
              })
            }
          >
            {t("Verwijderen")}
          </button>
        </div>
        {selected && (
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={
                items.find((i) => String(i.id) === selected)?.notify ?? false
              }
              onChange={(e) => {
                const enabled = e.target.checked;
                void run(async () => {
                  await api(`/library/filters/${selected}/notifications`, {
                    method: "PUT",
                    body: JSON.stringify({ enabled }),
                  });
                  await load();
                });
              }}
            />
            {t("Notify me about new matching spots")}
          </label>
        )}
        <div className="library-tool-row">
          <label>
            {t("Naam")}
            <input
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("Bijvoorbeeld: recente films")}
            />
          </label>
          <button
            disabled={!name.trim() || busy}
            onClick={() => void save(false)}
          >
            {t("Huidige filters opslaan")}
          </button>
          <button
            disabled={!selected || !name.trim() || busy}
            onClick={() => void save(true)}
          >
            {t("Geselecteerd filter bijwerken")}
          </button>
        </div>
        <p className="muted">
          {t(
            "Slaat je zoekopdracht, categorieën, filters en sortering op voor je eigen account.",
          )}
        </p>
        <div className="library-tool-row">
          <a className="secondary" href="/api/library/filters/export">
            {t("Export filters")}
          </a>
          <a className="secondary" href="/api/library/filters/export.xml">
            {t("Export filter XML")}
          </a>
          <label>
            {t("Import filters")}
            <input
              type="file"
              accept=".json,.xml,application/json,application/xml"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                void run(async () => {
                  if (file.size > 256 * 1024)
                    throw new Error(
                      "Choose a SWebNext filter file smaller than 256 KiB.",
                    );
                  const text = await file.text();
                  if (text.trimStart().startsWith("<")) {
                    await api("/library/filters/import.xml", {
                      method: "POST",
                      body: JSON.stringify({ xml: text }),
                    });
                    await load();
                    setMessage(
                      "Filters imported. Existing filters were kept; exact duplicates were skipped.",
                    );
                    return;
                  }
                  let payload: unknown;
                  try {
                    payload = JSON.parse(text);
                  } catch {
                    throw new Error("This is not a valid JSON filter file.");
                  }
                  await api("/library/filters/import", {
                    method: "POST",
                    body: JSON.stringify(payload),
                  });
                  await load();
                  setMessage(
                    "Filters imported. Existing filters were kept; exact duplicates were skipped.",
                  );
                });
              }}
            />
          </label>
        </div>
        <p className="muted">
          {t(
            "Import SWebNext JSON or filter XML. Unsupported expressions are rejected without changing your filters.",
          )}
        </p>
        <div className="library-tool-row">
          <button disabled={busy} onClick={() => setConfirm("read-all")}>
            {t("Alles als gelezen markeren")}
          </button>
          <button disabled={busy} onClick={() => setConfirm("clear-downloads")}>
            {t("Downloadgeschiedenis wissen")}
          </button>
        </div>
        {confirm && (
          <div role="group" aria-label={t("Bevestigen")}>
            <p>
              {confirm === "read-all"
                ? t("Alle momenteel geïndexeerde spots als gelezen markeren?")
                : t(
                    "Alle downloadmarkeringen voor jouw account wissen? Dit verwijdert geen downloads bij je downloadclient.",
                  )}
            </p>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api("/library/action", {
                    method: "POST",
                    body: JSON.stringify({ action: confirm }),
                  });
                  setConfirm(null);
                  onRefresh();
                  setMessage("Bibliotheek bijgewerkt.");
                })
              }
            >
              {t("Bevestigen")}
            </button>{" "}
            <button disabled={busy} onClick={() => setConfirm(null)}>
              {t("Annuleren")}
            </button>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {t(error)}
          </p>
        )}
        {message && <p role="status">{t(message)}</p>}
      </div>
    </details>
  );
}
