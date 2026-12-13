import { checkParity } from "./parity-checks.js";
import { checkIncoming } from "./incoming-checks.js";
import { checkCentralModeration } from "./central-checks.js";
import { checkPublications } from "./publication-checks.js";
import { checkPosting } from "./posting-checks.js";
import { checkDownloadHistory } from "./history-checks.js";
import { checkManagement } from "./management-checks.js";
import { checkDownloadSettings } from "./download-settings-checks.js";
import { checkLibrary } from "./library-checks.js";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { Installation } from "../src/installation.js";
export async function checkMultipleUsers(app: FastifyInstance, pool: pg.Pool) {
  const store = new Installation(pool);
  let ip = 30;
  async function login(username: string, password: string) {
    const r = await app.inject({
      method: "POST",
      url: "/api/session",
      remoteAddress: `127.0.0.${ip++}`,
      payload: { username, password },
    });
    assert.equal(r.statusCode, 200);
    return r.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
  }
  const admin = await login("new-owner", "replacement-test-password");
  const created = await app.inject({
    method: "POST",
    url: "/api/settings/users",
    headers: { cookie: admin },
    payload: {
      username: "Alice",
      password: "alice-test-password",
      role: "user",
      enabled: true,
    },
  });
  assert.equal(created.statusCode, 201);
  const alice = created.json();
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/settings/users",
        headers: { cookie: admin },
        payload: {
          username: "alice",
          password: "alice-test-password",
          role: "user",
          enabled: true,
        },
      })
    ).statusCode,
    409,
  );
  const user = await login("ALICE", "alice-test-password");
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/language",
        headers: { cookie: user },
      })
    ).json().language,
    null,
  );
  for (const language of ["en", "nl", "fr", "de"]) {
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/language",
          headers: { cookie: user },
          payload: { language },
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (
        await app.inject({ url: "/api/session", headers: { cookie: user } })
      ).json().language,
      language,
    );
  }
  assert.equal(
    (await new Installation(pool).account(alice.id))?.language,
    "de",
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/language",
        headers: { cookie: admin },
      })
    ).json().language,
    "nl",
  );
  for (const payload of [
    { language: "es" },
    { language: "fr", id: 1 },
    { language: null },
  ]) {
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/language",
          headers: { cookie: user },
          payload,
        })
      ).statusCode,
      400,
    );
  }
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/language",
        payload: { language: "en" },
      })
    ).statusCode,
    401,
  );
  const languageSession = await login("Alice", "alice-test-password");
  assert.equal(
    (
      await app.inject({
        url: "/api/session",
        headers: { cookie: languageSession },
      })
    ).json().language,
    "de",
  );
  await checkLibrary(app, pool, admin, user, alice.id);
  await checkDownloadSettings(app, pool, admin, user, alice.id);
  await checkManagement(app, pool, admin, user, alice.id);
  await checkPosting(app, pool, admin, user, alice.id);
  await checkPublications(app, pool, user, admin, alice.id);
  await checkCentralModeration(app, pool, user, admin, alice.id);
  await checkIncoming(app, pool, user, admin, alice.id);
  await checkParity(app, pool, user, admin, alice.id);
  await checkDownloadHistory(app, pool, admin, user, alice.id);
  assert.equal(
    (
      await app.inject({ url: "/api/session", headers: { cookie: user } })
    ).json().role,
    "user",
  );
  assert.equal(
    (await app.inject({ url: "/api/spots", headers: { cookie: user } }))
      .statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/library",
        headers: { cookie: user },
      })
    ).json().view,
    "list",
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/library",
        headers: { cookie: user },
        payload: { view: "posters" },
      })
    ).statusCode,
    204,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/library",
        headers: { cookie: user },
      })
    ).json().view,
    "posters",
  );
  assert.equal(await new Installation(pool).libraryView(alice.id), "posters");
  const newSession = await login("Alice", "alice-test-password");
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/library",
        headers: { cookie: newSession },
      })
    ).json().view,
    "posters",
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/library",
        headers: { cookie: admin },
      })
    ).json().view,
    "list",
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/library",
        headers: { cookie: user },
        payload: { view: "posters", userId: 1 },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/library",
        headers: { cookie: user },
        payload: { view: "unknown" },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({ url: "/api/settings/library" })).statusCode,
    401,
  );
  for (const route of [
    "general",
    "nntp",
    "cache",
    "retrieval",
    "users",
    "download-client",
  ]) {
    assert.equal(
      (
        await app.inject({
          url: "/api/settings/" + route,
          headers: { cookie: user },
        })
      ).statusCode,
      403,
    );
    if (route !== "users")
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/api/settings/" + route,
            headers: { cookie: user },
            payload: {},
          })
        ).statusCode,
        403,
      );
  }
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/settings/users",
        headers: { cookie: user },
        payload: {},
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/users/1",
        headers: { cookie: user },
        payload: {},
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/account",
        headers: { cookie: user },
        payload: {
          username: "Alice",
          currentPassword: "alice-test-password",
          role: "admin",
        },
      })
    ).statusCode,
    400,
  );
  const list = (
    await app.inject({ url: "/api/settings/users", headers: { cookie: admin } })
  ).json();
  assert.ok(!JSON.stringify(list).includes("password"));
  const adminTheme = (await store.account())!.theme;
  await app.inject({
    method: "PUT",
    url: "/api/settings/theme",
    headers: { cookie: user },
    payload: { theme: "light" },
  });
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/theme",
        headers: { cookie: user },
      })
    ).json().theme,
    "light",
  );
  assert.equal((await store.account())!.theme, adminTheme);
  const key = (
    await app.inject({
      method: "POST",
      url: "/api/settings/api-keys",
      headers: { cookie: user },
      payload: { name: "Alice client" },
    })
  ).json();
  const adminKey = (
    await app.inject({
      method: "POST",
      url: "/api/settings/api-keys",
      headers: { cookie: admin },
      payload: { name: "Admin client" },
    })
  ).json();
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/api-keys",
        headers: { cookie: user },
      })
    ).json().items.length,
    1,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/api-keys",
        headers: { cookie: admin },
      })
    ).json().items.length,
    1,
  );
  assert.equal(
    (
      await app.inject({
        method: "DELETE",
        url: "/api/settings/api-keys/" + adminKey.id,
        headers: { cookie: user },
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        method: "DELETE",
        url: "/api/settings/api-keys/" + key.id,
        headers: { cookie: admin },
      })
    ).statusCode,
    404,
  );
  assert.match(
    (await app.inject("/api?t=search&apikey=" + key.key)).body,
    /<rss/,
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/users/" + alice.id,
        headers: { cookie: admin },
        payload: { username: "Alice", role: "user", enabled: false },
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/session", headers: { cookie: user } }))
      .statusCode,
    401,
  );
  assert.equal(await store.authenticate("Alice", "alice-test-password"), null);
  assert.match(
    (await app.inject("/api?t=search&apikey=" + key.key)).body,
    /code="100"/,
  );
  assert.equal(
    (
      await pool.query("SELECT count(*) FROM api_keys WHERE user_id=$1", [
        alice.id,
      ])
    ).rows[0].count,
    "0",
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/users/" + alice.id,
        headers: { cookie: admin },
        payload: {
          username: "Alice",
          role: "user",
          enabled: true,
          password: "replacement-alice-password",
        },
      })
    ).statusCode,
    200,
  );
  const again = await login("Alice", "replacement-alice-password");
  assert.equal(await store.authenticate("Alice", "alice-test-password"), null);
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/account",
        headers: { cookie: again },
        payload: {
          username: "Alice renamed",
          currentPassword: "replacement-alice-password",
          password: "self-changed-alice-password",
        },
      })
    ).statusCode,
    204,
  );
  assert.ok(
    await store.authenticate("Alice renamed", "self-changed-alice-password"),
  );
  assert.ok(await store.authenticate("new-owner", "replacement-test-password"));
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings/users/1",
        headers: { cookie: admin },
        payload: { username: "new-owner", role: "user", enabled: true },
      })
    ).statusCode,
    409,
  );
  const second = await store.createUser({
    username: "Second admin",
    password: "second-admin-password",
    role: "admin",
    enabled: true,
  });
  const race = await Promise.allSettled([
    store.updateUser(1, { username: "new-owner", role: "user", enabled: true }),
    store.updateUser(second.id, {
      username: "Second admin",
      role: "user",
      enabled: true,
    }),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) FROM owner_account WHERE role='admin' AND enabled",
      )
    ).rows[0].count,
    "1",
  );
}
