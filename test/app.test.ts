import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";
import { webConfigSchema } from "../src/config.js";
import type { SpotRepository, SpotQuery } from "../src/types.js";

const config = webConfigSchema.parse({
  DATABASE_URL: "postgres://unused/test",
  ADMIN_PASSWORD: "a-test-password-long-enough",
  SESSION_SECRET: "a-test-secret-that-is-at-least-32-characters",
});
let lastQuery: SpotQuery | undefined;
const repository: SpotRepository = {
  async retrievalSince(fallback) {
    return fallback;
  },
  async setRetrievalSince() {},
  async health() {},
  async get() {
    return null;
  },
  async states() {
    return [];
  },
  async list(query) {
    lastQuery = query;
    return { items: [], total: 0, ...query };
  },
};
test("session authentication, query validation, not-found and logout contracts", async () => {
  const app = await buildApp(repository, config);
  try {
    assert.equal((await app.inject("/api/spots")).statusCode, 401);
    assert.equal((await app.inject("/healthz")).statusCode, 200);
    const denied = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: "wrong" },
    });
    assert.equal(denied.statusCode, 401);
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: config.ADMIN_PASSWORD },
    });
    assert.equal(login.statusCode, 200);
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    assert.ok(cookie.startsWith("swebnext="));
    const response = await app.inject({
      url: "/api/spots?q=film&category=0&limit=10&offset=20",
      headers: { cookie },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(lastQuery, {
      q: "film",
      category: 0,
      limit: 10,
      offset: 20,
    });
    assert.equal(response.headers["cache-control"], "no-store");
    for (const query of [
      "sort=drop table spots",
      "direction=sideways",
      "userId=2",
      "from=2025-02-30",
      "from=2025-02-02&until=2025-01-01",
      "minSize=10&maxSize=1",
      "maxSize=9223372036854775808",
      "minComments=-1",
      "state=admin",
      "limit=101",
      "offset=-1",
      "category=4",
      "unknown=true",
      "category=abc",
      "q=",
    ]) {
      assert.equal(
        (await app.inject({ url: `/api/spots?${query}`, headers: { cookie } }))
          .statusCode,
        400,
        query,
      );
    }
    assert.equal(
      (
        await app.inject({
          url: "/api/spots/missing%40spot.net",
          headers: { cookie },
        })
      ).statusCode,
      404,
    );
    assert.deepEqual(
      (await app.inject({ url: "/api/retrieval", headers: { cookie } })).json(),
      { states: [] },
    );
    const logout = await app.inject({
      method: "POST",
      url: "/api/logout",
      headers: { cookie },
    });
    assert.equal(logout.statusCode, 204);
    assert.equal(logout.cookies[0]?.value, "");
  } finally {
    await app.close();
  }
});
test("foreign origins, forged sessions, login rate limits and database failure", async () => {
  const app = await buildApp(
    {
      ...repository,
      async health() {
        throw new Error("private database details");
      },
    },
    config,
  );
  try {
    assert.equal((await app.inject("/healthz")).statusCode, 503);
    assert.equal(
      (
        await app.inject({
          url: "/api/spots",
          headers: { cookie: "swebnext=forged" },
        })
      ).statusCode,
      401,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/session",
          headers: { origin: "https://foreign.example" },
          payload: {},
        })
      ).statusCode,
      403,
    );
    let code = 0;
    for (let i = 0; i < 6; i++)
      code = (
        await app.inject({
          method: "POST",
          url: "/api/session",
          payload: { username: "admin", password: "wrong" },
        })
      ).statusCode;
    assert.equal(code, 429);
  } finally {
    await app.close();
  }
});

test("retrieval settings and category facets validate and require an owner session", async () => {
  let since = "";
  const app = await buildApp(
    {
      ...repository,
      async retrievalSince() {
        return since;
      },
      async setRetrievalSince(value) {
        since = value;
      },
    },
    config,
  );
  try {
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/retrieval",
          payload: { since: "2024-01-01" },
        })
      ).statusCode,
      401,
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: config.ADMIN_PASSWORD },
    });
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    for (const value of ["2024-01-01", ""]) {
      const result = await app.inject({
        method: "PUT",
        url: "/api/settings/retrieval",
        headers: { cookie },
        payload: { since: value },
      });
      assert.equal(result.statusCode, 200);
      assert.equal(
        (
          await app.inject({
            url: "/api/settings/retrieval",
            headers: { cookie },
          })
        ).json().since,
        value,
      );
    }
    for (const payload of [
      { since: "2025-02-29" },
      { since: "2024-01-01", unexpected: true },
      {},
    ])
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/api/settings/retrieval",
            headers: { cookie },
            payload,
          })
        ).statusCode,
        400,
      );
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/retrieval",
          headers: { cookie, origin: "https://foreign.example" },
          payload: { since: "2024-01-01" },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/spots?category=0&subcategories=z0,a4",
          headers: { cookie },
        })
      ).statusCode,
      200,
    );
    assert.deepEqual(lastQuery?.subcategories, ["z0", "a4"]);
    for (const suffix of [
      "subcategories=z0",
      "category=0&subcategories=a999",
      "category=0&subcategories=z0,invalid",
    ])
      assert.equal(
        (await app.inject({ url: `/api/spots?${suffix}`, headers: { cookie } }))
          .statusCode,
        400,
      );
  } finally {
    await app.close();
  }
});

