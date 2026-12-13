import { z } from "zod";
import type { DownloadSettings } from "./download-client.js";
import { ContentError } from "./content.js";

const jobId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_-]+$/)
  .refine((v) => v !== "all");
export const queueActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      id: jobId,
      action: z.enum(["pause", "resume", "top", "remove", "retry"]),
    })
    .strict(),
  z
    .object({
      id: jobId,
      action: z.literal("priority"),
      priority: z.enum(["low", "normal", "high"]),
    })
    .strict(),
  z
    .object({
      id: jobId,
      action: z.literal("category"),
      category: z
        .string()
        .trim()
        .max(200)
        .regex(/^[^\x00-\x1f\x7f]*$/),
    })
    .strict(),
]);
export type QueueAction = z.infer<typeof queueActionSchema>;
export interface QueueItem {
  id: string;
  title: string;
  category: string;
  status: string;
  size: number;
  remaining: number;
  paused: boolean;
  controllable: boolean;
  completedAt?: string;
  retryable?: boolean;
}
export interface DownloadQueue {
  items: QueueItem[];
  total: number;
  offset: number;
  type: string;
}
const numeric = z.coerce.number().finite().nonnegative();
const sabSlot = z.object({
  nzo_id: z.string().min(1).max(200),
  filename: z.string().max(2000),
  cat: z.string().max(200),
  status: z.string().max(100),
  mb: numeric,
  mbleft: numeric,
});
const nzbSlot = z.object({
  NZBID: z.number().int().positive(),
  NZBName: z.string().max(2000),
  Category: z.string().max(200),
  Status: z.string().max(100),
  FileSizeHi: numeric,
  FileSizeLo: numeric,
  RemainingSizeHi: numeric,
  RemainingSizeLo: numeric,
});
async function request(
  settings: DownloadSettings,
  method: string,
  params: unknown[] | Record<string, string>,
) {
  const sab = settings.type === "sabnzbd";
  try {
    const response = await fetch(
      settings.url.replace(/\/+$/, "") + (sab ? "/api" : "/jsonrpc"),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: sab
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {
              "Content-Type": "application/json",
              Authorization: `Basic ${Buffer.from(`${settings.username}:${settings.secret ?? ""}`).toString("base64")}`,
            },
        body: sab
          ? new URLSearchParams({
              apikey: settings.secret ?? "",
              output: "json",
              mode: method,
              ...(params as Record<string, string>),
            }).toString()
          : JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.length;
        if (bytes > 4 * 1024 * 1024) throw new Error();
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel();
    }
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!data || data.error) throw new Error();
    return data;
  } catch {
    throw new ContentError(
      502,
      "Could not access the download queue. Check the client connection.",
    );
  }
}
export async function downloadQueue(
  settings: DownloadSettings,
  offset = 0,
  action?: QueueAction,
  history = false,
): Promise<DownloadQueue> {
  if (!["sabnzbd", "nzbget"].includes(settings.type))
    throw new ContentError(409, "Queue management requires SABnzbd or NZBGet.");
  if (action && history !== (action.action === "retry"))
    throw new ContentError(400, "This action is not available in this view");
  if (action) {
    queueActionSchema.parse(action);
    if (action.action === "retry") {
      const item = (await clientHistory(settings, offset)).items.find(
        (item) => item.id === action.id,
      );
      if (!item?.retryable)
        throw new ContentError(
          409,
          "Only failed downloads on this history page can be retried.",
        );
    }
    if (settings.type === "nzbget" && !/^[1-9][0-9]{0,9}$/.test(action.id))
      throw new ContentError(400, "Invalid download ID");
    const commands = {
      pause: "GroupPause",
      resume: "GroupResume",
      top: "GroupMoveTop",
      remove: "GroupDelete",
      retry: "HistoryReturn",
      priority: "GroupSetPriority",
      category: "GroupApplyCategory",
    };
    const result = await request(
      settings,
      settings.type === "sabnzbd"
        ? action.action === "top"
          ? "switch"
          : action.action === "category"
            ? "change_cat"
            : action.action === "retry"
              ? "retry"
              : "queue"
        : "editqueue",
      settings.type === "sabnzbd"
        ? action.action === "category"
          ? { value: action.id, value2: action.category }
          : action.action === "priority"
            ? {
                name: "priority",
                value: action.id,
                value2: String(
                  { low: -1, normal: 0, high: 1 }[action.priority],
                ),
              }
            : action.action === "retry"
              ? { value: action.id }
              : action.action === "top"
                ? { value: action.id, value2: "0" }
                : {
                    name: action.action === "remove" ? "delete" : action.action,
                    value: action.id,
                    del_files: "0",
                  }
        : [
            commands[action.action],
            action.action === "category"
              ? action.category
              : action.action === "priority"
                ? String({ low: -50, normal: 0, high: 50 }[action.priority])
                : "",
            [Number(action.id)],
          ],
    );
    const accepted =
      settings.type === "sabnzbd"
        ? action.action === "priority"
          ? Number.isInteger(result.position) && result.position >= 0
          : ["category", "retry"].includes(action.action)
            ? result.status === true
            : action.action === "top"
              ? Number.isInteger(result.result?.position) &&
                result.result.position >= 0
              : result.status === true &&
                Array.isArray(result.nzo_ids) &&
                result.nzo_ids.includes(action.id)
        : result.result === true;
    if (!accepted)
      throw new ContentError(
        502,
        "The client did not confirm the queue action. Refresh before retrying.",
      );
  }
  try {
    if (history) return await clientHistory(settings, offset);
    if (settings.type === "sabnzbd") {
      const data = await request(settings, "queue", {
        start: String(offset),
        limit: "50",
      });
      const queue = z
        .object({ slots: z.array(sabSlot).max(50), noofslots: numeric.int() })
        .parse(data.queue);
      return {
        type: settings.type,
        total: queue.noofslots,
        offset,
        items: queue.slots.map((s) => ({
          id: s.nzo_id,
          title: s.filename,
          category: s.cat,
          status: s.status,
          size: s.mb * 1048576,
          remaining: s.mbleft * 1048576,
          paused: s.status === "Paused",
          controllable: ["Paused", "Queued", "Downloading"].includes(s.status),
        })),
      };
    }
    const data = await request(settings, "listgroups", [0]);
    const items = z.array(nzbSlot).max(10000).parse(data.result);
    return {
      type: settings.type,
      total: items.length,
      offset,
      items: items.slice(offset, offset + 50).map((s) => ({
        id: String(s.NZBID),
        title: s.NZBName,
        category: s.Category,
        status: s.Status,
        size: s.FileSizeHi * 4294967296 + s.FileSizeLo,
        remaining: s.RemainingSizeHi * 4294967296 + s.RemainingSizeLo,
        paused: s.Status === "PAUSED",
        controllable: ["PAUSED", "QUEUED", "DOWNLOADING"].includes(s.Status),
      })),
    };
  } catch (e) {
    if (e instanceof ContentError) throw e;
    throw new ContentError(
      502,
      "Could not access the download queue. Check the client connection.",
    );
  }
}

