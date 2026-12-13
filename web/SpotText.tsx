const smileys = new Set([
  "biggrin",
  "bloos",
  "buigen",
  "censored",
  "clown",
  "confused",
  "cool",
  "exactly",
  "frown",
  "grijns",
  "heh",
  "huh",
  "klappen",
  "knipoog",
  "kwijl",
  "lollig",
  "maf",
  "ogen",
  "oops",
  "pijl",
  "redface",
  "respekt",
  "schater",
  "shiny",
  "sleephappy",
  "smile",
  "uitroepteken",
  "vlag",
  "vraagteken",
  "wink",
]);

/** Render only bundled smileys; all other upstream content stays text. */
export function SpotText({ text }: { text: string }) {
  const readable = text
    .replace(/\[br\s*\/?\]|<br\s*\/?>/gi, "\n")
    .replace(
      /\[\/?(?:b|i|u|s|center|left|right|quote|code|size|color|font)(?:=[^\]]*)?\]/gi,
      "",
    );
  return (
    <>
      {readable.split(/(\[img=[a-z]+\])/gi).map((part, index) => {
        const name = /^\[img=([a-z]+)\]$/i.exec(part)?.[1]?.toLowerCase();
        return name && smileys.has(name) ? (
          <img
            key={index}
            className="spot-smiley"
            src={`/smileys/${name}.png`}
            alt={part}
            title={name}
            loading="lazy"
          />
        ) : (
          part
        );
      })}
    </>
  );
}
