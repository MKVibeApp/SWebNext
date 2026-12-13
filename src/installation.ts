import { NotificationMail } from "./notification-mail.js";
import { SpotMetadata } from "./spot-metadata.js";
import { Permissions } from "./permissions.js";
import { FilterNotifications } from "./filter-notifications.js";
import { IncomingModeration } from "./incoming-moderation.js";
import { CentralBlocklist } from "./central-blocklist.js";
import { RetentionStore } from "./retention.js";
import { languages, type Language } from "./languages.js";
import { LibraryStore } from "./library.js";
import type pg from "pg";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { ContentError } from "./content.js";
import { nntpSettingsSchema, encryptNntp } from "./nntp-settings.js";
import { workerConfigSchema } from "./config.js";
const derive = promisify(scrypt);
export const databaseUrl = () =>
  process.env.DATABASE_URL ||
  `postgresql://${encodeURIComponent(process.env.POSTGRES_USER || "swebnext")}@localhost/${encodeURIComponent(process.env.POSTGRES_DB || "swebnext")}?host=/var/run/postgresql`;
export const publicUrlSchema = z.union([
  z.literal(""),
  z.url().refine((value) => {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }),
]);
export const generalSchema = z
  .object({
    publicUrl: publicUrlSchema.default(""),
    initialArticles: z.number().int().min(1).max(1000000).default(5000),
    retrievalIntervalSeconds: z.number().int().min(10).max(86400).default(300),
    retrievalBatchSize: z.number().int().min(1).max(5000).default(500),
    theme: z.enum(["system", "light", "dark"]).default("system"),
  })
  .strict();
export type GeneralSettings = z.infer<typeof generalSchema>;
export const setupSchema = z
  .object({
    username: z.string().trim().min(1).max(200),
    password: z.string().min(16).max(1024),
    nntp: nntpSettingsSchema,
    publicUrl: publicUrlSchema.default(""),
    language: z.enum(languages).optional(),
  })
  .strict();
export const accountSchema = z
  .object({
    username: z.string().trim().min(1).max(200),
    currentPassword: z.string().min(1).max(1024),
    password: z.string().min(16).max(1024).optional(),
  })
  .strict();
export interface UserAccount {
  language: Language | null;
  id: number;
  username: string;
  version: number;
  role: "admin" | "user";
  enabled: boolean;
  theme: GeneralSettings["theme"];
}
export const userUpdateSchema = z
  .object({
    oidcSubject: z
      .string()
      .regex(/^[\x21-\x7e]{1,255}$/)
      .nullable()
      .optional(),
    username: z.string().trim().min(1).max(200),
    role: z.enum(["admin", "user"]),
    enabled: z.boolean(),
    password: z.string().min(16).max(1024).optional(),
  })
  .strict();