async function clientHistory(
  settings: DownloadSettings,
  offset: number,
): Promise<DownloadQueue> {
  if (settings.type === "sabnzbd") {
    const data = await request(settings, "history", {
      start: String(offset),
      limit: "50",
    });
    const parsed = z
      .object({
        noofslots: numeric.int(),
        slots: z
          .array(
            z.object({
              nzo_id: z.string().max(200),
              name: z.string().max(2000),
              category: z.string().max(200),
              status: z.string().max(100),
              bytes: numeric,
              completed: numeric.max(253402300799),
            }),
          )
          .max(50),
      })
      .parse(data.history);
    return {
      type: settings.type,
      total: parsed.noofslots,
      offset,
      items: parsed.slots.map((s) => ({
        id: s.nzo_id,
        title: s.name,
        category: s.category,
        status: s.status,
        size: s.bytes,
        remaining: 0,
        paused: false,
        controllable: false,
        retryable: s.status === "Failed",
        completedAt: new Date(s.completed * 1000).toISOString(),
      })),
    };
  }
  const data = await request(settings, "history", [false]);
  const items = z
    .array(
      z.object({
        NZBID: z.number().int().positive(),
        Name: z.string().max(2000),
        Category: z.string().max(200),
        Status: z.string().max(100),
        FileSizeHi: numeric,
        FileSizeLo: numeric,
        HistoryTime: numeric.max(253402300799),
      }),
    )
    .max(10000)
    .parse(data.result);
  items.sort((a, b) => b.HistoryTime - a.HistoryTime || b.NZBID - a.NZBID);
  return {
    type: settings.type,
    total: items.length,
    offset,
    items: items.slice(offset, offset + 50).map((s) => ({
      id: String(s.NZBID),
      title: s.Name,
      category: s.Category,
      status: s.Status,
      size: s.FileSizeHi * 4294967296 + s.FileSizeLo,
      remaining: 0,
      paused: false,
      controllable: false,
      retryable: s.Status.startsWith("FAILURE/"),
      completedAt: new Date(s.HistoryTime * 1000).toISOString(),
    })),
  };
}
