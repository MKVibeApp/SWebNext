import { z } from "zod";

const boolean = z.enum(["true", "false"]).transform((v) => v === "true");
export const retrievalDateSchema = z.union([z.literal(""), z.iso.date()]);
const oidcSchema = z.object({
  issuer: z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !url.pathname.includes(".well-known")
    );
  }),
  clientId: z.string().trim().min(1),
  clientSecret: z.string().min(1),
});
export const webConfigSchema = z.object({
  oidc: oidcSchema.optional(),
  DATABASE_URL: z.url(),
  ADMIN_USERNAME: z.string().min(1).default("admin"),
  ADMIN_PASSWORD: z.string().min(16),
  SESSION_SECRET: z.string().min(32),
  COOKIE_SECURE: boolean.default(false),
  PUBLIC_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .url()
      .refine((value) => /^https?:\/\//.test(value))
      .optional(),
  ),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  RETRIEVE_SINCE: retrievalDateSchema.default(""),
  RETRIEVE_INITIAL_ARTICLES: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000000)
    .default(5000),
});
export const workerConfigSchema = z.object({
  DATABASE_URL: z.url(),
  NNTP_HOST: z.string().default(""),
  NNTP_PORT: z.coerce.number().int().min(1).max(65535).default(563),
  NNTP_TLS: boolean.default(true),
  NNTP_STARTTLS: boolean.default(false),
  NNTP_USERNAME: z.string().default(""),
  NNTP_PASSWORD: z.string().default(""),
  NNTP_GROUP: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/)
    .default("free.pt"),
  NNTP_BINARY_GROUP: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/)
    .default("alt.binaries.ftd"),
  NNTP_REPORT_GROUP: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/)
    .default("free.willey"),
  NNTP_COMMENT_GROUP: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/)
    .default("free.usenet"),
  RETRIEVE_INTERVAL_SECONDS: z.coerce.number().int().min(10).default(300),
  RETRIEVE_INITIAL_ARTICLES: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000000)
    .default(5000),
  // An empty value preserves the existing article-count bootstrap behavior.
  RETRIEVE_SINCE: retrievalDateSchema.default(""),
  RETRIEVE_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(500),
});
export type WebConfig = z.infer<typeof webConfigSchema>;
export type WorkerConfig = z.infer<typeof workerConfigSchema>;

export function oidcSettings(env: NodeJS.ProcessEnv) {
  if (!env.OIDC_ISSUER && !env.OIDC_CLIENT_ID && !env.OIDC_CLIENT_SECRET)
    return undefined;
  return oidcSchema.parse({
    issuer: env.OIDC_ISSUER,
    clientId: env.OIDC_CLIENT_ID,
    clientSecret: env.OIDC_CLIENT_SECRET,
  });
}
