import { useSyncExternalStore } from "react";
import { supportedLanguage, type Language } from "../src/languages";
import catalog from "./locales/catalog.json";
import { categoryTree } from "../src/categories";
export type Message =
  string | { key: string; values: Record<string, string | number | Message> };
const columns = { en: 0, nl: 1, fr: 2, de: 3 } as const;
export const localeNames = {
  en: "en-GB",
  nl: "nl-NL",
  fr: "fr-FR",
  de: "de-DE",
} as const;
export function browserLanguage(): Language {
  return supportedLanguage(
    typeof navigator === "undefined" ? "en" : navigator.language,
  );
}
let language: Language = browserLanguage();
if (typeof document !== "undefined") document.documentElement.lang = language;
const listeners = new Set<() => void>();
export function getLanguage() {
  return language;
}
export function locale() {
  return localeNames[language];
}
export function setLanguage(value: Language) {
  language = value;
  if (typeof document !== "undefined") document.documentElement.lang = value;
  listeners.forEach((fn) => fn());
}
export function useLanguage() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    getLanguage,
    () => "en" as Language,
  );
}
export function message(
  key: string,
  values: Record<string, string | number | Message> = {},
): Message {
  return { key, values };
}
export function translate(
  value: Message,
  selected: Language,
  values: Record<string, string | number | Message> = {},
): string {
  if (typeof value !== "string")
    return translate(value.key, selected, value.values);
  const entry = (catalog as Record<string, string[]>)[value];
  const text = entry?.[columns[selected]] ?? value;
  return text.replace(/\{(\w+)\}/g, (match, key) => {
    const v = values[key];
    return v === undefined
      ? match
      : typeof v === "number"
        ? new Intl.NumberFormat(localeNames[selected]).format(v)
        : typeof v === "object"
          ? translate(v, selected)
          : v;
  });
}
export function t(
  value: Message,
  values: Record<string, string | number | Message> = {},
) {
  return translate(value, language, values);
}
export function genreLabel(value: string) {
  return value
    .split(", ")
    .map((part) => t(part))
    .join(", ");
}
const genres = [
  ...new Set(
    categoryTree.flatMap((category) =>
      category.facets
        .filter((f) => f.name === "Genre")
        .flatMap((f) => f.options.map((o) => o.name)),
    ),
  ),
];
export function genreQuery(value: string) {
  return value
    .split(", ")
    .map(
      (part) =>
        genres.find(
          (name) =>
            t(name).toLocaleLowerCase(locale()) ===
            part.trim().toLocaleLowerCase(locale()),
        ) ?? part,
    )
    .join(", ");
}
