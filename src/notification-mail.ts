import type pg from "pg";
import nodemailer from "nodemailer";
import { z } from "zod";
import { SecretBox } from "./secret-box.js";
export const smtpSchema = z
  .object({
    enabled: z.boolean(),
    host: z
      .string()
      .trim()
      .max(253)
      .regex(/^[a-zA-Z0-9.:[\]_-]*$/),
    port: z.number().int().min(1).max(65535),
    secure: z.boolean(),
    username: z.string().max(500),
    password: z.string().max(2000).optional(),
    from: z.union([z.literal(""), z.email().max(254)]),
  })
  .strict()
  .refine((s) => !s.enabled || Boolean(s.host && s.from));
export const mailPreferenceSchema = z
  .object({
    enabled: z.boolean(),
    email: z.union([z.literal(""), z.email().max(254)]),
  })
  .strict()
  .refine((s) => !s.enabled || Boolean(s.email));
const defaults = {
  enabled: false,
  host: "",
  port: 587,
  secure: false,
  username: "",
  from: "",
};
type MailSettings = z.infer<typeof smtpSchema>;
export class NotificationMail {
  private box: SecretBox;
  constructor(
    private pool: pg.Pool,
    secret: string,
    private send = sendMail,
  ) {
    this.box = new SecretBox(secret, "swebnext-smtp");
  }
  private async read(): Promise<MailSettings> {
    const r = (
      await this.pool.query("SELECT encrypted FROM smtp_settings WHERE id=1")
    ).rows[0];
    return r ? smtpSchema.parse(this.box.open(r.encrypted)) : defaults;
  }
  async settings() {
    const { password, ...s } = await this.read();
    return { ...s, passwordSet: Boolean(password) };
  }
  async save(raw: MailSettings) {
    const s = smtpSchema.parse(raw);
    if (s.password === undefined) s.password = (await this.read()).password;
    await this.pool.query(
      "INSERT INTO smtp_settings(id,encrypted) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET encrypted=EXCLUDED.encrypted",
      [this.box.seal(s)],
    );
  }
  async preference(userId: number) {
    const r = (
      await this.pool.query(
        "SELECT enabled,email FROM notification_email WHERE user_id=$1",
        [userId],
      )
    ).rows[0];
    return {
      ...(r ?? { enabled: false, email: "" }),
      configured: (await this.read()).enabled,
    };
  }
  async savePreference(
    userId: number,
    raw: z.infer<typeof mailPreferenceSchema>,
  ) {
    const s = mailPreferenceSchema.parse(raw);
    await this.pool.query(
      "INSERT INTO notification_email(user_id,enabled,email) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET enabled=EXCLUDED.enabled,email=EXCLUDED.email",
      [userId, s.enabled, s.email],
    );
  }
  async deliver() {
    const settings = await this.read();
    if (!settings.enabled) return;
    const c = await this.pool.connect();
    let locked = false;
    try {
      locked = (await c.query("SELECT pg_try_advisory_lock(734955) AS locked"))
        .rows[0].locked;
      if (!locked) return;
      await c.query(
        "UPDATE filter_notifications SET mail_state='unknown' WHERE mail_state='sending' AND mail_attempt<now()-interval '10 minutes'",
      );
      const rows = (
        await c.query(
          "SELECT n.id,n.name,n.matches,e.email,a.language FROM filter_notifications n JOIN notification_email e ON e.user_id=n.user_id AND e.enabled JOIN owner_account a ON a.id=n.user_id AND a.enabled LEFT JOIN security_groups sg ON sg.id=a.security_group WHERE (a.role='admin' OR a.security_group IS NULL OR (sg.permissions @> ARRAY['browse','filters']::text[])) AND n.mail_state='pending' ORDER BY n.id LIMIT 20",
        )
      ).rows;
      for (const n of rows) {
        await c.query(
          "UPDATE filter_notifications SET mail_state='sending',mail_attempt=now() WHERE id=$1",
          [n.id],
        );
        let state = "sent";
        try {
          await this.send(
            settings,
            n.email,
            n.name,
            n.matches,
            n.id,
            n.language,
          );
        } catch {
          state = "unknown";
        }
        await c.query(
          "UPDATE filter_notifications SET mail_state=$2 WHERE id=$1",
          [n.id, state],
        );
      }
    } finally {
      try {
        if (locked) await c.query("SELECT pg_advisory_unlock(734955)");
      } finally {
        c.release();
      }
    }
  }
}
export async function sendMail(
  s: MailSettings,
  to: string,
  name: string,
  count: number,
  id: number,
  language: string | null,
) {
  const transport = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    requireTLS: !s.secure,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    ...(s.username
      ? { auth: { user: s.username, pass: s.password ?? "" } }
      : {}),
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
  const label =
    (
      { nl: "Nieuwe spots", fr: "Nouveaux spots", de: "Neue Spots" } as Record<
        string,
        string
      >
    )[language ?? ""] ?? "New spots";
  try {
    const result = await transport.sendMail({
      from: s.from,
      to,
      subject: `SWebNext · ${label}: ${count}`,
      text: `${name}\n${label}: ${count}\n\nSWebNext`,
      messageId: `<swebnext-notification-${id}@${s.from.split("@")[1]}>`,
    });
    if (!result.accepted.length) throw new Error("Delivery unconfirmed");
  } finally {
    transport.close();
  }
}