test("NNTP settings require owner authentication and reject command injection", async () => {
  const settings = {
    host: "news.example",
    port: 563,
    tls: true,
    username: "user",
    group: "free.pt",
    commentGroup: "free.usenet",
    binaryGroup: "alt.binaries.ftd",
    reportGroup: "free.willey",
    passwordSet: true,
  };
  let saved = 0;
  const app = await buildApp(repository, config, undefined, false, undefined, {
    async publicSettings() {
      return settings;
    },
    async save() {
      saved++;
    },
  });
  try {
    assert.equal((await app.inject("/api/settings/nntp")).statusCode, 401);
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/nntp",
          payload: {},
        })
      ).statusCode,
      401,
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: config.ADMIN_PASSWORD },
    });
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    const { passwordSet, ...input } = settings;
    for (const payload of [
      { ...input, host: "news.example\r\nQUIT" },
      { ...input, port: 0 },
      { ...input, password: "secret\nQUIT" },
      { ...input, unexpected: true },
    ])
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/api/settings/nntp",
            headers: { cookie },
            payload,
          })
        ).statusCode,
        400,
      );
    const response = await app.inject({
      method: "PUT",
      url: "/api/settings/nntp",
      headers: { cookie },
      payload: { ...input, password: "new-secret" },
    });
    assert.equal(response.statusCode, 200);
    assert.ok(!("password" in response.json()));
    assert.equal(saved, 1);
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/nntp",
          headers: { cookie, origin: "https://foreign.example" },
          payload: input,
        })
      ).statusCode,
      403,
    );
  } finally {
    await app.close();
  }
});

test("cache settings validate connection budgets and owner-only updates", async () => {
  let saved = {
    enabled: true,
    maxSizeMiB: 1024,
    pauseSeconds: 60,
    frequencySeconds: 60,
    connections: 1,
    retrievalConnections: 2,
    batchSize: 25,
  };
  const app = await buildApp(
    repository,
    config,
    undefined,
    false,
    undefined,
    undefined,
    {
      async get() {
        return saved;
      },
      async save(value) {
        saved = value;
      },
    },
  );
  try {
    assert.equal((await app.inject("/api/settings/cache")).statusCode, 401);
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/cache",
          payload: saved,
        })
      ).statusCode,
      401,
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: config.ADMIN_PASSWORD },
    });
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    for (const values of [
      { connections: 501 },
      { connections: 0 },
      { retrievalConnections: 0 },
      { retrievalConnections: 501 },
      { pauseSeconds: -1 },
      { frequencySeconds: 0 },
      { batchSize: 501 },
      { enabled: "false" },
      { unknown: true },
    ])
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/api/settings/cache",
            headers: { cookie },
            payload: { ...saved, ...values },
          })
        ).statusCode,
        400,
      );
    const wanted = {
      enabled: false,
      maxSizeMiB: 1024,
      pauseSeconds: 0,
      frequencySeconds: 15,
      connections: 40,
      retrievalConnections: 3,
      batchSize: 100,
    };
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/cache",
          headers: { cookie },
          payload: wanted,
        })
      ).statusCode,
      200,
    );
    assert.deepEqual(
      (
        await app.inject({ url: "/api/settings/cache", headers: { cookie } })
      ).json(),
      wanted,
    );
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/cache",
          headers: { cookie, origin: "https://foreign.example" },
          payload: wanted,
        })
      ).statusCode,
      403,
    );
  } finally {
    await app.close();
  }
});

test("poster covers require a session and never retrieve missing images from NNTP", async () => {
  const image = { data: Buffer.from("cached-image"), contentType: "image/png" };
  let cached: typeof image | null = image;
  const spot = {
    messageId: "poster@test",
    title: "Poster",
    poster: "Alice",
    category: 0,
    subcategories: [],
    tag: "",
    size: "1",
    postedAt: "2026-01-01T00:00:00Z",
    verification: "signature" as const,
  };
  const forbidden = async (): Promise<never> => {
    throw new Error("Foreground content retrieval must not run");
  };
  const app = await buildApp(
    {
      ...repository,
      async get(id) {
        return id === spot.messageId ? spot : null;
      },
    },
    config,
    undefined,
    false,
    {
      details: forbidden,
      image: forbidden,
      comments: forbidden,
      close() {},
      async cachedImage() {
        return cached;
      },
    },
  );
  try {
    assert.equal(
      (await app.inject("/api/spots/poster%40test/thumbnail")).statusCode,
      401,
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "admin", password: config.ADMIN_PASSWORD },
    });
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    const response = await app.inject({
      url: "/api/spots/poster%40test/thumbnail",
      headers: { cookie },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "image/png");
    assert.equal(response.body, "cached-image");
    assert.equal(response.headers["cache-control"], "private, max-age=300");
    cached = null;
    const miss = await app.inject({
      url: "/api/spots/poster%40test/thumbnail",
      headers: { cookie },
    });
    assert.equal(miss.statusCode, 404);
    assert.equal(miss.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});
