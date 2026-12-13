import { test } from "node:test";
import assert from "node:assert/strict";
import { MetadataLookup } from "../src/metadata.js";
test("metadata resolves TVDB/IMDb/TVmaze/TMDB with bounded same-origin requests and shared cache", async () => {
  const calls: { url: string; auth?: string }[] = [];
  const settings = { tvmaze: true, tmdbToken: "private-token" };
  const request: typeof fetch = async (url, options) => {
    calls.push({
      url: String(url),
      auth: (options?.headers as Record<string, string>)?.Authorization,
    });
    if (String(url).includes("/lookup/"))
      return new Response(null, {
        status: 301,
        headers: { Location: "https://api.tvmaze.com/shows/82" },
      });
    return Response.json(
      String(url).includes("themoviedb")
        ? {
            title: "Fixture Movie",
            original_title: "Original Film",
            release_date: "2020-02-01",
          }
        : { name: "Fixture Show" },
    );
  };
  const resolver = new MetadataLookup({ read: async () => settings }, request);
  assert.ok((await resolver.capabilities()).movie.includes("imdbid"));
  const query = { t: "tvsearch", tvdbid: "123" };
  const results = await Promise.all([
    resolver.resolve(query),
    resolver.resolve(query),
  ]);
  assert.deepEqual(results[0], { titles: ["Fixture Show"] });
  assert.equal(calls.length, 2);
  await resolver.resolve(query);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => !c.auth));
  assert.deepEqual(await resolver.resolve({ t: "movie", tmdbid: "42" }), {
    titles: ["Fixture Movie", "Original Film"],
    year: "2020",
  });
  assert.equal(calls.at(-1)?.auth, "Bearer private-token");
  await resolver.resolve({ t: "tvsearch", imdbid: "tt123" });
  assert.ok(calls.some((c) => c.url.includes("imdb=tt123")));
  await assert.rejects(resolver.resolve({ t: "search", tvdbid: "123" }));
  assert.deepEqual(
    await resolver.resolve({
      t: "tvsearch",
      tvdbid: "123",
      imdbid: "tt123",
      tvmazeid: "169",
      rid: "18164",
    }),
    { titles: ["Fixture Show"] },
  );
  settings.tmdbToken = "";
  assert.deepEqual((await resolver.capabilities()).movie, []);
  await assert.rejects(resolver.resolve({ t: "movie", tmdbid: "42" }));
});
test("metadata misses stay empty and failures never fall back to an unfiltered search", async () => {
  const settings = { read: async () => ({ tvmaze: true }) };
  const missing = new MetadataLookup(
    settings,
    async () => new Response(null, { status: 404 }),
  );
  assert.equal(await missing.resolve({ t: "tvsearch", tvmazeid: "1" }), null);
  for (const reply of [
    () =>
      new Response(null, {
        status: 301,
        headers: { Location: "https://foreign.invalid/leak" },
      }),
    () => new Response("secret-token", { status: 401 }),
    () => new Response("x".repeat(1024 * 1024 + 1)),
    () => Response.json({}),
  ]) {
    let calls = 0;
    const resolver = new MetadataLookup(settings, async () => {
      calls++;
      return reply();
    });
    await assert.rejects(
      resolver.resolve({ t: "tvsearch", tvmazeid: "1" }),
      (e) => e instanceof Error && !e.message.includes("secret-token"),
    );
    assert.equal(calls, 1);
  }
});
test("TMDB IMDb lookup selects the correct media family and original title", async () => {
  let url = "";
  const resolver = new MetadataLookup(
    { read: async () => ({ tvmaze: false, tmdbToken: "token" }) },
    async (input) => {
      url = String(input);
      return Response.json({
        movie_results: [
          {
            title: "Movie",
            original_title: "Film",
            release_date: "2001-01-01",
          },
        ],
        tv_results: [{ name: "Series", original_name: "Original Series" }],
      });
    },
  );
  assert.deepEqual(await resolver.resolve({ t: "movie", imdbid: "12345" }), {
    titles: ["Movie", "Film"],
    year: "2001",
  });
  assert.ok(url.endsWith("/find/tt12345?external_source=imdb_id"));
  assert.deepEqual(await resolver.resolve({ t: "tvsearch", tvdbid: "42" }), {
    titles: ["Series", "Original Series"],
  });
});

test("multiple client IDs use priority and fall back only on not-found", async () => {
  const paths: string[] = [];
  const resolver = new MetadataLookup(
    { read: async () => ({ tvmaze: true, tmdbToken: "token" }) },
    async (url) => {
      paths.push(String(url));
      if (String(url).includes("thetvdb=") || String(url).endsWith("/movie/42"))
        return new Response(null, { status: 404 });
      return Response.json(
        String(url).includes("/find/")
          ? { movie_results: [{ title: "Fixture Movie" }] }
          : { name: "Fixture Series" },
      );
    },
  );
  assert.deepEqual(
    await resolver.resolve({
      t: "tvsearch",
      tvdbid: "1",
      tvmazeid: "2",
      imdbid: "tt3",
      rid: "4",
    }),
    { titles: ["Fixture Series"] },
  );
  assert.equal(paths.length, 2);
  assert.ok(paths[0]!.includes("thetvdb=1"));
  assert.ok(paths[1]!.endsWith("/shows/2"));
  assert.deepEqual(
    await resolver.resolve({ t: "movie", tmdbid: "42", imdbid: "123" }),
    { titles: ["Fixture Movie"] },
  );
  assert.ok(paths.at(-1)!.includes("find/tt123"));
});
