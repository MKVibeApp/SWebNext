import { downloadQueue, type QueueAction } from "./download-queue.js";
import { createHash, randomBytes } from "node:crypto";
import { SecretBox } from "./secret-box.js";
import { localDownload } from "./local-download.js";
import type { Spot } from "./types.js";
import type pg from "pg";
import { z } from "zod";
import { ContentError } from "./content.js";

export const downloadClientSchema = z
  .object({
    type: z.enum([
      "disabled",
      "sabnzbd",
      "nzbget",
      "nzbvortex",
      "file",
      "command",
    ]),
    url: z
      .string()
      .trim()
      .max(2000)
      .refine((value) => {
        if (!value) return true;
        try {
          const url = new URL(value);
          return (
            ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash
          );
        } catch {
          return false;
        }
      }, "Use an HTTP(S) base URL without credentials, query or fragment"),
    username: z
      .string()
      .max(200)
      .regex(/^[^:\r\n]*$/),
    secret: z.string().max(2000).optional(),
    category: z.string().max(200),
    paused: z.boolean(),
    categoryMap: z
      .partialRecord(
        z.enum([
          "movies",
          "series",
          "books",
          "erotica",
          "images",
          "music",
          "games",
          "applications",
        ]),
        z.string().max(200),
      )
      .optional(),
    directory: z.string().max(2000).optional(),
    executable: z.string().max(2000).optional(),
    arguments: z.array(z.string().max(2000)).max(30).optional(),
  })
  .strict()
  .refine(
    (value) =>
      ["disabled", "file", "command"].includes(value.type) ||
      Boolean(value.url),
    "Server URL is required",
  )
  .refine(
    (v) => !v.paused || ["disabled", "sabnzbd", "nzbget"].includes(v.type),
    "Paused submission is supported only for SABnzbd and NZBGet",
  )
  .refine(
    (v) =>
      !["file", "command"].includes(v.type) ||
      Boolean(v.directory?.startsWith("/")),
    "Choose an absolute output directory",
  )
  .refine(
    (v) =>
      v.type !== "command" ||
      Boolean(
        v.executable?.startsWith("/") &&
        v.arguments?.some((a) => a.includes("{nzb}")),
      ),
    "Choose an absolute executable and include {nzb} in its arguments",
  );
export type DownloadSettings = z.infer<typeof downloadClientSchema>;
const defaults: DownloadSettings = {
  type: "disabled",
  url: "",
  username: "",
  category: "",
  paused: false,
};

export function clientCategory(
  spot: Pick<Spot, "category" | "subcategories" | "tag">,
): string {
  if (spot.category === 1) return "music";
  if (spot.category === 2) return "games";
  if (spot.category === 3) return "applications";
  if (
    spot.subcategories.includes("z3") ||
    /(^|[^a-z])(erotic|erotica|xxx|porn|porno|pornography|adult)([^a-z]|$)/i.test(
      spot.tag,
    )
  )
    return "erotica";
  if (spot.subcategories.includes("z1")) return "series";
  if (spot.subcategories.includes("z2")) return "books";
  if (spot.subcategories.includes("z4")) return "images";
  return "movies";
}
export class DownloadClient {
  private box: SecretBox;
  constructor(
    private pool: pg.Pool,
    secret: string,
  ) {
    this.box = new SecretBox(secret, "swebnext-download");
  }
  private async own(userId?: number): Promise<DownloadSettings | null> {
    const result =
      userId === undefined
        ? await this.pool.query(
            "SELECT encrypted FROM download_client_settings WHERE id=1",
          )
        : await this.pool.query(
            "SELECT encrypted FROM user_download_settings WHERE user_id=$1",
            [userId],
          );
    return result.rows[0]
      ? downloadClientSchema.parse(this.box.open(result.rows[0].encrypted))
      : null;
  }
  private async read(userId?: number): Promise<DownloadSettings> {
    return (
      (await this.own(userId)) ??
      (userId !== undefined ? await this.own() : null) ?? { ...defaults }
    );
  }
  async settings(userId?: number) {
    const own = await this.own(userId);
    const { secret, ...value } = own ?? { ...defaults };
    return {
      ...value,
      secretSet: Boolean(secret),
      ...(userId !== undefined ? { inherited: !own } : {}),
    };
  }
  async availability(userId?: number) {
    const { type } = await this.read(userId);
    return { type, enabled: type !== "disabled" };
  }
  async save(input: DownloadSettings, userId?: number) {
    const value = downloadClientSchema.parse(input);
    if (userId !== undefined && ["file", "command"].includes(value.type))
      throw new ContentError(
        403,
        "Server file and command handlers are administrator-managed",
      );
    if (value.secret === undefined)
      value.secret = (await this.own(userId))?.secret ?? "";
    const encrypted = this.box.seal(value);
    if (userId === undefined)
      await this.pool.query(
        "INSERT INTO download_client_settings(id,encrypted) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET encrypted=EXCLUDED.encrypted",
        [encrypted],
      );
    else
      await this.pool.query(
        "INSERT INTO user_download_settings(user_id,encrypted) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET encrypted=EXCLUDED.encrypted",
        [userId, encrypted],
      );
  }
  async inherit(userId: number) {
    await this.pool.query(
      "DELETE FROM user_download_settings WHERE user_id=$1",
      [userId],
    );
  }
  async queue(
    userId: number,
    shared: boolean,
    offset: number,
    action?: QueueAction,
    history = false,
  ) {
    const settings = await this.own(shared ? undefined : userId);
    if (!settings)
      throw new ContentError(
        409,
        "Configure a personal download client to view its queue.",
      );
    return downloadQueue(settings, offset, action, history);
  }
  async test(userId?: number) {
    await callDownloadClient(await this.read(userId));
    return { ok: true };
  }
  async send(
    title: string,
    id: string,
    nzb: Buffer,
    userId?: number,
    spot?: Spot,
  ) {
    const settings = await this.read(userId);
    if (spot)
      settings.category =
        settings.categoryMap?.[
          clientCategory(spot) as keyof NonNullable<
            DownloadSettings["categoryMap"]
          >
        ] || settings.category;
    return callDownloadClient(settings, { title, id, nzb });
  }
}

