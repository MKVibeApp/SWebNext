import { readExpression } from "./library-sql.js";
import { XMLParser, XMLBuilder } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { z } from "zod";
import { categoryTree } from "./categories.js";
import { ContentError } from "./content.js";
const node = z
  .string()
  .regex(/^cat[0-3](?:_(?:z(?:\d+|z)(?:_[abcd]\d*)?|[abcd]\d*))?$/);
export const classicSchema = z
  .object({
    path: z.array(z.string().min(1).max(80)).min(1).max(20).optional(),
    tree: z
      .array(
        z.object({ type: z.enum(["include", "exclude", "strongnot"]), node }),
      )
      .max(200),
    values: z
      .array(
        z.object({
          fieldname: z.enum([
            "title",
            "poster",
            "tag",
            "filesize",
            "stamp",
            "new",
            "downloaded",
            "watch",
            "seen",
            "date",
            "userid",
            "spotterid",
            "moderated",
            "titel",
            "reportcount",
            "commentcount",
            "mypostedspots",
            "whitelistedspotters",
          ]),
          operator: z.enum(["=", "!=", ">", "<", ">=", "<="]),
          booloper: z.enum(["AND", "OR", "DEF"]),
          value: z.string().max(200),
        }),
      )
      .max(30),
    sort: z
      .object({
        fieldname: z.enum([
          "stamp",
          "title",
          "poster",
          "filesize",
          "commentcount",
        ]),
        direction: z.enum(["ASC", "DESC"]),
      })
      .optional(),
  })
  .strict();
