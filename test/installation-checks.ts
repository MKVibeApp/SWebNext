import { SpamReports } from "../src/spam-reports.js";
import { SpotPublications } from "../src/spot-publication.js";
import { PostingService } from "../src/posting.js";
import { fakePostingDelivery } from "./posting-checks.js";
import { DownloadClient } from "../src/download-client.js";
import { MetadataSettings } from "../src/metadata.js";
import { nzbXml } from "./nzb-fixtures.js";
import { checkMultipleUsers } from "./multi-user-checks.js";
import { resetAdminPassword } from "../src/admin-password.js";
import assert from "node:assert/strict";
import type pg from "pg";
import { Installation } from "../src/installation.js";
import { PostgresRepository } from "../src/database.js";
import { buildApp } from "../src/app.js";
import { webConfigSchema, workerConfigSchema } from "../src/config.js";
import { NntpSettingsStore } from "../src/nntp-settings.js";
import { ApiKeys } from "../src/api-keys.js";
import { NewznabSearch } from "../src/newznab.js";
export async function checkInstallation(pool: pg.Pool, url: string) {
  await pool.query(
    "TRUNCATE owner_account,installation_secrets,posting_server_key,general_settings,nntp_settings,retrieval_settings,cache_settings CASCADE",
  );
  const install = new Installation(pool);
  const secrets = await Promise.all([
    install.secret(),
    new Installation(pool).secret(),
  ]);
  assert.equal(secrets[0], secrets[1]);
  const config = webConfigSchema.parse({
    DATABASE_URL: url,
    ADMIN_PASSWORD: "unused-test-password",
    SESSION_SECRET: secrets[0],
  });
  const nntp = new NntpSettingsStore(
    pool,
    workerConfigSchema.parse({ DATABASE_URL: url }),
    secrets[0]!,
  );
  const content = {
    async details() {
      throw new Error("unused");
    },
    async image() {
      return null;
    },
    async comments() {
      return { items: [], total: 0, nextOffset: null, indexed: true };
    },
    async nzb(id: string) {
      if (id === "history-failed@test")
        throw new Error("Fixture NZB retrieval failure");
      return Buffer.from(
        id === "download-bad@test"
          ? "<nzb/>"
          : nzbXml.replace("file-segment@spot.net", id),
      );
    },
    close() {},
  };
  const app = await buildApp(
    new PostgresRepository(pool),
    config,
    undefined,
    false,
    content,
    nntp,
    undefined,
    {
      keys: new ApiKeys(pool),
      repository: new NewznabSearch(pool),
      recordDownload: (userId, id) =>
        new PostgresRepository(pool).setSpotState(userId, id, {
          downloaded: true,
        }),
      content,
      resolvePublicUrl: async () => (await install.general()).publicUrl,
    },
    install,
    new DownloadClient(pool, secrets[0]!),
    new MetadataSettings(pool, secrets[0]!),
    new PostingService(pool, secrets[0]!, fakePostingDelivery()),
    new SpotPublications(
      pool,
      new PostingService(pool, secrets[0]!, async () => {}),
      async () => ({ spot: "free.pt", binary: "alt.binaries.ftd" }),
      async () => {
        throw new Error("Unexpected real publication in route tests");
      },
    ),
    new SpamReports(
      pool,
      new PostingService(pool, secrets[0]!, async () => {}),
      async () => "free.willey",
      async () => {
        throw new Error("Unexpected NNTP report");
      },
    ),
  );
  try {
    assert.deepEqual((await app.inject("/api/setup")).json(), {
      required: true,
    });
    assert.equal((await app.inject("/api/settings/general")).statusCode, 401);
    const payload = {
      username: "owner",
      language: "nl",
      password: "test-only-owner-password",
      publicUrl: "",
      nntp: {
        host: "news.example.com",
        port: 563,
        tls: true,
        username: "nntp-user",
        password: "nntp-secret",
        group: "free.pt",
        commentGroup: "free.usenet",
      },
    };
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/setup",
          payload: { ...payload, password: "short" },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/setup",
          headers: { origin: "https://evil.example" },
          payload,
        })
      ).statusCode,
      403,
    );
    const results = await Promise.all([
      app.inject({ method: "POST", url: "/api/setup", payload }),
      app.inject({ method: "POST", url: "/api/setup", payload }),
    ]);
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409]);
    assert.deepEqual((await app.inject("/api/setup")).json(), {
      required: false,
    });
    const stored = (await pool.query("SELECT * FROM owner_account")).rows[0];
    assert.equal(stored.language, "nl");
    assert.notEqual(stored.password_hash, payload.password);
    assert.ok(!stored.password_hash.includes(payload.password));
    const fresh = new Installation(pool);
    assert.ok(await fresh.authenticate("owner", payload.password));
    assert.equal(await fresh.authenticate("wrong", payload.password), null);
    assert.equal(await fresh.authenticate("owner", "wrong"), null);
    const connection = await nntp.effective();
    assert.equal(connection.NNTP_PASSWORD, "nntp-secret");
    assert.ok(
      !JSON.stringify(
        (await pool.query("SELECT * FROM nntp_settings")).rows,
      ).includes("nntp-secret"),
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "owner", password: payload.password },
    });
    assert.equal(login.statusCode, 200);
    const cookie = login.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    const general = {
      ...(await fresh.general()),
      publicUrl: "https://index.example.com",
      initialArticles: 7000,
      retrievalIntervalSeconds: 42,
      retrievalBatchSize: 200,
    };
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/general",
          headers: { cookie },
          payload: general,
        })
      ).statusCode,
      200,
    );
    assert.deepEqual(await fresh.general(), general);
    assert.match(
      (await app.inject("/api?t=caps")).body,
      /https:\/\/index.example.com/,
    );
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/general",
          headers: { cookie },
          payload: { ...general, publicUrl: "https://user:secret@example.com" },
        })
      ).statusCode,
      400,
    );
    await app.inject({
      method: "PUT",
      url: "/api/settings/theme",
      headers: { cookie },
      payload: { theme: "dark" },
    });
    assert.equal((await fresh.account())!.theme, "dark");
    assert.equal((await fresh.general()).initialArticles, 7000);
    const secureLogin = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "owner", password: payload.password },
    });
    assert.ok(secureLogin.cookies[0]!.secure);
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/account",
          headers: { cookie },
          payload: {
            username: "new-owner",
            currentPassword: "incorrect",
            password: "new-test-only-password",
          },
        })
      ).statusCode,
      401,
    );
    assert.equal(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/account",
          headers: { cookie },
          payload: {
            username: "new-owner",
            currentPassword: payload.password,
            password: "new-test-only-password",
          },
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (await app.inject({ url: "/api/session", headers: { cookie } }))
        .statusCode,
      401,
    );
    assert.ok(await fresh.authenticate("new-owner", "new-test-only-password"));
    assert.equal(await fresh.authenticate("owner", payload.password), null);
    const beforeReset = await fresh.account();
    await assert.rejects(resetAdminPassword(pool, "short"));
    assert.deepEqual(await fresh.account(), beforeReset);
    const resetLogin = await app.inject({
      method: "POST",
      url: "/api/session",
      payload: { username: "new-owner", password: "new-test-only-password" },
    });
    const resetCookie = resetLogin.cookies
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join("; ");
    const settingsBefore = await fresh.general();
    assert.equal(
      await resetAdminPassword(pool, "replacement-test-password"),
      "new-owner",
    );
    assert.equal(
      await fresh.authenticate("new-owner", "new-test-only-password"),
      null,
    );
    assert.ok(
      await fresh.authenticate("new-owner", "replacement-test-password"),
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/session",
          headers: { cookie: resetCookie },
        })
      ).statusCode,
      401,
    );
    assert.deepEqual(await fresh.general(), settingsBefore);
    assert.equal((await nntp.effective()).NNTP_PASSWORD, "nntp-secret");
    const { passwordSet, ...publicNntp } = await nntp.publicSettings();
    await nntp.save({ ...publicNntp, tls: false, starttls: true, port: 119 });
    assert.equal(
      (
        await new NntpSettingsStore(
          pool,
          workerConfigSchema.parse({ DATABASE_URL: url }),
          secrets[0]!,
        ).effective()
      ).NNTP_STARTTLS,
      true,
    );
    assert.equal((await nntp.effective()).NNTP_TLS, false);
    assert.equal((await nntp.effective()).NNTP_PASSWORD, "nntp-secret");
    await checkMultipleUsers(app, pool);
    await checkOidcLinks(install);
    await pool.query("DELETE FROM owner_account");
    await assert.rejects(
      resetAdminPassword(pool, "replacement-test-password"),
      /No administrator exists/,
    );
  } finally {
    await app.close();
    await pool.query(
      "TRUNCATE owner_account,installation_secrets,posting_server_key,general_settings,nntp_settings,retrieval_settings,cache_settings CASCADE",
    );
  }
}

