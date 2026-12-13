import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  callDownloadClient,
  downloadClientSchema,
  type DownloadSettings,
} from "../src/download-client.js";

test("download clients upload NZBs, authenticate and handle rejected/redirected responses without retries", async () => {
  const requests: { path: string; auth?: string; body: string }[] = [];
  let result: unknown = { status: true, nzo_ids: ["job-1"] },
    status = 200;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url!, auth: req.headers.authorization, body });
    res.writeHead(status, {
      "Content-Type": "application/json",
      Location: "http://127.0.0.1:1/leak",
    });
    res.end(JSON.stringify(result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const settings: DownloadSettings = {
    type: "sabnzbd",
    url: `http://127.0.0.1:${port}/prefix`,
    username: "user",
    secret: "secret-value",
    category: "movies",
    paused: true,
  };
  const job = {
    title: "Test / title",
    id: "post@test",
    nzb: Buffer.from("<nzb/>"),
  };
  try {
    assert.deepEqual(await callDownloadClient(settings, job), {
      jobId: "job-1",
    });
    assert.equal(requests[0]!.path, "/prefix/api");
    for (const text of ["secret-value", "addfile", "<nzb/>", "movies", "-2"])
      assert.ok(requests[0]!.body.includes(text));
    result = { queue: { slots: [] } };
    await callDownloadClient(settings);
    settings.type = "nzbget";
    result = { result: 42, error: null };
    assert.deepEqual(await callDownloadClient(settings, job), { jobId: "42" });
    const request = requests.at(-1)!;
    assert.equal(request.path, "/prefix/jsonrpc");
    assert.equal(
      request.auth,
      `Basic ${Buffer.from("user:secret-value").toString("base64")}`,
    );
    assert.deepEqual(JSON.parse(request.body).params, [
      "Test _ title.nzb",
      job.nzb.toString("base64"),
      "movies",
      0,
      false,
      true,
      "swebnext:post@test",
      0,
      "SCORE",
    ]);
    result = { result: "25.0", error: null };
    await callDownloadClient(settings);
    for (const type of ["sabnzbd", "nzbget"] as const) {
      settings.type = type;
      result = { status: false, error: "secret-value", result: 0 };
      await assert.rejects(
        callDownloadClient(settings, job),
        (e) => e instanceof Error && !e.message.includes("secret-value"),
      );
    }
    status = 302;
    const before = requests.length;
    await assert.rejects(callDownloadClient(settings, job));
    assert.equal(requests.length, before + 1);
    status = 500;
    await assert.rejects(callDownloadClient(settings));
    assert.equal(
      downloadClientSchema.safeParse({
        ...settings,
        url: "http://user:password@localhost/",
      }).success,
      false,
    );
    assert.equal(
      downloadClientSchema.safeParse({ ...settings, url: "file:///tmp/nzb" })
        .success,
      false,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("NZBVortex challenge authentication and multipart upload do not disclose the API key or retry", async () => {
  const { createHash } = await import("node:crypto");
  let uploads = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://fixture");
    res.setHeader("Content-Type", "application/json");
    if (url.pathname.endsWith("/auth/nonce"))
      return res.end(JSON.stringify({ authNonce: "server-nonce" }));
    if (url.pathname.endsWith("/auth/login")) {
      assert.equal(
        url.searchParams.get("hash"),
        createHash("sha256")
          .update(
            `server-nonce:${url.searchParams.get("cnonce")}:vortex-secret`,
          )
          .digest("base64"),
      );
      return res.end(
        JSON.stringify({ loginResult: "successful", sessionID: "session" }),
      );
    }
    assert.equal(url.pathname, "/api/nzb/add");
    assert.equal(url.searchParams.get("sessionid"), "session");
    assert.equal(url.searchParams.get("groupname"), "movies");
    let body = "";
    for await (const b of req) body += b;
    assert.ok(body.includes("upload1"));
    assert.ok(body.includes("<nzb/>"));
    assert.ok(!body.includes("vortex-secret"));
    uploads++;
    res.end(JSON.stringify({ result: "ok", add_uuid: "upload-id" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const settings: DownloadSettings = {
      type: "nzbvortex",
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      username: "",
      secret: "vortex-secret",
      category: "movies",
      paused: false,
    };
    assert.deepEqual(
      await callDownloadClient(settings, {
        title: "Example",
        id: "example@test",
        nzb: Buffer.from("<nzb/>"),
      }),
      { jobId: "upload-id" },
    );
    assert.equal(uploads, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("local downloads write atomic files and commands receive literal arguments", async () => {
  const { mkdtemp, readFile, readdir, rm, writeFile } =
    await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "swebnext-download-"));
  try {
    const settings: DownloadSettings = {
      type: "file",
      url: "",
      username: "",
      category: "movies",
      paused: false,
      directory,
    };
    const job = {
      title: "../../Title $(touch injected)",
      id: "post@test",
      nzb: Buffer.from("<nzb/>"),
    };
    const result = await callDownloadClient(settings, job);
    assert.equal(await readFile(result.jobId, "utf8"), "<nzb/>");
    assert.ok(result.jobId.startsWith(directory + "/"));
    const unicode = await callDownloadClient(settings, {
      ...job,
      title: "🎬".repeat(100),
    });
    assert.equal(await readFile(unicode.jobId, "utf8"), "<nzb/>");
    const script = join(directory, "handler.cjs");
    await writeFile(
      script,
      "require('node:fs').writeFileSync(process.argv[2]+'.args',JSON.stringify(process.argv.slice(3)))",
    );
    settings.type = "command";
    settings.executable = process.execPath;
    settings.arguments = [script, "{nzb}", "{title}", "{category}"];
    const sent = await callDownloadClient(settings, job);
    assert.deepEqual(JSON.parse(await readFile(sent.jobId + ".args", "utf8")), [
      job.title,
      "movies",
    ]);
    assert.ok(
      !(await readdir(directory)).some(
        (f) => f.endsWith(".tmp") || f === "injected",
      ),
    );
    assert.equal(
      downloadClientSchema.safeParse({ ...settings, arguments: [] }).success,
      false,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
