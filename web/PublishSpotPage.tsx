import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { t, genreLabel } from "./i18n";
import { categoryTree } from "../src/categories";
import type { PublicationSummary } from "../src/spot-publication";
import { SpotText } from "./SpotText";
import { bytes, dateTime } from "./format";
function fileData(file: File, max: number): Promise<string> {
  if (file.size > max)
    return Promise.reject(new Error("Uploaded file exceeds its size limit"));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read uploaded file"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.readAsDataURL(file);
  });
}
function statusText(status: string) {
  return t(
    status === "accepted"
      ? "Spot accepted by the Usenet server"
      : status === "prepared"
        ? "Ready for review"
        : status === "rejected"
          ? "Publication rejected by the Usenet server"
          : status === "failed"
            ? "Publication stopped before the next article was sent"
            : status === "discarded"
              ? "Draft discarded"
              : "Publication delivery is unconfirmed. Do not publish it again; some articles may already be on Usenet.",
  );
}
export function PublishSpotPage({ source }: { source?: string }) {
  const [identity, setIdentity] = useState<{
    name: string;
    spotterId: string;
  } | null>(null);
  const [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [title, setTitle] = useState(""),
    [description, setDescription] = useState(""),
    [tag, setTag] = useState(""),
    [website, setWebsite] = useState("");
  const [category, setCategory] = useState(0),
    [type, setType] = useState("z0"),
    [codes, setCodes] = useState<string[]>([]);
  const [image, setImage] = useState<File | null>(null),
    [nzb, setNzb] = useState<File | null>(null);
  const [draft, setDraft] = useState<PublicationSummary | null>(null),
    [items, setItems] = useState<PublicationSummary[]>([]);
  const tree = categoryTree.find((c) => c.id === category)!;
  async function refresh() {
    const result = await api<{ items: PublicationSummary[] }>("/publications");
    setItems(result.items);
    setDraft((current) =>
      current
        ? (result.items.find((i) => i.id === current.id) ?? current)
        : current,
    );
  }
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api<{ identity: typeof identity }>("/account/spotnet", {
        signal: controller.signal,
      }),
      api<{ items: PublicationSummary[] }>("/publications", {
        signal: controller.signal,
      }),
    ])
      .then(([who, history]) => {
        setIdentity(who.identity);
        setItems(history.items);
        setLoaded(true);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!source) return;
    const c = new AbortController();
    setBusy(true);
    api<{
      title: string;
      description: string;
      tag: string;
      website: string;
      category: number;
      subcategories: string[];
      image: string;
      imageType: string;
      nzb: string;
    }>(`/spots/${encodeURIComponent(source)}/repost-data`, { signal: c.signal })
      .then((r) => {
        setTitle(r.title);
        setDescription(r.description);
        setTag(r.tag);
        setWebsite(r.website);
        setCategory(r.category);
        setType(r.subcategories.find((c) => c.startsWith("z")) ?? "z0");
        setCodes(r.subcategories.filter((c) => !c.startsWith("z")));
        const binary = (s: string) =>
          Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
        setImage(
          new File([binary(r.image)], "original-image", { type: r.imageType }),
        );
        setNzb(
          new File([binary(r.nzb)], "original.nzb", {
            type: "application/x-nzb",
          }),
        );
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [source]);
  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (!image || !nzb) return;
    if (
      codes.length < 2 ||
      codes.length > 9 ||
      !codes.some((c) => c.startsWith("a"))
    ) {
      setError("Choose compatible categories, one type and one format");
      return;
    }
    if (/[^\x20-\x7e\xa0-\xff]/.test(title + tag)) {
      setError("Use Latin-1 characters for titles and tags");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const [imageData, nzbData] = await Promise.all([
        fileData(image, 1024 * 1024),
        fileData(nzb, 4 * 1024 * 1024),
      ]);
      const result = await api<PublicationSummary>("/publications", {
        method: "POST",
        body: JSON.stringify({
          ...(source ? { previousId: source } : {}),
          title,
          description,
          tag,
          website,
          category,
          subcategories: [type, ...codes],
          image: imageData,
          nzb: nzbData,
        }),
      });
      setDraft(result);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function publish() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      setDraft(
        await api<PublicationSummary>(`/publications/${draft.id}/publish`, {
          method: "POST",
        }),
      );
      await refresh();
    } catch (e) {
      setError((e as Error).message);
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  async function discard() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      await api(`/publications/${draft.id}`, { method: "DELETE" });
      setDraft(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="publish-page">
      <h1>{source ? t("Replace or repost my spot") : t("Publish a spot")}</h1>
      <p className="muted">
        {t(
          "Share an existing Usenet release using its NZB, an image and a description. This does not upload the release files themselves.",
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      {loaded && !identity && (
        <p>
          <a href="#settings">
            {t("Create your Spotnet identity in account settings first")}
          </a>
        </p>
      )}
      {identity && !draft && (
        <form className="settings-card" onSubmit={prepare}>
          <h2>{t("Spot details")}</h2>
          <p>
            {t("Posting as {0} ({1})", {
              0: identity.name,
              1: identity.spotterId,
            })}
          </p>
          <fieldset className="nntp-fields" disabled={busy}>
            <label>
              {t("Title")}
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                minLength={5}
                maxLength={150}
                required
              />
            </label>
            <label>
              {t("Tag")}
              <input
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                maxLength={99}
              />
            </label>
            <label>
              {t("Category")}
              <select
                value={category}
                onChange={(e) => {
                  const c = Number(e.target.value);
                  setCategory(c);
                  setType(categoryTree.find((t) => t.id === c)!.types[0]!.code);
                  setCodes([]);
                }}
              >
                {categoryTree.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t(c.name)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Type")}
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value);
                  setCodes([]);
                }}
              >
                {tree.types.map((c) => (
                  <option key={c.code} value={c.code}>
                    {t(c.name)}
                  </option>
                ))}
              </select>
            </label>
            <label className="publish-wide">
              {t("Description")}
              <textarea
                rows={8}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                minLength={30}
                maxLength={9000}
                required
              />
            </label>
            <label className="publish-wide">
              {t("Website (optional)")}
              <input
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                maxLength={449}
              />
            </label>
            <label>
              {t("NZB file (maximum 4 MiB)")} {nzb?.name}
              <input
                type="file"
                accept=".nzb,application/x-nzb"
                required={!nzb}
                onChange={(e) => setNzb(e.target.files?.[0] ?? null)}
              />
            </label>
            <label>
              {t("PNG or JPEG image (maximum 1 MiB)")} {image?.name}
              <input
                type="file"
                accept="image/png,image/jpeg"
                required={!image}
                onChange={(e) => setImage(e.target.files?.[0] ?? null)}
              />
            </label>
            <p className="publish-wide field-help">
              {t(
                "Choose one format and at least one additional subcategory. Titles and tags use Latin-1; descriptions support Unicode.",
              )}
            </p>
            {tree.facets.map((f) => {
              const options = f.options.filter((o) => o.types.includes(type));
              return options.length ? (
                <fieldset key={f.code} className="publish-facet">
                  <legend>{t(f.name)}</legend>
                  {f.code === "a" ? (
                    <select
                      required
                      value={codes.find((c) => c.startsWith("a")) ?? ""}
                      onChange={(e) =>
                        setCodes([
                          ...codes.filter((c) => !c.startsWith("a")),
                          e.target.value,
                        ])
                      }
                    >
                      <option value="">{t("Choose a format")}</option>
                      {options.map((o) => (
                        <option value={o.code} key={o.code}>
                          {t(o.name)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="publish-options">
                      {options.map((o) => (
                        <label className="checkbox-field" key={o.code}>
                          <input
                            type="checkbox"
                            checked={codes.includes(o.code)}
                            onChange={(e) =>
                              setCodes(
                                e.target.checked
                                  ? [...codes, o.code]
                                  : codes.filter((c) => c !== o.code),
                              )
                            }
                          />
                          {f.code === "d" ? genreLabel(o.name) : t(o.name)}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              ) : null;
            })}
            <div className="settings-actions">
              <button className="primary" disabled={busy}>
                {busy ? t("Preparing…") : t("Prepare preview")}
              </button>
              <span className="muted">
                {t("Preparing does not send anything to Usenet.")}
              </span>
            </div>
          </fieldset>
        </form>
      )}
      {draft && (
        <section className="settings-card">
          <h2>{t("Review publication")}</h2>
          <h3>{draft.title}</h3>
          {draft.hasPayload && (
            <img
              className="publication-preview"
              src={`/api/publications/${draft.id}/image`}
              alt={t("Publication image")}
            />
          )}
          <p>
            {draft.poster} · {bytes(draft.size)} ·{" "}
            {t(categoryTree.find((c) => c.id === draft.category)!.name)}
          </p>
          <p>
            {draft.subcategories
              .map((code) => {
                const c = categoryTree.find((c) => c.id === draft.category)!;
                return t(
                  c.types.find((t) => t.code === code)?.name ??
                    c.facets
                      .flatMap((f) => f.options)
                      .find((o) => o.code === code)?.name ??
                    code,
                );
              })
              .join(" · ")}
          </p>
          {draft.tag && (
            <p>
              {t("Tag")}: {draft.tag}
            </p>
          )}
          {draft.website && (
            <p>
              {t("Website (optional)")}: {draft.website}
            </p>
          )}
          <SpotText text={draft.description} />
          <p role="status">
            {statusText(draft.status)} ·{" "}
            {t("{0} of {1} articles accepted", {
              0: draft.nextPart,
              1: draft.totalParts,
            })}
          </p>
          {draft.nntpCode && (
            <p>{t("NNTP response code: {0}", { 0: draft.nntpCode })}</p>
          )}
          <p className="field-help">
            {t(
              "Publishing sends the NZB, image and spot to public Usenet. Accepted articles cannot be recalled here. Rejected attempts resume from the first unaccepted article.",
            )}
          </p>
          <div className="settings-actions">
            {draft.hasPayload &&
              ["prepared", "failed", "rejected"].includes(draft.status) && (
                <button className="primary" onClick={publish} disabled={busy}>
                  {busy ? t("Sending…") : t("Publish to Usenet")}
                </button>
              )}
            {draft.status === "accepted" && (
              <a href={`#post=${encodeURIComponent(draft.messageId)}`}>
                {t("Open published spot")}
              </a>
            )}
            <button
              className="secondary"
              disabled={busy}
              onClick={() => refresh().catch((e) => setError(e.message))}
            >
              {t("Refresh status")}
            </button>
            {draft.hasPayload && draft.status !== "sending" && (
              <button className="secondary" disabled={busy} onClick={discard}>
                {t("Discard stored draft")}
              </button>
            )}
            <button
              className="secondary"
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              {t("Back")}
            </button>
          </div>
        </section>
      )}
      <section className="settings-card">
        <h2>{t("My publications")}</h2>
        <p className="field-help">
          {t(
            "Only the latest draft keeps its attachments. Preparing another spot replaces the previous draft; submission history remains.",
          )}
        </p>
        {items.map((item) => (
          <article className="publication-history" key={item.id}>
            <div>
              <strong>{item.title}</strong>
              <p>
                {dateTime(item.createdAt)} · {statusText(item.status)}
              </p>
            </div>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => setDraft(item)}
            >
              {t("Details")}
            </button>
          </article>
        ))}
        {loaded && !items.length && <p>{t("No spots published yet")}</p>}
      </section>
    </section>
  );
}
