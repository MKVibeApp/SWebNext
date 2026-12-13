import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";

export function PostImage({
  src,
  alt,
  onError,
}: {
  src: string;
  alt: string;
  onError: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    const modal = dialog.current!;
    const previousOverflow = document.body.style.overflow;
    modal.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      modal.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  return (
    <>
      <button
        type="button"
        className="post-cover post-cover-button"
        aria-label={t("Afbeelding vergroten")}
        aria-haspopup="dialog"
        onClick={() => setExpanded(true)}
      >
        <img src={src} alt={alt} onError={onError} />
        <span className="post-cover-hint">{t("Vergroten ↗")}</span>
      </button>
      <dialog
        ref={dialog}
        className="image-viewer"
        aria-label={t("Vergrote afbeelding")}
        onCancel={() => setExpanded(false)}
        onClose={() => setExpanded(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) setExpanded(false);
        }}
      >
        <button
          type="button"
          className="image-viewer-close"
          autoFocus
          onClick={() => setExpanded(false)}
        >
          {t("Sluiten ×")}
        </button>
        {expanded && <img src={src} alt={alt} />}
      </dialog>
    </>
  );
}
