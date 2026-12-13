import { z } from "zod";
import { classicSql } from "./classic-filters.js";
import { validSubcategory } from "./categories.js";
export const spotQuerySchema = z
  .object({
    classic: z
      .string()
      .max(16000)
      .superRefine((v, ctx) => {
        try {
          classicSql(v, () => "$1");
        } catch {
          ctx.addIssue({
            code: "custom",
            message: "Unsupported classic filter expression",
          });
        }
      })
      .optional(),
    sort: z
      .enum([
        "title",
        "comments",
        "genre",
        "poster",
        "date",
        "size",
        "downloaded",
      ])
      .optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    poster: z.string().trim().min(1).max(200).optional(),
    genre: z.string().trim().min(1).max(100).optional(),
    from: z.iso.date().optional(),
    until: z.iso.date().optional(),
    minSize: z
      .string()
      .regex(/^\d{1,19}$/)
      .refine((v) => BigInt(v) <= 9223372036854775807n)
      .optional(),
    maxSize: z
      .string()
      .regex(/^\d{1,19}$/)
      .refine((v) => BigInt(v) <= 9223372036854775807n)
      .optional(),
    minComments: z.coerce.number().int().min(0).max(10000000).optional(),
    state: z
      .enum(["all", "favorites", "unread", "read", "downloaded", "new"])
      .optional(),
    q: z.string().trim().min(1).max(200).optional(),
    category: z.coerce.number().int().min(0).max(3).optional(),
    subcategories: z
      .string()
      .max(100)
      .regex(/^[abcdz]\d+(,[abcdz]\d+)*$/)
      .transform((value) => value.split(","))
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  })
  .strict()
  .refine((value) => !value.from || !value.until || value.from <= value.until, {
    message: "Invalid date range",
  })
  .refine(
    (value) =>
      value.minSize === undefined ||
      value.maxSize === undefined ||
      BigInt(value.minSize) <= BigInt(value.maxSize),
    { message: "Invalid size range" },
  )
  .refine(
    (value) =>
      !value.subcategories ||
      (value.category !== undefined &&
        Array.isArray(value.subcategories) &&
        value.subcategories.every((code) =>
          validSubcategory(value.category!, code),
        )),
    { message: "Invalid category filters" },
  );
