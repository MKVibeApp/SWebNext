import { useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
type Block = { poster: string; posterKey: string; spotterId: string };
export function IdentityBlocks({
  onChange,
  spot,
}: {
  onChange: () => void;
  spot?: {
    messageId: string;
    posterKey?: string | null;
    spotterId?: string | null;
  };
}) {
  const [items, setItems] = useState<Block[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    api<{ items: Block[] }>("/library/identity-blocks", { signal: c.signal })
      .then((r) => {
        if (!c.signal.aborted) setItems(r.items);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [revision]);
  async function change(key?: string) {
    setBusy(true);
    setError("");
    try {
      await api(
        key ? `/library/identity-blocks/${key}` : "/library/identity-blocks",
        {
          method: key ? "DELETE" : "POST",
          ...(key
            ? {}
            : { body: JSON.stringify({ messageId: spot!.messageId }) }),
        },
      );
      setRevision((n) => n + 1);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (spot && !spot.posterKey) return null;
  const blocked = spot && items.some((b) => b.posterKey === spot.posterKey);
  return (
    <section className={spot ? "post-moderation" : "settings-card"}>
      <h3>{t("Verified sender blocks")}</h3>
      <p>
        {t(
          "Blocks follow the verified signing key, even when the sender changes their name. The short Spotter ID is for display only.",
        )}
      </p>
      {spot ? (
        <>
          <p>
            {t("Spotter ID")}: <code>{spot.spotterId}</code>
          </p>
          <button
            disabled={busy}
            onClick={() => void change(blocked ? spot.posterKey! : undefined)}
          >
            {blocked ? t("Unblock signing key") : t("Block signing key")}
          </button>
        </>
      ) : (
        <>
          {!items.length && <p>{t("No signing keys blocked.")}</p>}
          {items.map((item) => (
            <div className="library-tool-row" key={item.posterKey}>
              <span>
                <strong>{item.poster}</strong> · <code>{item.spotterId}</code>
              </span>
              <button
                disabled={busy}
                onClick={() => void change(item.posterKey)}
              >
                {t("Unblock signing key")}
              </button>
            </div>
          ))}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
    </section>
  );
}