async function checkOidcLinks(install: Installation) {
  const issuer = "https://auth.example/application/o/swebnext/";
  const create = (username: string) =>
    install.createUser({
      username,
      password: "temporary-test-password",
      role: "user",
      enabled: true,
    });
  const { id: firstId, ...first } = await create("SSO first");
  const { id: secondId, ...second } = await create("SSO second");
  const subject = "CaseSensitive123";
  await install.updateUser(firstId, { ...first, oidcSubject: subject }, issuer);
  const linked = await install.oidcAccount(issuer, subject);
  assert.equal(linked?.id, firstId);
  assert.equal(
    (await install.users(issuer)).find((u) => u.id === firstId)?.oidcSubject,
    subject,
  );
  assert.equal(await install.oidcAccount(issuer, subject.toLowerCase()), null);
  assert.equal(await install.oidcAccount(issuer + "other", subject), null);
  await assert.rejects(
    install.updateUser(secondId, { ...second, oidcSubject: subject }, issuer),
    /already linked/,
  );
  assert.equal((await install.account(secondId))?.version, 1);
  await install.updateUser(firstId, { ...first, enabled: false }, issuer);
  assert.equal(await install.oidcAccount(issuer, subject), null);
  await install.updateUser(firstId, { ...first, oidcSubject: null }, issuer);
  assert.equal(await install.oidcAccount(issuer, subject), null);
  assert.ok((await install.account(firstId))!.version > linked!.version);
}
