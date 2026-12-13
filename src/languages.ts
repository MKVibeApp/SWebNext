export const languages = ["en", "nl", "fr", "de"] as const;
export type Language = (typeof languages)[number];
export function supportedLanguage(value: string | undefined | null): Language {
  const language = value?.toLowerCase().split(/[-_]/)[0];
  return languages.includes(language as Language)
    ? (language as Language)
    : "en";
}