export const userCreateSchema = userUpdateSchema
  .omit({ oidcSubject: true })
  .extend({
    password: z.string().min(16).max(1024),
  });
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const hash = (await derive(password, salt, 64)) as Buffer;
  return `${salt}:${hash.toString("hex")}`;
}
async function verify(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const value = (await derive(password, salt!, 64)) as Buffer;
  const expected = Buffer.from(hash!, "hex");
  return value.length === expected.length && timingSafeEqual(value, expected);
}
export class Installation {
  readonly library: LibraryStore;
  readonly metadata: SpotMetadata;
  readonly permissions: Permissions;
  readonly notifications: FilterNotifications;
  readonly incoming: IncomingModeration;
  readonly central: CentralBlocklist;
  readonly whitelist: CentralBlocklist;
  readonly retention: RetentionStore;
  constructor(private pool: pg.Pool) {
    this.library = new LibraryStore(pool);
    this.central = new CentralBlocklist(pool);
    this.whitelist = new CentralBlocklist(pool, undefined, "whitelist");
    this.incoming = new IncomingModeration(pool);
    this.notifications = new FilterNotifications(pool);
    this.permissions = new Permissions(pool);
    this.metadata = new SpotMetadata(pool);
    this.retention = new RetentionStore(pool);
  }
  async secret() {
    await this.pool.query(
      "INSERT INTO installation_secrets(id,secret) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [randomBytes(32).toString("hex")],
    );
    return (
      await this.pool.query<{ secret: string }>(
        "SELECT secret FROM installation_secrets WHERE id=1",
      )
    ).rows[0]!.secret;
  }
  async firstAdmin() {
    return (
      (
        await this.pool.query<UserAccount>(
          "SELECT id,username,version,role,enabled,theme,language FROM owner_account WHERE role='admin' AND enabled ORDER BY id LIMIT 1",
        )
      ).rows[0] ?? null
    );
  }
  async account(id = 1) {
    return (
      (
        await this.pool.query<UserAccount>(
          "SELECT id,username,version,role,enabled,theme,language FROM owner_account WHERE id=$1",
          [id],
        )
      ).rows[0] ?? null
    );
  }
  async authenticate(username: string, password: string) {
    const row = (
      await this.pool.query<UserAccount & { password_hash: string }>(
        "SELECT * FROM owner_account WHERE lower(username)=lower($1)",
        [username],
      )
    ).rows[0];
    const valid = await verify(
      password,
      row?.password_hash ?? `${"0".repeat(32)}:${"0".repeat(128)}`,
    );
    return row && valid && row.enabled
      ? {
          id: row.id,
          username: row.username,
          version: row.version,
          role: row.role,
          language: row.language,
        }
      : null;
  }
  async oidcAccount(issuer: string, subject: string) {
    return (
      (
        await this.pool.query<Pick<UserAccount, "id" | "username" | "version">>(
          "SELECT a.id,a.username,a.version FROM owner_account a JOIN oidc_identities i ON i.user_id=a.id WHERE i.issuer=$1 AND i.subject=$2 AND a.enabled",
          [issuer, subject],
        )
      ).rows[0] ?? null
    );
  }
  async users(issuer?: string) {
    return (
      await this.pool.query<
        Pick<UserAccount, "id" | "username" | "role" | "enabled"> & {
          oidcSubject?: string | null;
        }
      >(
        issuer
          ? 'SELECT a.id,a.username,a.role,a.enabled,i.subject AS "oidcSubject" FROM owner_account a LEFT JOIN oidc_identities i ON i.user_id=a.id AND i.issuer=$1 ORDER BY lower(a.username),a.id'
          : "SELECT id,username,role,enabled FROM owner_account ORDER BY lower(username),id",
        issuer ? [issuer] : [],
      )
    ).rows;
  }
  async createUser(input: z.infer<typeof userCreateSchema>) {
    const value = userCreateSchema.parse(input),
      hash = await hashPassword(value.password);
    try {
      return (
        await this.pool.query(
          "INSERT INTO owner_account(username,password_hash,role,enabled) VALUES($1,$2,$3,$4) RETURNING id,username,role,enabled",
          [value.username, hash, value.role, value.enabled],
        )
      ).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new ContentError(409, "Username already exists");
      throw error;
    }
  }
  async updateUser(
    id: number,
    input: z.infer<typeof userUpdateSchema>,
    issuer?: string,
  ) {
    const value = userUpdateSchema.parse(input),
      hash = value.password ? await hashPassword(value.password) : null,
      client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(734927)");
      const row = (
        await client.query<UserAccount>(
          "SELECT * FROM owner_account WHERE id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (!row) throw new ContentError(404, "User not found");
      if (
        row.role === "admin" &&
        row.enabled &&
        (value.role !== "admin" || !value.enabled) &&
        Number(
          (
            await client.query(
              "SELECT count(*) FROM owner_account WHERE role='admin' AND enabled",
            )
          ).rows[0].count,
        ) <= 1
      )
        throw new ContentError(409, "Keep at least one active administrator");
      const result = await client.query(
        "UPDATE owner_account SET username=$2,role=$3,enabled=$4,password_hash=COALESCE($5,password_hash),version=version+1 WHERE id=$1 RETURNING id,username,role,enabled",
        [id, value.username, value.role, value.enabled, hash],
      );
      if (value.oidcSubject !== undefined) {
        if (!issuer) throw new ContentError(400, "SSO is not configured");
        if (value.oidcSubject === null)
          await client.query(
            "DELETE FROM oidc_identities WHERE issuer=$1 AND user_id=$2",
            [issuer, id],
          );
        else
          await client.query(
            "INSERT INTO oidc_identities(issuer,user_id,subject) VALUES($1,$2,$3) ON CONFLICT(issuer,user_id) DO UPDATE SET subject=EXCLUDED.subject",
            [issuer, id, value.oidcSubject],
          );
      }
      if (!value.enabled)
        await client.query("DELETE FROM api_keys WHERE user_id=$1", [id]);
      await client.query("COMMIT");
      return result.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      if (
        (error as { constraint?: string }).constraint === "oidc_identities_pkey"
      )
        throw new ContentError(409, "This SSO identity is already linked.");
      if ((error as { code?: string }).code === "23505")
        throw new ContentError(409, "Username already exists");
      throw error;
    } finally {
      client.release();
    }
  }
  async general(): Promise<GeneralSettings> {
    await this.pool.query(
      "INSERT INTO general_settings(id,data) VALUES(1,$1) ON CONFLICT DO NOTHING",
      [generalSchema.parse({})],
    );
    return generalSchema.parse(
      (await this.pool.query("SELECT data FROM general_settings WHERE id=1"))
        .rows[0].data,
    );
  }
  async saveGeneral(value: GeneralSettings) {
    await this.pool.query(
      "INSERT INTO general_settings(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
      [generalSchema.parse(value)],
    );
    await this.pool.query("SELECT pg_notify('swebnext_retrieval_settings','')");
  }
  async saveLanguage(language: Language, id: number) {
    await this.pool.query("UPDATE owner_account SET language=$1 WHERE id=$2", [
      language,
      id,
    ]);
  }
  async mail() {
    return new NotificationMail(this.pool, await this.secret());
  }
  async appearance(id: number) {
    return {
      css:
        (
          await this.pool.query(
            "SELECT custom_css FROM owner_account WHERE id=$1",
            [id],
          )
        ).rows[0]?.custom_css ?? "",
    };
  }
  async saveAppearance(id: number, css: string) {
    await this.pool.query(
      "UPDATE owner_account SET custom_css=$2 WHERE id=$1",
      [id, css],
    );
  }
  async libraryView(id: number): Promise<"list" | "posters"> {
    const result = await this.pool.query<{ library_view: "list" | "posters" }>(
      "SELECT library_view FROM owner_account WHERE id=$1",
      [id],
    );
    return result.rows[0]?.library_view ?? "list";
  }
  async saveLibraryView(view: "list" | "posters", id: number) {
    await this.pool.query(
      "UPDATE owner_account SET library_view=$2 WHERE id=$1",
      [id, view],
    );
  }
  async theme(theme: GeneralSettings["theme"], id = 1) {
    await this.pool.query("UPDATE owner_account SET theme=$2 WHERE id=$1", [
      id,
      theme,
    ]);
  }
  async setup(input: z.infer<typeof setupSchema>) {
    const value = setupSchema.parse(input),
      hash = await hashPassword(value.password),
      secret = await this.secret();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(734926)");
      if ((await client.query("SELECT 1 FROM owner_account")).rowCount)
        throw new ContentError(409, "Setup has already been completed");
      await client.query(
        "INSERT INTO owner_account(id,username,password_hash,language) VALUES(1,$1,$2,$3)",
        [value.username, hash, value.language ?? null],
      );
      await client.query(
        "INSERT INTO general_settings(id,data) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",
        [generalSchema.parse({ publicUrl: value.publicUrl })],
      );
      await client.query(
        "INSERT INTO nntp_settings(id,encrypted) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET encrypted=EXCLUDED.encrypted",
        [encryptNntp(value.nntp, secret)],
      );
      await client.query(
        "INSERT INTO retrieval_settings(id,since) VALUES(1,'') ON CONFLICT DO NOTHING",
      );
      await client.query("SELECT pg_notify('swebnext_retrieval_settings','')");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async changeAccount(input: z.infer<typeof accountSchema>, id = 1) {
    const value = accountSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const row = (
        await client.query(
          "SELECT * FROM owner_account WHERE id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (!row || !(await verify(value.currentPassword, row.password_hash)))
        throw new ContentError(401, "Current password is incorrect");
      await client.query(
        "UPDATE owner_account SET username=$1,password_hash=$2,version=version+1 WHERE id=$3",
        [
          value.username,
          value.password
            ? await hashPassword(value.password)
            : row.password_hash,
          id,
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505")
        throw new ContentError(409, "Username already exists");
      throw error;
    } finally {
      client.release();
    }
  }
  async workerConfig() {
    const general = await this.general();
    return workerConfigSchema.parse({
      DATABASE_URL: databaseUrl(),
      RETRIEVE_INITIAL_ARTICLES: general.initialArticles,
      RETRIEVE_INTERVAL_SECONDS: general.retrievalIntervalSeconds,
      RETRIEVE_BATCH_SIZE: general.retrievalBatchSize,
    });
  }
}