export function parseClassic(text: string) {
  try {
    return classicSchema.parse(JSON.parse(text));
  } catch {
    throw new ContentError(400, "Unsupported classic filter expression");
  }
}
const list = (v: unknown): any[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];
export function importClassic(xml: string) {
  if (
    Buffer.byteLength(xml) > 256 * 1024 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml) ||
    SyntaxValidator.validate(xml) !== true
  )
    throw new ContentError(400, "Invalid filter XML");
  const doc = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true,
  }).parse(xml);
  // Legacy exports use a producer-specific root name with the same versioned layout.
  const roots = Object.keys(doc).filter((key) => !key.startsWith("?"));
  const rootName = roots[0];
  const root =
    roots.length === 1 && rootName?.endsWith("filter")
      ? doc[rootName]
      : undefined;
  if (root?.version !== "1.0")
    throw new ContentError(400, "Unsupported filter XML version");
  const filters = list(root.filters?.filter);
  if (filters.length > 100)
    throw new ContentError(400, "Maximum 100 saved filters");
  const ids = new Map<string, any>();
  for (const f of filters) {
    if (!f.id || ids.has(f.id))
      throw new ContentError(400, "Invalid filter hierarchy");
    ids.set(f.id, f);
  }
  return filters.map((f) => {
    const path = [String(f.title ?? "")],
      seen = new Set([f.id]);
    let parent = f.parent;
    while (parent && parent !== "0") {
      if (seen.has(parent) || !ids.has(parent))
        throw new ContentError(400, "Invalid filter hierarchy");
      seen.add(parent);
      const p = ids.get(parent);
      path.unshift(p.title);
      parent = p.parent;
    }
    const classic = classicSchema.safeParse({
      path,
      tree: list(f.tree?.item).map((i) => ({
        type: i["@_type"],
        node: i["#text"],
      })),
      values: list(f.values?.item).map((i) => ({
        ...i,
        value: String(i.value ?? ""),
        booloper: i.booloper || "DEF",
      })),
      ...(f.sort?.item ? { sort: f.sort.item } : {}),
    });
    if (!classic.success)
      throw new ContentError(400, "Unsupported classic filter expression");
    const name = path.join(" / ");
    if (!name.trim() || name.length > 80)
      throw new ContentError(400, "Filter path exceeds 80 characters");
    return {
      name,
      query: {
        classic: JSON.stringify(classic.data),
        ...(classic.data.sort
          ? {
              sort: (
                {
                  stamp: "date",
                  filesize: "size",
                  commentcount: "comments",
                  title: "title",
                  poster: "poster",
                } as const
              )[classic.data.sort.fieldname],
              direction: classic.data.sort.direction.toLowerCase(),
            }
          : {}),
        ...(classic.data.tree.some(
          (t) => t.type === "include" && /^cat0_z3(?:_|$)/.test(t.node),
        )
          ? { category: 0, subcategories: "z3" }
          : {}),
      },
    };
  });
}
export function exportClassic(
  items: { name: string; query: Record<string, string | number> }[],
) {
  const filters = items.map((item, index) => {
    let c: z.infer<typeof classicSchema>;
    if (item.query.classic) c = parseClassic(String(item.query.classic));
    else {
      const q = item.query,
        supported = new Set([
          "category",
          "subcategories",
          "poster",
          "sort",
          "direction",
          "minSize",
          "maxSize",
        ]);
      if (Object.keys(q).some((k) => !supported.has(k)))
        throw new ContentError(
          400,
          "This filter cannot be exported to classic XML without losing conditions",
        );
      c = { tree: [], values: [] };
      const codes = String(q.subcategories ?? "")
          .split(",")
          .filter(Boolean),
        type = codes.find((c) => c.startsWith("z"));
      if (q.category !== undefined) {
        const prefix = `cat${q.category}${type ? `_${type}` : ""}`;
        const facets = codes.filter((c) => !c.startsWith("z"));
        c.tree = (
          facets.length ? facets.map((c) => `${prefix}_${c}`) : [prefix]
        ).map((node) => ({ type: "include", node }));
      }
      if (q.q)
        c.values.push({
          fieldname: "title",
          operator: "=",
          booloper: "AND",
          value: String(q.q),
        });
      if (q.poster)
        c.values.push({
          fieldname: "poster",
          operator: "=",
          booloper: "AND",
          value: String(q.poster),
        });
      if (q.minSize)
        c.values.push({
          fieldname: "filesize",
          operator: ">=",
          booloper: "AND",
          value: String(q.minSize),
        });
      if (q.maxSize)
        c.values.push({
          fieldname: "filesize",
          operator: "<=",
          booloper: "AND",
          value: String(q.maxSize),
        });
      const sorts: Record<string, string> = {
        date: "stamp",
        size: "filesize",
        comments: "commentcount",
        title: "title",
        poster: "poster",
      };
      if (q.sort) {
        if (!sorts[q.sort])
          throw new ContentError(400, "Unsupported classic filter expression");
        c.sort = {
          fieldname: sorts[q.sort] as never,
          direction: q.direction === "asc" ? "ASC" : "DESC",
        };
      }
    }
    return {
      id: String(index + 1),
      title: item.name,
      path: c.path && c.path.join(" / ") === item.name ? c.path : [item.name],
      icon: "",
      parent: "0",
      order: String(index),
      enablenotify: "0",
      tree: {
        item: c.tree.map((t) => ({ "@_type": t.type, "#text": t.node })),
      },
      values: { item: c.values },
      ...(c.sort ? { sort: { item: c.sort } } : {}),
    };
  });
  // Rebuild parent relationships from retained title paths; folders remain real filters.
  const nodes: typeof filters = [];
  const byPath = new Map<string, number>();
  const defined = new Set<number>();
  for (const filter of filters) {
    let parent = "0";
    for (let depth = 0; depth < filter.path.length; depth++) {
      const path = filter.path.slice(0, depth + 1),
        key = JSON.stringify(path),
        last = depth === filter.path.length - 1;
      let index = byPath.get(key);
      if (index === undefined || (last && defined.has(index))) {
        index = nodes.length;
        byPath.set(key, index);
        nodes.push({
          ...filter,
          id: String(index + 1),
          title: path.at(-1)!,
          parent,
          order: String(index),
          tree: { item: [] },
          values: { item: [] },
          path,
        });
      }
      if (last) {
        defined.add(index);
        const old = nodes[index]!;
        nodes[index] = {
          ...filter,
          id: old.id,
          title: path.at(-1)!,
          parent: old.parent,
          order: old.order,
          path,
        };
      }
      parent = nodes[index]!.id;
    }
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    new XMLBuilder({ ignoreAttributes: false, format: true }).build({
      swebnextfilter: {
        version: "1.0",
        filters: { filter: nodes.map(({ path, ...node }) => node) },
      },
    })
  );
}
export function classicSql(text: string, bind: (v: unknown) => string) {
  const f = parseClassic(text),
    groups = new Map<string, Set<string>>(),
    forbidden: string[] = [];
  function expand(node: string) {
    const m = /^cat([0-3])(?:_(z(?:\d+|z)))?(?:_([abcd]\d*))?$/.exec(node)!;
    if (!m)
      throw new ContentError(400, "Unsupported classic filter expression");
    const cat = Number(m[1]),
      tree = categoryTree[cat]!;
    const types = m[2]
      ? [m[2]]
      : tree.types.length
        ? tree.types.map((t) => t.code)
        : ["zz"];
    if (
      types.some(
        (type) => type !== "zz" && !tree.types.some((t) => t.code === type),
      )
    )
      throw new ContentError(400, "Unsupported classic filter expression");
    return types.map((type) => ({ cat, type, facet: m[3] ?? "" }));
  }
  for (const item of f.tree) {
    const entries = expand(item.node);
    for (const e of entries) {
      const base = `${e.cat}:${e.type}`;
      if (item.type === "strongnot") {
        const match = `(s.category=${e.cat}${e.type !== "zz" ? ` AND ${bind(e.type)}=ANY(s.subcategories)` : ""}${e.facet ? ` AND EXISTS(SELECT 1 FROM unnest(s.subcategories) code WHERE code ${/\d$/.test(e.facet) ? "=" : "LIKE"} ${bind(e.facet + (/\d$/.test(e.facet) ? "" : "%"))})` : ""})`;
        forbidden.push(`NOT ${match}`);
        continue;
      }
      if (item.type === "exclude") {
        if (!e.facet) groups.delete(base);
        else
          for (const code of groups.get(base) ?? [])
            if (
              /\d$/.test(e.facet) ? code === e.facet : code.startsWith(e.facet)
            )
              groups.get(base)!.delete(code);
        if (groups.get(base)?.size === 0) groups.delete(base);
        continue;
      }
      if (!groups.has(base)) groups.set(base, new Set());
      if (!e.facet) groups.get(base)!.add("*");
      if (e.facet) {
        const options = categoryTree[e.cat]!.facets.flatMap(
          (f) => f.options,
        ).filter(
          (o) =>
            o.code === e.facet ||
            (!/\d$/.test(e.facet) && o.code.startsWith(e.facet)),
        );
        if (!options.length)
          throw new ContentError(400, "Unsupported classic filter expression");
        for (const o of options) groups.get(base)!.add(o.code);
      }
    }
  }
  const ors = [...groups].map(([key, codes]) => {
    const [cat, type] = key.split(":");
    const facets = ["a", "b", "c", "d"]
      .map((letter) => [...codes].filter((c) => c.startsWith(letter)))
      .filter((a) => a.length);
    return `(s.category=${cat}${type !== "zz" ? ` AND ${bind(type)}=ANY(s.subcategories)` : ""}${facets.map((c) => ` AND s.subcategories && ${bind(c)}::text[]`).join("")})`;
  });
  const conditions = [
    ...(ors.length
      ? [`(${ors.join(" OR ")})`]
      : f.tree.some((t) => t.type === "include")
        ? ["FALSE"]
        : []),
    ...forbidden,
  ];
  const and: string[] = [],
    or: string[] = [];
  for (const v of f.values) {
    let expr: string;
    const op = v.operator;
    if (["title", "titel", "poster", "tag"].includes(v.fieldname)) {
      if (!["=", "!="].includes(op))
        throw new ContentError(400, "Unsupported classic filter expression");
      expr = `strpos(lower(s.${v.fieldname === "titel" ? "title" : v.fieldname}),lower(${bind(v.value)}))${op === "=" ? ">" : "="}0`;
    } else if (["userid", "spotterid"].includes(v.fieldname)) {
      if (!["=", "!="].includes(op))
        throw new ContentError(400, "Unsupported classic filter expression");
      expr = `s.spotter_id ${op} ${bind(v.value)}`;
    } else if (v.fieldname === "date") {
      const relative = /^(-?\d{1,4}) (day|week|month|year)s?$/.exec(v.value);
      if (relative)
        expr = `s.posted_at ${op} (now()+${bind(Number(relative[1]))}::int*interval '1 ${relative[2]}')`;
      else {
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(v.value) ||
          !Number.isFinite(Date.parse(v.value))
        )
          throw new ContentError(400, "Unsupported classic filter expression");
        expr = `s.posted_at ${op} ${bind(v.value)}::date`;
      }
    } else if (
      ["commentcount", "reportcount", "moderated"].includes(v.fieldname)
    ) {
      if (!/^\d{1,9}$/.test(v.value))
        throw new ContentError(400, "Unsupported classic filter expression");
      const field =
        v.fieldname === "commentcount"
          ? "c.comment_count"
          : v.fieldname === "reportcount"
            ? "(SELECT count(*) FROM incoming_reports r WHERE r.spot_id=s.message_id)"
            : "(CASE WHEN EXISTS(SELECT 1 FROM moderated_spots ms WHERE ms.message_id=s.message_id) THEN 1 ELSE 0 END)";
      expr = `${field} ${op} ${bind(Number(v.value))}::int`;
    } else if (v.fieldname === "filesize" || v.fieldname === "stamp") {
      let numericValue = v.value;
      if (v.fieldname === "filesize" && /^\d+(?:\.\d+)?[kmg]$/i.test(v.value)) {
        const units = { k: 1024, m: 1048576, g: 1073741824 };
        const n = Math.round(
          parseFloat(v.value) *
            units[v.value.at(-1)!.toLowerCase() as keyof typeof units],
        );
        if (!Number.isSafeInteger(n))
          throw new ContentError(400, "Unsupported classic filter expression");
        numericValue = String(n);
      }
      if (!/^\d{1,18}$/.test(numericValue))
        throw new ContentError(400, "Unsupported classic filter expression");
      expr =
        v.fieldname === "filesize"
          ? `s.size ${op} ${bind(numericValue)}::bigint`
          : `s.posted_at ${op} to_timestamp(${bind(numericValue)}::double precision)`;
    } else {
      const map = {
        new: `(s.indexed_at>coalesce(v.new_since,now()) AND NOT ${readExpression})`,
        mypostedspots:
          "EXISTS(SELECT 1 FROM spot_publications p WHERE p.user_id=$1 AND p.message_id=s.message_id AND p.status='accepted')",
        whitelistedspotters:
          "EXISTS(SELECT 1 FROM central_whitelist w JOIN central_whitelist_settings cfg ON cfg.id=1 AND (cfg.data->>'enabled')::boolean WHERE w.poster_key=s.poster_key AND NOT EXISTS(SELECT 1 FROM central_whitelist_exceptions e WHERE e.poster_key=w.poster_key))",
        downloaded: "coalesce(u.downloaded,false)",
        watch: "coalesce(u.favorite,false)",
        seen: readExpression,
      };
      expr = `(${map[v.fieldname as keyof typeof map]})`;
      if (op === "!=") expr = `NOT ${expr}`;
      else if (op !== "=")
        throw new ContentError(400, "Unsupported classic filter expression");
    }
    (["userid", "spotterid"].includes(v.fieldname) ||
    v.booloper === "OR" ||
    (v.booloper === "DEF" && ["poster", "tag"].includes(v.fieldname))
      ? or
      : and
    ).push(expr);
  }
  if (or.length) conditions.push(`(${or.join(" OR ")})`);
  conditions.push(...and);
  return conditions.length
    ? conditions.map((x) => `(${x})`).join(" AND ")
    : "TRUE";
}
