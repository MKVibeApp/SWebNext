import { test } from "node:test";
import assert from "node:assert/strict";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { buildApp } from "../src/app.js";
import { webConfigSchema } from "../src/config.js";
import type {
  NewznabQuery,
  NewznabServices,
  NewznabSpot,
} from "../src/newznab.js";
import type { SpotRepository } from "../src/types.js";
const config = webConfigSchema.parse({
  DATABASE_URL: "postgres://unused/test",
  ADMIN_PASSWORD: "test-password-long-enough",
  SESSION_SECRET: "test-secret-at-least-thirty-two-characters",
});
const item: NewznabSpot = {
  messageId: "fixture@spot.net",
  title: 'Show & <test> "quoted" S01E02',
  poster: "Tester",
  category: 0,
  subcategories: ["z1", "a9"],
  tag: "",
  size: "9007199254740993",
  postedAt: "2026-01-01T00:00:00.000Z",
  verification: "signature",
  newznabCategory: 5040,
};
const repository: SpotRepository = {
  async health() {},
  async get() {
    return item;
  },
  async list(q) {
    return { items: [item], total: 1, ...q };
  },
  async states() {
    return [];
  },
  async retrievalSince() {
    return "";
  },
  async setRetrievalSince() {},
};
test("Newznab caps, key authentication, safe RSS, errors, downloads and revocation", async () => {
  const key = "a".repeat(64);
  let valid = true;
  let lastQuery: NewznabQuery | undefined;
  let downloaded = false;
  const services: NewznabServices = {
    publicUrl: "https://indexer.example",
    keys: {
      async list() {
        return [
          { id: 1, name: "test", prefix: key.slice(0, 8), createdAt: "now" },
        ];
      },
      async create(name) {
        valid = true;
        return { id: 1, name, prefix: key.slice(0, 8), createdAt: "now", key };
      },
      async revoke() {
        valid = false;
        return true;
      },
      async authenticate(value) {
        return valid && value === key;
      },
    },
    repository: {
      async search(query) {
        lastQuery = query;
        return { items: [item], total: 123 };
      },
      async get(id) {
        return id === item.messageId ? item : null;
      },
    },
    content: {
      async details() {
        throw Error("unused");
      },
      async image() {
        return null;
      },
      async comments() {
        return { items: [], total: 0, nextOffset: null, indexed: true };
      },
      async nzb() {
        downloaded = true;
        return Buffer.from("<nzb/>");
      },
      close() {},
    },
  };
  const app = await buildApp(
    repository,
    config,
    undefined,
    false,
    services.content,
    undefined,
    undefined,
    services,
  );
  const xml = new XMLParser({ ignoreAttributes: false });
  try {
    const caps = await app.inject("/api?t=caps");
    assert.equal(caps.statusCode, 200);
    assert.equal(SyntaxValidator.validate(caps.body), true);
    assert.equal(
      xml.parse(caps.body).caps.searching["movie-search"]["@_supportedParams"],
      "q",
    );
    assert.equal(
      xml.parse((await app.inject("/api?t=search")).body).error["@_code"],
      "100",
    );
    const response = await app.inject(
      `/api/?t=tvsearch&apikey=${key}&q=Show&season=1&ep=2&offset=50&limit=50&cat=5000,5040`,
    );
    assert.equal(response.statusCode, 200);
    assert.equal(SyntaxValidator.validate(response.body), true);
    assert.equal(lastQuery?.season, "1");
    const feed = xml.parse(response.body).rss.channel;
    assert.equal(feed["newznab:response"]["@_total"], "123");
    assert.equal(feed["newznab:response"]["@_offset"], "50");
    assert.equal(feed.item.title, item.title);
    assert.equal(feed.item.enclosure["@_length"], item.size);
    const link = new URL(feed.item.enclosure["@_url"]);
    assert.equal(link.origin, "https://indexer.example");
    assert.equal(link.searchParams.get("apikey"), key);
    assert.equal(link.searchParams.get("id"), item.messageId);
    const get = await app.inject({
      url: "/api?t=get&id=fixture%40spot.net",
      headers: { "x-api-key": key },
    });
    assert.equal(get.headers["content-type"], "application/x-nzb");
    assert.ok(downloaded);
    assert.ok(get.headers["content-disposition"]?.includes(".nzb"));
    for (const [query, code] of [
      ["t=get", "200"],
      ["t=get&id=absent%40spot.net", "300"],
      ["t=movie&imdbid=123", "203"],
      ["t=nfo", "203"],
      ["t=search&limit=101", "201"],
      ["t=search&cat=bad", "201"],
      ["t=search&season=1", "201"],
      ["t=search&o=json", "201"],
    ])
      assert.equal(
        xml.parse((await app.inject(`/api?${query}&apikey=${key}`)).body).error[
          "@_code"
        ],
        code,
        query,
      );
    assert.equal(
      (
        await app.inject({
          url: "/api/settings/api-keys",
          headers: { "x-api-key": key },
        })
      ).statusCode,
      401,
    );
    services.metadata = {
      async capabilities() {
        return { tv: ["tvdbid", "imdbid"], movie: ["imdbid", "tmdbid"] };
      },
      async resolve(q) {
        return q.imdbid === "999"
          ? null
          : { titles: ["Resolved title"], year: "2020" };
      },
    };
    const extendedCaps = xml.parse((await app.inject("/api?t=caps")).body).caps
      .searching;
    assert.match(extendedCaps["movie-search"]["@_supportedParams"], /imdbid/);
    await app.inject(`/api?t=movie&imdbid=123&apikey=${key}`);
    assert.deepEqual(lastQuery?.resolvedTitles, ["Resolved title"]);
    assert.equal(lastQuery?.year, "2020");
    const noMatch = await app.inject(`/api?t=movie&imdbid=999&apikey=${key}`);
    assert.equal(
      xml.parse(noMatch.body).rss.channel["newznab:response"]["@_total"],
      "0",
    );
    services.metadata.resolve = async () => {
      throw new Error("provider private details");
    };
    const failure = await app.inject(`/api?t=movie&imdbid=123&apikey=${key}`);
    assert.equal(failure.statusCode, 503);
    assert.ok(!failure.body.includes("private details"));
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: config.ADMIN_PASSWORD },
    });
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    assert.equal(
      xml.parse(
        (await app.inject({ url: "/api?t=search", headers: { cookie } })).body,
      ).error["@_code"],
      "100",
    );
    const created = await app.inject({
      method: "POST",
      url: "/api/settings/api-keys",
      headers: { cookie },
      payload: { name: "Sonarr" },
    });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().key, key);
    assert.ok(
      !(
        "key" in
        (
          await app.inject({
            url: "/api/settings/api-keys",
            headers: { cookie },
          })
        ).json().items[0]
      ),
    );
    assert.equal(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/settings/api-keys/1",
          headers: { cookie, origin: "https://foreign.example" },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/settings/api-keys/1",
          headers: { cookie },
        })
      ).statusCode,
      204,
    );
    assert.equal(
      xml.parse((await app.inject(`/api?t=search&apikey=${key}`)).body).error[
        "@_code"
      ],
      "100",
    );
  } finally {
    await app.close();
  }
});