export async function callDownloadClient(
  settings: DownloadSettings,
  job?: { title: string; id: string; nzb: Buffer },
) {
  if (settings.type === "disabled")
    throw new ContentError(409, "Download client is disabled");
  if (settings.type === "file" || settings.type === "command")
    return localDownload(settings, job);
  if (settings.type === "nzbvortex") return callVortex(settings, job);
  const filename = `${(job?.title ?? "post").replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 180)}.nzb`;
  const base = settings.url.replace(/\/+$/, "");
  let body: FormData | string;
  const headers: Record<string, string> = {};
  let endpoint: string;
  if (settings.type === "sabnzbd") {
    endpoint = `${base}/api`;
    const form = new FormData();
    form.set("apikey", settings.secret ?? "");
    form.set("output", "json");
    form.set("mode", job ? "addfile" : "queue");
    if (job) {
      form.set(
        "name",
        new Blob([new Uint8Array(job.nzb)], { type: "application/x-nzb" }),
        filename,
      );
      form.set("cat", settings.category || "*");
      form.set("priority", settings.paused ? "-2" : "-100");
    } else form.set("limit", "0");
    body = form;
  } else {
    endpoint = `${base}/jsonrpc`;
    headers.Authorization = `Basic ${Buffer.from(`${settings.username}:${settings.secret ?? ""}`).toString("base64")}`;
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: job ? "append" : "version",
      params: job
        ? [
            filename,
            job.nzb.toString("base64"),
            settings.category,
            0,
            false,
            settings.paused,
            `swebnext:${job.id}`,
            0,
            "SCORE",
          ]
        : [],
    });
  }
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error("HTTP failure");
    // Bound untrusted responses, including a server that ignores Content-Length.
    const reader = response.body!.getReader();
    let bytes = 0;
    const chunks: Buffer[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 1024 * 1024) throw new Error("Response too large");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel();
    }
    const result = JSON.parse(Buffer.concat(chunks).toString());
    if (settings.type === "sabnzbd") {
      if (job) {
        if (
          result.status !== true ||
          !Array.isArray(result.nzo_ids) ||
          !result.nzo_ids.length
        )
          throw new Error("Rejected");
        return { jobId: String(result.nzo_ids[0]) };
      }
      if (!result.queue || result.error)
        throw new Error("Authentication failed");
    } else {
      if (
        result.error ||
        (job
          ? !Number.isInteger(result.result) || result.result <= 0
          : typeof result.result !== "string")
      )
        throw new Error("Rejected");
      if (job) return { jobId: String(result.result) };
    }
    return { jobId: "" };
  } catch {
    throw new ContentError(
      502,
      job
        ? "Download client did not confirm acceptance. Check its queue before retrying."
        : "Could not authenticate with the download client. Check the saved URL and credentials.",
    );
  }
}

async function callVortex(
  settings: DownloadSettings,
  job?: { title: string; id: string; nzb: Buffer },
) {
  const base = settings.url.replace(/\/+$/, "") + "/api";
  async function request(path: string, body?: FormData) {
    const r = await fetch(base + path, {
      method: body ? "POST" : "GET",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw new Error();
    }
    const reader = r.body!.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const p = await reader.read();
        if (p.done) break;
        size += p.value.length;
        if (size > 1024 * 1024) throw new Error();
        chunks.push(p.value);
      }
    } finally {
      await reader.cancel();
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  try {
    const nonce = (await request("/auth/nonce")).authNonce;
    if (typeof nonce !== "string" || nonce.length > 1000) throw new Error();
    const cnonce = randomBytes(16).toString("hex");
    const hash = createHash("sha256")
      .update(`${nonce}:${cnonce}:${settings.secret ?? ""}`)
      .digest("base64");
    const login = await request(
      "/auth/login?" + new URLSearchParams({ nonce, cnonce, hash }),
    );
    if (
      login.loginResult !== "successful" ||
      typeof login.sessionID !== "string" ||
      login.sessionID.length > 1000
    )
      throw new Error();
    if (!job) return { jobId: "" };
    const form = new FormData();
    form.set(
      "upload1",
      new Blob([new Uint8Array(job.nzb)], { type: "application/x-nzb" }),
      job.title.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 180) + ".nzb",
    );
    const result = await request(
      "/nzb/add?" +
        new URLSearchParams({
          sessionid: login.sessionID,
          groupname: settings.category,
          name: job.title,
        }),
      form,
    );
    if (result.result !== "ok") throw new Error();
    return {
      jobId: typeof result.add_uuid === "string" ? result.add_uuid : "accepted",
    };
  } catch {
    throw new ContentError(
      502,
      job
        ? "NZBVortex did not confirm acceptance. Check its queue before retrying."
        : "Could not authenticate with NZBVortex. Check the saved URL and API key.",
    );
  }
}
