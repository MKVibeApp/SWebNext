import assert from "node:assert/strict";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { createServer } from "node:http";
import { once } from "node:events";
import { XMLParser } from "fast-xml-parser";
import { NewznabSearch } from "../src/newznab.js";
export async function checkDownloadSettings(
  app: FastifyInstance,
  pool: pg.Pool,
  admin: string,
  user: string,
  userId: number,
) {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    requests.push(body);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        body.includes("addfile")
          ? { status: true, nzo_ids: ["accepted"] }
          : { queue: { slots: [], noofslots: 0 } },
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const req = (
    method: "GET" | "PUT" | "DELETE" | "POST",
    url: string,
    payload?: unknown,
    cookie = user,
  ) =>
    app.inject({
      method,
      url,
      remoteAddress: "127.0.0.99",
      headers: { cookie },
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
  const shared = {
    type: "sabnzbd",
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    username: "",
    secret: "shared-private-key",
    category: "default",
    categoryMap: { movies: "movie-folder", series: "series-folder" },
    paused: false,
  };
  const ids = ["download-a@test", "download-b@test", "download-bad@test"];
  try {
    for (const id of ids)
      await pool.query(
        "INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES($1,'Resolved Movie 2020','Fixture',0,ARRAY['z0'],'',100,now(),'signature')",
        [id],
      );
    assert.equal(
      (await req("PUT", "/api/settings/download-client", shared)).statusCode,
      403,
    );
    assert.equal(
      (await req("PUT", "/api/settings/download-client", shared, admin))
        .statusCode,
      200,
    );
    const countBeforeQueue = requests.length;
    assert.equal(
      (await req("GET", "/api/download-client/queue?scope=shared")).statusCode,
      403,
    );
    assert.equal(
      (
        await req("POST", "/api/download-client/queue?scope=shared", {
          id: "1",
          action: "pause",
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (await req("GET", "/api/download-client/queue")).statusCode,
      409,
    );
    assert.equal(requests.length, countBeforeQueue);
    assert.equal(
      (
        await req(
          "GET",
          "/api/download-client/queue?scope=shared",
          undefined,
          admin,
        )
      ).statusCode,
      200,
    );
    assert.equal(
      (await req("GET", "/api/download-client/queue?userId=1")).statusCode,
      400,
    );
    assert.equal(
      (await app.inject({ method: "GET", url: "/api/download-client/queue" }))
        .statusCode,
      401,
    );
    const own = (await req("GET", "/api/settings/my-download-client")).json();
    assert.equal(own.inherited, true);
    assert.equal(own.secretSet, false);
    assert.equal(own.url, "");
    assert.equal(
      (await req("GET", "/api/download-client")).json().type,
      "sabnzbd",
    );
    assert.equal(
      (await req("POST", `/api/spots/${ids[0]}/send`)).statusCode,
      200,
    );
    assert.ok(requests.at(-1)?.includes("shared-private-key"));
    assert.ok(requests.at(-1)?.includes("movie-folder"));
    const personal = {
      ...shared,
      secret: "personal-private-key",
      categoryMap: { movies: "personal-movies" },
    };
    const saved = await req(
      "PUT",
      "/api/settings/my-download-client",
      personal,
    );
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.json().inherited, false);
    assert.equal(
      (await req("GET", "/api/download-client/queue")).statusCode,
      200,
    );
    assert.ok(requests.at(-1)?.includes("personal-private-key"));
    assert.ok(!requests.at(-1)?.includes("shared-private-key"));
    const beforeInvalidQueue = requests.length;
    assert.equal(
      (
        await req("POST", "/api/download-client/queue", {
          id: "all",
          action: "pause",
        })
      ).statusCode,
      400,
    );
    assert.equal(requests.length, beforeInvalidQueue);

    assert.ok(!saved.body.includes("personal-private-key"));
    assert.ok(
      !(
        await pool.query(
          "SELECT encrypted FROM user_download_settings WHERE user_id=$1",
          [userId],
        )
      ).rows[0].encrypted.includes("personal-private-key"),
    );
    assert.equal(
      (await req("POST", `/api/spots/${ids[0]}/send`)).statusCode,
      200,
    );
    assert.ok(requests.at(-1)?.includes("personal-private-key"));
    assert.ok(requests.at(-1)?.includes("personal-movies"));
    assert.ok(!requests.at(-1)?.includes("shared-private-key"));
    const { secret, ...withoutSecret } = personal;
    assert.equal(
      (
        await req("PUT", "/api/settings/my-download-client", withoutSecret)
      ).json().secretSet,
      true,
    );
    assert.equal(
      (
        await req("GET", "/api/settings/my-download-client", undefined, admin)
      ).json().inherited,
      true,
    );
    assert.equal(
      (
        await req("PUT", "/api/settings/my-download-client", {
          ...personal,
          type: "file",
          directory: "/downloads",
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await req("PUT", "/api/settings/my-download-client", {
          ...personal,
          type: "disabled",
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await req("POST", `/api/spots/${ids[0]}/send`)).statusCode,
      409,
    );
    assert.equal(
      (await req("DELETE", "/api/settings/my-download-client")).statusCode,
      204,
    );
    assert.equal(
      (await req("GET", "/api/download-client")).json().type,
      "sabnzbd",
    );
    // New custom settings must not copy credentials from the shared client.
    assert.equal(
      (
        await req("PUT", "/api/settings/my-download-client", withoutSecret)
      ).json().secretSet,
      false,
    );
    assert.equal(
      (await req("DELETE", "/api/settings/my-download-client")).statusCode,
      204,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/spots/nzb",
          payload: { ids },
        })
      ).statusCode,
      401,
    );
    await pool.query(
      "DELETE FROM user_spot_state WHERE user_id=$1 AND message_id=ANY($2)",
      [userId, ids],
    );
    assert.equal(
      (await req("POST", "/api/spots/nzb", { ids: [ids[0], ids[2]] }))
        .statusCode,
      502,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM user_spot_state WHERE user_id=$1 AND message_id=ANY($2) AND downloaded",
          [userId, ids],
        )
      ).rows[0].n,
      0,
    );
    assert.equal(
      (await req("POST", "/api/spots/nzb", { ids: [ids[0], "absent@test"] }))
        .statusCode,
      404,
    );
    const combined = await req("POST", "/api/spots/nzb", {
      ids: [ids[0], ids[0], ids[1]],
    });
    assert.equal(combined.statusCode, 200, combined.body);
    assert.equal(combined.headers["content-type"], "application/x-nzb");
    assert.equal(new XMLParser().parse(combined.body).nzb.file.length, 2);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM user_spot_state WHERE user_id=$1 AND message_id=ANY($2) AND downloaded",
          [userId, ids],
        )
      ).rows[0].n,
      2,
    );
    assert.equal(
      (await req("POST", "/api/spots/nzb", { ids: Array(51).fill(ids[0]) }))
        .statusCode,
      400,
    );
    // Resolved-title constraints reach the database before totals/pagination.
    const search = new NewznabSearch(pool);
    assert.equal(
      (
        await search.search(
          {
            t: "movie",
            o: "xml",
            resolvedTitles: ["Wrong Name", "Resolved Movie"],
            year: "2020",
            limit: 1,
            offset: 0,
          },
          userId,
        )
      ).total,
      3,
    );
    assert.equal(
      (
        await search.search(
          {
            t: "movie",
            o: "xml",
            resolvedTitles: ["Wrong Name"],
            limit: 50,
            offset: 0,
          },
          userId,
        )
      ).total,
      0,
    );
    assert.equal((await req("GET", "/api/settings/metadata")).statusCode, 403);
    const meta = await req(
      "PUT",
      "/api/settings/metadata",
      { tvmaze: true, tmdbToken: "private-tmdb-token" },
      admin,
    );
    assert.equal(meta.statusCode, 200);
    assert.equal(meta.json().tokenSet, true);
    assert.ok(!meta.body.includes("private-tmdb-token"));
    assert.ok(
      !(
        await pool.query("SELECT encrypted FROM metadata_settings")
      ).rows[0].encrypted.includes("private-tmdb-token"),
    );
    assert.equal(
      (
        await req("PUT", "/api/settings/metadata", { tvmaze: false }, admin)
      ).json().tokenSet,
      true,
    );
    assert.equal(
      (
        await req(
          "PUT",
          "/api/settings/metadata",
          { tvmaze: true, tmdbToken: "" },
          admin,
        )
      ).json().tokenSet,
      false,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await pool.query("DELETE FROM spots WHERE message_id=ANY($1)", [ids]);
    await pool.query(
      "TRUNCATE user_download_settings,download_client_settings,metadata_settings",
    );
  }
}
