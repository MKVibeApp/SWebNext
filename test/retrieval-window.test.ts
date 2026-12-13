import { test } from "node:test";
import assert from "node:assert/strict";
import { retrievalWindow, overviewSince } from "../src/retrieval-window.js";
import { retrievalDateSchema } from "../src/config.js";
import {
  categoryTree,
  normalizeSubcategories,
  validSubcategory,
} from "../src/categories.js";

test("date bootstrap scans retained headers, resumes, and restarts on a changed date", () => {
  assert.equal(retrievalWindow(10, 1000, 50, "2024-01-01").first, 10);
  assert.equal(retrievalWindow(10, 1000, 50, "").first, 951);
  const checkpoint = { last_article: "500", initial_since: "2024-01-01" };
  assert.equal(
    retrievalWindow(10, 1000, 50, "2024-01-01", checkpoint).first,
    501,
  );
  assert.equal(
    retrievalWindow(10, 1000, 50, "2023-01-01", checkpoint).first,
    10,
  );
  assert.equal(
    retrievalWindow(10, 1000, 50, "2025-01-01", checkpoint).first,
    10,
  );
  assert.equal(retrievalWindow(10, 1000, 50, "", checkpoint).first, 501);
  assert.equal(
    retrievalWindow(600, 1000, 50, "2024-01-01", checkpoint).first,
    600,
  );
  assert.throws(() => retrievalWindow(10, 100, 50, "", checkpoint), /exceeds/);
});
test("date cutoff is inclusive UTC and tolerates out-of-order headers", () => {
  const cutoff = Date.parse("2024-01-01T00:00:00Z");
  const line = (date: string) =>
    `1\ttitle\tposter\t${date}\t<id@example.org>\t\t1\t1`;
  assert.equal(
    overviewSince(line("Mon, 1 Jan 2024 00:00:00 +0000"), cutoff),
    true,
  );
  assert.equal(
    overviewSince(line("Sun, 31 Dec 2023 23:59:59 +0000"), cutoff),
    false,
  );
  assert.equal(
    overviewSince(line("Sun, 31 Dec 2023 21:00:00 -0300"), cutoff),
    true,
  );
  assert.equal(overviewSince(line("invalid"), cutoff), false);
  assert.equal(overviewSince(line("invalid"), null), true);
});
test("only actual calendar dates or blank are valid settings", () => {
  for (const date of ["2024-02-29", "2026-11-01", ""])
    assert.equal(retrievalDateSchema.safeParse(date).success, true);
  for (const date of [
    "2025-02-29",
    "2024-02-30",
    "01-11-2026",
    "2026-11-01T00:00:00Z",
    " tomorrow ",
  ])
    assert.equal(retrievalDateSchema.safeParse(date).success, false);
});
test("the category tree preserves category names, types, and canonical mappings", () => {
  assert.deepEqual(
    categoryTree.map((c) => c.name),
    ["Image", "Sound", "Games", "Applications"],
  );
  assert.deepEqual(
    categoryTree[0]!.types.map((c) => c.name),
    ["Movie", "Series", "Book", "Erotica", "Picture"],
  );
  assert.equal(validSubcategory(0, "a9"), true);
  assert.equal(validSubcategory(1, "a999"), false);
  assert.deepEqual(normalizeSubcategories(0, ["a5", "c1"]), [
    "a5",
    "c11",
    "z2",
  ]);
  assert.deepEqual(normalizeSubcategories(0, ["a9", "d23"]), [
    "a9",
    "d75",
    "z3",
  ]);
  assert.deepEqual(normalizeSubcategories(1, ["a0"]), ["a0", "z0"]);
  assert.deepEqual(normalizeSubcategories(2, ["a0"]), ["a0"]);
});
