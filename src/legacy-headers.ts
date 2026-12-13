// Decode encoded-word bytes before verifying the Spotnet signature; charset
// conversion happens only afterwards so verification sees the original bytes.
export function decodeHeaderWords(input: string): string | null {
  let invalid = false;
  const decoded = input
    .replace(/\?=[ \t]+(?==\?)/g, "?=")
    .replace(
      /=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi,
      (_word, charset: string, mode: string, data: string) => {
        if (!/^(utf-?8|iso-8859-1|windows-1252|us-ascii)$/i.test(charset)) {
          invalid = true;
          return "";
        }
        if (mode.toLowerCase() === "b") {
          if (
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
              data,
            )
          ) {
            invalid = true;
            return "";
          }
          return Buffer.from(data, "base64").toString("latin1");
        }
        if (/=(?![a-f0-9]{2})/i.test(data)) {
          invalid = true;
          return "";
        }
        return data
          .replaceAll("_", " ")
          .replace(/=([a-f0-9]{2})/gi, (_, hex: string) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
      },
    );
  return invalid || decoded.includes("=?") || /[\r\n\x00]/.test(decoded)
    ? null
    : decoded;
}
export function displayHeader(raw: string) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(raw, "latin1"),
    );
  } catch {
    return raw;
  }
}
