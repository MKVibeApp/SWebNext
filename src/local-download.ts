import { access, open, rename, unlink, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DownloadSettings } from "./download-client.js";
import { ContentError } from "./content.js";
const execute = promisify(execFile);
export async function localDownload(
  settings: DownloadSettings,
  job?: { title: string; id: string; nzb: Buffer },
) {
  try {
    if (!(await stat(settings.directory!)).isDirectory())
      throw new Error("Not a directory");
    await access(settings.directory!, constants.W_OK);
    if (settings.type === "command")
      await access(settings.executable!, constants.X_OK);
    if (!job) return { jobId: "" };
    let name = "";
    for (const character of job.title.replace(/[\x00-\x1f\x7f/\\]/g, "_")) {
      if (Buffer.byteLength(name + character) > 120) break;
      name += character;
    }
    name ||= "download";
    const filename = join(settings.directory!, `${name}-${randomUUID()}.nzb`),
      temp = filename + ".tmp";
    try {
      const file = await open(temp, "wx", 0o600);
      try {
        await file.writeFile(job.nzb);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, filename);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    if (settings.type === "command") {
      // No shell expansion: titles, categories and paths remain literal arguments.
      const args = (settings.arguments ?? []).map((a) =>
        a.replace(/\{(nzb|title|category)\}/g, (_, key) =>
          key === "nzb"
            ? filename
            : key === "title"
              ? job.title
              : settings.category,
        ),
      );
      await execute(settings.executable!, args, {
        shell: false,
        timeout: 30000,
        maxBuffer: 65536,
        killSignal: "SIGKILL",
        cwd: settings.directory,
      });
    }
    return { jobId: filename };
  } catch {
    throw new ContentError(
      502,
      job
        ? "The server handler did not confirm completion. Check the output directory before retrying."
        : "The output directory or executable is not accessible inside the container.",
    );
  }
}
