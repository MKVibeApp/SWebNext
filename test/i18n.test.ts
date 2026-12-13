import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { languages, supportedLanguage } from "../src/languages.js";
import {
  translate,
  setLanguage,
  t,
  message,
  genreLabel,
  genreQuery,
} from "../web/i18n.js";
import catalog from "../web/locales/catalog.json" with { type: "json" };
import { SpotList, emptyListFilters } from "../web/SpotList.js";
import { SyncStatus } from "../web/SyncStatus.js";
import { SettingsPage } from "../web/SettingsPage.js";
import { bytes, dateTime } from "../web/format.js";

test("all translation entries have four complete, matching interpolations", () => {
  const placeholders = (text: string) =>
    [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, values] of Object.entries(catalog)) {
    assert.equal(values.length, 4, key);
    for (const text of values) {
      assert.ok(text.trim(), key);
      assert.deepEqual(placeholders(text), placeholders(values[0]!), key);
    }
  }
});
test("browser locales normalize and unsupported languages fall back to English", () => {
  assert.equal(supportedLanguage("nl-BE"), "nl");
  assert.equal(supportedLanguage("DE-de"), "de");
  assert.equal(supportedLanguage("fr_CA"), "fr");
  assert.equal(supportedLanguage("es"), "en");
  assert.equal(supportedLanguage(null), "en");
});
test("language switches translate stored messages without translating user parameters", () => {
  const result = message("Accepted by download client (job {0}).", {
    0: "my job <script>",
  });
  setLanguage("nl");
  assert.match(t(result), /my job <script>/);
  assert.notEqual(t(result), translate(result, "de"));
  assert.equal(translate("unknown user content", "fr"), "unknown user content");
  assert.equal(
    translate("{0}–{1} of {2}", "de", { 0: 1, 1: 50, 2: 12345 }),
    "1–50 von 12.345",
  );
  setLanguage("en");
});
test("list and synchronization controls render in each selected language", () => {
  const expected = {
    en: ["Filters", "LATEST SYNC", "Settings"],
    nl: ["Filters", "LAATSTE SYNCHRONISATIE", "Instellingen"],
    fr: ["Filtres", "DERNIÈRE SYNCHRONISATION", "Paramètres"],
    de: ["Filter", "LETZTE SYNCHRONISIERUNG", "Einstellungen"],
  };
  for (const language of languages) {
    setLanguage(language);
    const list = renderToStaticMarkup(
      createElement(SpotList, {
        items: [],
        sort: "date",
        direction: "desc",
        onSort: () => {},
        filters: emptyListFilters,
        onFilters: () => {},
        onOpen: () => {},
        onChange: () => {},
        loading: false,
      }),
    );
    assert.ok(list.includes(expected[language][0]!));
    assert.ok(
      renderToStaticMarkup(createElement(SyncStatus)).includes(
        expected[language][1]!,
      ),
    );
    assert.ok(
      renderToStaticMarkup(
        createElement(SettingsPage, { isAdmin: true }),
      ).includes(expected[language][2]!),
    );
    if (language !== "nl") assert.ok(!list.includes("Alles selecteren"));
    if (language !== "en") assert.ok(!list.includes("Select all"));
  }
  setLanguage("en");
});
test("genre filters preserve canonical server values and date/size formatting follows locale", () => {
  setLanguage("nl");
  assert.equal(genreLabel("Action, Adventure"), "Actie, Avontuur");
  assert.equal(genreQuery("Actie"), "Action");
  assert.equal(genreQuery("Eigen genre"), "Eigen genre");
  assert.equal(bytes("1536"), "1,5 KiB");
  setLanguage("de");
  assert.equal(genreQuery("Abenteuer"), "Adventure");
  const german = dateTime("2026-11-08T12:00:00Z");
  setLanguage("en");
  assert.equal(bytes("1536"), "1.5 KiB");
  assert.notEqual(dateTime("2026-11-08T12:00:00Z"), german);
});

test("every explicit UI translation key is present in the catalog", () => {
  const directory = new URL("../web/", import.meta.url);
  for (const file of readdirSync(directory).filter((name) =>
    name.endsWith(".tsx"),
  )) {
    const source = readFileSync(new URL(file, directory), "utf8");
    for (const match of source.matchAll(
      /\b(?:t|msg)\(\s*("(?:[^"\\]|\\.)*")/g,
    )) {
      const key = JSON.parse(match[1]!);
      assert.ok(Object.hasOwn(catalog, key), `${file}: ${key}`);
    }
  }
});
