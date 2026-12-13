import { t } from "./i18n";
import { useEffect, useState } from "react";
export function PosterImage({
  id,
  revision = 0,
}: {
  id: string;
  revision?: number;
}) {
  const [missing, setMissing] = useState(false);
  useEffect(() => setMissing(false), [id, revision]);
  return (
    <>
      <div className="poster-placeholder" aria-hidden="true">
        <span>
          SW<span>↗</span>
        </span>
        <small>
          {missing ? t("Omslag niet beschikbaar") : t("Omslag laden…")}
        </small>
      </div>
      {!missing && (
        <img
          className="poster-cover"
          src={`/api/spots/${encodeURIComponent(id)}/image?v=${revision}`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setMissing(true)}
        />
      )}
    </>
  );
}
