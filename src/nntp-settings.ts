import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import type pg from "pg";
import type { WorkerConfig } from "./config.js";

const group = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/);
export const nntpSettingsSchema = z
  .object({
    host: z
      .string()
      .trim()
      .max(253)
      .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9.-]*|[0-9a-fA-F:]+)?$/),
    port: z.number().int().min(1).max(65535),
    tls: z.boolean(),
    starttls: z.boolean().optional(),
    username: z
      .string()
      .max(500)
      .regex(/^[^\r\n\0]*$/),
    password: z
      .string()
      .max(1000)
      .regex(/^[^\r\n\0]*$/)
      .optional(),
    group,
    commentGroup: group,
    binaryGroup: group.default("alt.binaries.ftd"),
    reportGroup: group.default("free.willey"),
  })
  .strict()
  .refine((value) => !(value.tls && value.starttls), {
    message: "Choose either implicit TLS or STARTTLS",
  });
export type NntpSettings = z.infer<typeof nntpSettingsSchema>;
export interface NntpSettingsProvider {
  publicSettings(): Promise<
    Omit<NntpSettings, "password"> & { passwordSet: boolean }
  >;
  save(input: NntpSettings): Promise<void>;
}
export function encryptNntp(settings: NntpSettings, secret: string) {
  const key = createHash("sha256").update(`swebnext-nntp:${secret}`).digest();
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(settings), "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), body]
    .map((value) => value.toString("base64"))
    .join(".");
}
export class NntpSettingsStore implements NntpSettingsProvider {
  private key: Buffer;
  constructor(
    private pool: pg.Pool,
    private fallback: WorkerConfig,
    secret: string,
  ) {
    this.key = createHash("sha256").update(`swebnext-nntp:${secret}`).digest();
  }
  private async read(): Promise<NntpSettings> {
    const result = await this.pool.query<{ encrypted: string }>(
      "SELECT encrypted FROM nntp_settings WHERE id=1",
    );
    if (!result.rows[0])
      return {
        host: this.fallback.NNTP_HOST,
        port: this.fallback.NNTP_PORT,
        tls: this.fallback.NNTP_TLS,
        starttls: this.fallback.NNTP_STARTTLS,
        username: this.fallback.NNTP_USERNAME,
        password: this.fallback.NNTP_PASSWORD,
        group: this.fallback.NNTP_GROUP,
        commentGroup: this.fallback.NNTP_COMMENT_GROUP,
        binaryGroup: this.fallback.NNTP_BINARY_GROUP,
        reportGroup: this.fallback.NNTP_REPORT_GROUP,
      };
    const [iv, tag, body] = result.rows[0].encrypted
      .split(".")
      .map((value) => Buffer.from(value, "base64"));
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv!);
    decipher.setAuthTag(tag!);
    return nntpSettingsSchema.parse(
      JSON.parse(
        Buffer.concat([decipher.update(body!), decipher.final()]).toString(
          "utf8",
        ),
      ),
    );
  }
  async publicSettings() {
    const { password, ...settings } = await this.read();
    return { ...settings, passwordSet: Boolean(password) };
  }
  async save(input: NntpSettings) {
    const settings = nntpSettingsSchema.parse(input);
    if (settings.password === undefined)
      settings.password = (await this.read()).password ?? "";
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(settings), "utf8"),
      cipher.final(),
    ]);
    const encrypted = [iv, cipher.getAuthTag(), body]
      .map((value) => value.toString("base64"))
      .join(".");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO nntp_settings(id,encrypted) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET encrypted=EXCLUDED.encrypted",
        [encrypted],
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
  async effective(): Promise<WorkerConfig> {
    const value = await this.read();
    return {
      ...this.fallback,
      NNTP_HOST: value.host,
      NNTP_PORT: value.port,
      NNTP_TLS: value.tls,
      NNTP_STARTTLS: value.starttls ?? false,
      NNTP_USERNAME: value.username,
      NNTP_PASSWORD: value.password ?? "",
      NNTP_GROUP: value.group,
      NNTP_COMMENT_GROUP: value.commentGroup,
      NNTP_BINARY_GROUP: value.binaryGroup,
      NNTP_REPORT_GROUP: value.reportGroup,
    };
  }
}
