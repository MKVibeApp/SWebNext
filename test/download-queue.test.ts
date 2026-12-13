import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { downloadQueue, queueActionSchema } from "../src/download-queue.js";
import type { DownloadSettings } from "../src/download-client.js";

test("queue adapters paginate, normalize sizes and send only the requested job action", async () => {
  const requests: { url: string; body: string; auth?: string }[] = [];
  let result: unknown;
  let httpStatus = 200;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    requests.push({ url: req.url!, body, auth: req.headers.authorization });
    res.writeHead(httpStatus, {
      "Content-Type": "application/json",
      Location: "http://127.0.0.1:1/leak",
    });
    if (body.includes("name=pause"))
      res.end(JSON.stringify({ status: true, nzo_ids: ["job-1"] }));
    else if (body.includes('"editqueue"'))
      res.end(JSON.stringify({ result: true }));
    else res.end(JSON.stringify(result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const settings: DownloadSettings = {
    type: "sabnzbd",
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/prefix`,
    username: "user",
    secret: "private-key",
    category: "",
    paused: false,
  };
  try {
    result = {
      queue: {
        noofslots: 51,
        slots: [
          {
            nzo_id: "job-1",
            filename: "Test",
            cat: "movies",
            status: "Paused",
            mb: "1024",
            mbleft: "512",
          },
        ],
      },
    };
    const sab = await downloadQueue(settings, 50);
    assert.equal(sab.total, 51);
    assert.equal(sab.items[0]!.size, 1073741824);
    assert.equal(sab.items[0]!.remaining, 536870912);
    assert.equal(sab.items[0]!.paused, true);
    const form = new URLSearchParams(requests[0]!.body);
    assert.equal(form.get("start"), "50");
    assert.equal(form.get("limit"), "50");
    assert.equal(form.get("apikey"), "private-key");
    assert.equal(requests[0]!.url, "/prefix/api");
    await downloadQueue(settings, 0, { id: "job-1", action: "pause" });
    assert.ok(requests[1]!.body.includes("value=job-1"));
    assert.ok(!JSON.stringify(sab).includes("private-key"));
    for (const id of ["all", "a,b", "a&value=all", ""])
      assert.equal(
        queueActionSchema.safeParse({ id, action: "pause" }).success,
        false,
      );
    assert.equal(
      queueActionSchema.safeParse({ id: "1", action: "delete" }).success,
      false,
    );
    await assert.rejects(
      downloadQueue(settings, 0, { id: "job-1", action: "resume" }),
    );
    settings.type = "nzbget";
    result = {
      result: Array.from({ length: 51 }, (_, i) => ({
        NZBID: i + 1,
        NZBName: `Job ${i}`,
        Category: "tv",
        Status: "DOWNLOADING",
        FileSizeHi: 1,
        FileSizeLo: 12,
        RemainingSizeHi: 0,
        RemainingSizeLo: 100,
      })),
    };
    const nzb = await downloadQueue(settings, 50, {
      id: "51",
      action: "resume",
    });
    assert.equal(nzb.total, 51);
    assert.equal(nzb.items.length, 1);
    assert.equal(nzb.items[0]!.size, 4294967308);
    const edit = requests.at(-2)!;
    assert.deepEqual(JSON.parse(edit.body).params, ["GroupResume", "", [51]]);
    assert.equal(
      edit.auth,
      `Basic ${Buffer.from("user:private-key").toString("base64")}`,
    );
    assert.equal(edit.url, "/prefix/jsonrpc");
    const before = requests.length;
    await assert.rejects(
      downloadQueue(settings, 0, { id: "no-number", action: "pause" }),
    );
    assert.equal(requests.length, before);
    for (const bad of [
      { error: "private-key" },
      { result: [{ NZBID: 1 }] },
      { result: [] },
    ]) {
      result = bad;
      if (!("error" in bad) && Array.isArray(bad.result) && !bad.result.length)
        assert.equal((await downloadQueue(settings)).total, 0);
      else
        await assert.rejects(
          downloadQueue(settings),
          (e) => e instanceof Error && !e.message.includes("private-key"),
        );
    }
    httpStatus = 302;
    await assert.rejects(downloadQueue(settings));
    httpStatus = 200;
    result = { result: "x".repeat(4 * 1024 * 1024) };
    await assert.rejects(downloadQueue(settings));
    settings.type = "nzbvortex";
    await assert.rejects(downloadQueue(settings), /requires SABnzbd/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("queue history and move/remove actions use documented APIs without exposing paths", async () => {
  let commands: { method: string; params: unknown }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    let output: unknown;
    if (req.url === "/api") {
      const form = new URLSearchParams(body);
      commands.push({
        method: form.get("mode")!,
        params: Object.fromEntries(form),
      });
      if (form.get("mode") === "history")
        output = {
          history: {
            noofslots: 1,
            slots: [
              {
                nzo_id: "job-1",
                name: "Finished",
                category: "movies",
                status: "Completed",
                bytes: 100,
                completed: 1700000000,
                storage: "private-path",
                password: "secret",
              },
            ],
          },
        };
      else if (form.get("mode") === "switch")
        output = { result: { position: 0, priority: 0 } };
      else if (form.get("name") === "delete")
        output = { status: true, nzo_ids: ["job-1"] };
      else output = { queue: { noofslots: 0, slots: [] } };
    } else {
      const input = JSON.parse(body);
      commands.push(input);
      if (input.method === "history")
        output = {
          result: [
            {
              NZBID: 3,
              Name: "Failed",
              Category: "tv",
              Status: "FAILURE/UNPACK",
              FileSizeHi: 0,
              FileSizeLo: 200,
              HistoryTime: 1700000000,
              DestDir: "private-path",
            },
          ],
        };
      else output = { result: input.method === "editqueue" ? true : [] };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(output));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const settings: DownloadSettings = {
    type: "sabnzbd",
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    username: "",
    secret: "key",
    category: "",
    paused: false,
  };
  try {
    let history = await downloadQueue(settings, 0, undefined, true);
    assert.equal(history.items[0]!.completedAt, "2023-11-14T22:13:20.000Z");
    assert.equal(history.items[0]!.status, "Completed");
    assert.ok(!JSON.stringify(history).includes("private-path"));
    assert.ok(!JSON.stringify(history).includes("secret"));
    await downloadQueue(settings, 0, { id: "job-1", action: "top" });
    assert.equal(commands.at(-2)!.method, "switch");
    assert.equal(
      (commands.at(-2)!.params as Record<string, string>).value2,
      "0",
    );
    await downloadQueue(settings, 0, { id: "job-1", action: "remove" });
    assert.equal(
      (commands.at(-2)!.params as Record<string, string>).del_files,
      "0",
    );
    const count = commands.length;
    await assert.rejects(
      downloadQueue(settings, 0, { id: "job-1", action: "remove" }, true),
    );
    assert.equal(commands.length, count);
    settings.type = "nzbget";
    history = await downloadQueue(settings, 0, undefined, true);
    assert.equal(history.items[0]!.status, "FAILURE/UNPACK");
    assert.ok(!JSON.stringify(history).includes("private-path"));
    await downloadQueue(settings, 0, { id: "3", action: "top" });
    assert.deepEqual(commands.at(-2)!.params, ["GroupMoveTop", "", [3]]);
    await downloadQueue(settings, 0, { id: "3", action: "remove" });
    assert.deepEqual(commands.at(-2)!.params, ["GroupDelete", "", [3]]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("category, priority and failed-history retry are isolated to a validated job", async () => {
  const commands: {
    mode: string;
    body: Record<string, string> | { params: unknown[] };
  }[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let result: unknown;
    if (req.url === "/api") {
      const p = Object.fromEntries(new URLSearchParams(raw));
      commands.push({ mode: p.mode!, body: p });
      if (p.mode === "history")
        result = {
          history: {
            noofslots: 1,
            slots: [
              {
                nzo_id: "job-1",
                name: "Failed",
                category: "tv",
                status: "Failed",
                bytes: 100,
                completed: 1700000000,
              },
            ],
          },
        };
      else if (p.name === "priority") result = { position: 0 };
      else if (["change_cat", "retry"].includes(p.mode!))
        result = { status: true };
      else result = { queue: { noofslots: 0, slots: [] } };
    } else {
      const p = JSON.parse(raw);
      commands.push({ mode: p.method, body: p });
      result = {
        result:
          p.method === "editqueue"
            ? true
            : p.method === "history"
              ? [
                  {
                    NZBID: 1,
                    Name: "Failed",
                    Category: "tv",
                    Status: "FAILURE/UNPACK",
                    FileSizeHi: 0,
                    FileSizeLo: 100,
                    HistoryTime: 1700000000,
                  },
                ]
              : [],
      };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const s: DownloadSettings = {
    type: "sabnzbd",
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    username: "",
    secret: "fixture",
    category: "",
    paused: false,
  };
  try {
    await downloadQueue(s, 0, {
      id: "job-1",
      action: "priority",
      priority: "high",
    });
    assert.equal((commands.at(-2)!.body as Record<string, string>).value2, "1");
    await downloadQueue(s, 0, {
      id: "job-1",
      action: "category",
      category: "films & tv",
    });
    assert.equal(
      (commands.at(-2)!.body as Record<string, string>).value2,
      "films & tv",
    );
    await downloadQueue(s, 0, { id: "job-1", action: "retry" }, true);
    assert.equal(commands.at(-2)!.mode, "retry");
    await assert.rejects(
      downloadQueue(s, 0, { id: "other", action: "retry" }, true),
      /Only failed/,
    );
    await assert.rejects(
      downloadQueue(s, 0, { id: "job-1", action: "retry" }),
      /not available/,
    );
    s.type = "nzbget";
    await downloadQueue(s, 0, {
      id: "1",
      action: "category",
      category: "films",
    });
    assert.deepEqual((commands.at(-2)!.body as { params: unknown[] }).params, [
      "GroupApplyCategory",
      "films",
      [1],
    ]);
    await downloadQueue(s, 0, { id: "1", action: "priority", priority: "low" });
    assert.deepEqual((commands.at(-2)!.body as { params: unknown[] }).params, [
      "GroupSetPriority",
      "-50",
      [1],
    ]);
    await downloadQueue(s, 0, { id: "1", action: "retry" }, true);
    assert.deepEqual((commands.at(-2)!.body as { params: unknown[] }).params, [
      "HistoryReturn",
      "",
      [1],
    ]);
    for (const input of [
      { id: "all", action: "retry" },
      { id: "1", action: "category", category: "bad\nvalue" },
      { id: "1", action: "priority", priority: 999 },
    ])
      assert.equal(queueActionSchema.safeParse(input).success, false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
