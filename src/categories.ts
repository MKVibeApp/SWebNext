import raw from "./categories-data.json" with { type: "json" };

interface RawCategories {
  heads: Record<string, string>;
  facets: Record<string, Record<string, string>>;
  categories: Record<
    string,
    Record<string, Record<string, string | [string, string[], string[]]>>
  >;
}
const data = raw as unknown as RawCategories;
export const categoryTree = Object.entries(data.heads).map(([id, name]) => ({
  id: Number(id),
  name,
  types: Object.entries(data.categories[id]!.z!)
    .filter(([code]) => code !== "z")
    .map(([code, label]) => ({ code: `z${code}`, name: String(label) })),
  facets: Object.entries(data.facets[id]!)
    .filter(([code]) => code !== "z")
    .map(([code, name]) => ({
      code,
      name,
      options: Object.entries(data.categories[id]![code]!).flatMap(
        ([index, entry]) =>
          typeof entry === "string" || entry[0] === "-"
            ? []
            : [{ code: `${code}${index}`, name: entry[0], types: entry[2] }],
      ),
    })),
}));
export function validSubcategory(category: number, code: string) {
  const item = categoryTree.find((item) => item.id === category);
  return Boolean(
    item &&
    (item.types.some((type) => type.code === code) ||
      item.facets.some((facet) =>
        facet.options.some((option) => option.code === code),
      )),
  );
}
export function normalizeSubcategories(
  category: number,
  input: string[],
): string[] {
  let result = [...input];
  if (!result.some((code) => code.startsWith("z"))) {
    let type = "";
    for (const code of result.filter((code) => /^[abd]/.test(code))) {
      if (category === 1) {
        type = "z0";
        break;
      }
      if (category !== 0) continue;
      const genre = Number(code.slice(1));
      if (
        code.startsWith("d") &&
        ([23, 24, 25, 26].includes(genre) || (genre >= 72 && genre <= 89))
      )
        type = "z3";
      else if (["b4", "d11"].includes(code)) type = "z1";
      else if (["a5", "a11"].includes(code)) type = "z2";
      else if (["a12", "a13"].includes(code)) type = "z4";
      else if (!type) type = "z0";
    }
    if (type) result.push(type);
  }
  if (category === 0 && result.includes("z3")) {
    const mapping: Record<string, string> = {
      d23: "d75",
      d24: "d74",
      d25: "d73",
      d26: "d72",
    };
    result = result.map((code) => mapping[code] ?? code);
  }
  if (category === 0 && result.includes("z2")) {
    const mapping: Record<string, string> = {
      c1: "c11",
      c2: "c11",
      c6: "c11",
      c3: "c10",
      c4: "c10",
      c7: "c10",
    };
    result = result.map((code) => mapping[code] ?? code);
  }
  return [...new Set(result)];
}
