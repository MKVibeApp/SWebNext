import { checkList } from "./list-checks.js";
import { checkCacheStorage } from "./cache-storage-checks.js";
import { checkInstallation } from "./installation-checks.js";
import { ApiKeys } from "../src/api-keys.js";
import { NewznabSearch, type NewznabQuery } from "../src/newznab.js";
import { deflateRawSync } from "node:zlib";
import { PostConnections } from "../src/post-connections.js";
import {
  CacheSettingsStore,
  cacheSettingsSchema,
} from "../src/cache-settings.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPool,
  migrate,
  PostgresRepository,
  saveBatch,
} from "../src/database.js";
import { workerConfigSchema } from "../src/config.js";
import { retrieve } from "../src/retrieve.js";
import { signedOverview, fakeNntp } from "./fixtures.js";
import { warmCache } from "../src/cache-warmer.js";
import { NntpSettingsStore } from "../src/nntp-settings.js";
import { ContentService, ContentError } from "../src/content.js";
import {
  fixtureId,
  commentId,
  detailHeaders,
  commentArticle,
  binaryLines,
  png,
} from "./content-fixtures.js";
import type { Spot } from "../src/types.js";

const url = process.env.TEST_DATABASE_URL;
test(
  "PostgreSQL import, search, rollback, resume and NNTP disconnect recovery",
  { skip: !url },
  async () => {
    const pool = createPool(url!);
    try {
      // Only run against a dedicated test database. Never use DATABASE_URL here.
      const databaseName = (
        await pool.query<{ current_database: string }>(
          "SELECT current_database()",
        )
      ).rows[0]!.current_database;
      assert.ok(
        databaseName.endsWith("_test"),
        "TEST_DATABASE_URL must point to a database ending in _test",
      );
      await migrate(pool);
      await migrate(pool);
      await pool.query(
        "TRUNCATE spots, retrieval_state, retrieval_settings, nntp_settings, cache_settings, api_keys, comment_headers CASCADE",
      );
      await checkInstallation(pool, url!);
      await pool.query(
        "INSERT INTO owner_account(id,username,password_hash) VALUES(1,'fixture-owner','unused')",
      );
      await checkList(pool);
      const repository = new PostgresRepository(pool);
      const keyStore = new ApiKeys(pool);
      const generated = await keyStore.create("test client");
      assert.equal(await keyStore.authenticate(generated.key), true);
      assert.ok(!JSON.stringify(await keyStore.list()).includes(generated.key));
      assert.ok(
        !(
          await pool.query("SELECT key_hash FROM api_keys")
        ).rows[0].key_hash.includes(generated.key),
      );
      await keyStore.revoke(generated.id);
      assert.equal(await keyStore.authenticate(generated.key), false);

      const cacheSettings = new CacheSettingsStore(pool);
      assert.equal((await cacheSettings.get()).connections, 1);
      await checkCacheStorage(pool);
      const chosen = {
        enabled: true,
        maxSizeMiB: 1024,
        pauseSeconds: 0,
        frequencySeconds: 15,
        connections: 40,
        retrievalConnections: 3,
        batchSize: 100,
      };
      await cacheSettings.save(chosen);
      assert.deepEqual(await new CacheSettingsStore(pool).get(), chosen);
      assert.equal(
        cacheSettingsSchema.safeParse({ ...chosen, connections: 501 }).success,
        false,
      );
      assert.equal(
        cacheSettingsSchema.safeParse({ ...chosen, frequencySeconds: 0 })
          .success,
        false,
      );

      // Existing saved settings gain the foreground limit without changing cache choices.
      await pool.query(
        "UPDATE cache_settings SET data=data-'retrievalConnections'",
      );
      assert.equal((await cacheSettings.get()).retrievalConnections, 2);
      await cacheSettings.save({ ...chosen, retrievalConnections: 1 });
      const foregroundA = new PostConnections(url!, cacheSettings);
      const foregroundB = new PostConnections(url!, cacheSettings);
      const releaseA = await foregroundA.acquire();
      let acquiredB = false;
      const waiting = foregroundB.acquire().then((release) => {
        acquiredB = true;
        return release;
      });
      try {
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(
          acquiredB,
          false,
          "foreground services share a single configured connection budget",
        );
        await releaseA();
        const releaseB = await waiting;
        assert.equal(acquiredB, true);
        await releaseB();
      } finally {
        await releaseA();
        await foregroundA.close();
        await foregroundB.close();
      }
      const fallback = workerConfigSchema.parse({
        DATABASE_URL: url,
        NNTP_HOST: "old.example",
        NNTP_PASSWORD: "original-secret",
      });
      const store = new NntpSettingsStore(
        pool,
        fallback,
        "test-encryption-key",
      );
      assert.equal((await store.publicSettings()).passwordSet, true);
      assert.ok(!("password" in (await store.publicSettings())));
      await store.save({
        host: "new.example",
        port: 563,
        tls: true,
        username: "test",
        group: "free.pt",
        commentGroup: "free.usenet",
        binaryGroup: "alt.binaries.ftd",
        reportGroup: "free.willey",
      });
      assert.equal((await store.effective()).NNTP_PASSWORD, "original-secret");
      assert.equal((await store.effective()).NNTP_HOST, "new.example");
      const encrypted = (
        await pool.query("SELECT encrypted FROM nntp_settings")
      ).rows[0].encrypted;
      assert.ok(!encrypted.includes("original-secret"));
      assert.ok(!encrypted.includes("new.example"));
      await store.save({
        host: "new.example",
        port: 119,
        tls: false,
        username: "",
        password: "",
        group: "free.pt",
        commentGroup: "free.usenet",
        binaryGroup: "alt.binaries.ftd",
        reportGroup: "free.willey",
      });
      assert.equal((await store.publicSettings()).passwordSet, false);
      assert.equal((await store.effective()).NNTP_PASSWORD, "");
      await pool.query("TRUNCATE nntp_settings");

      const sample: Spot = {
        messageId: "sample@spot.net",
        title: "Independent film",
        poster: "Alice",
        category: 0,
        subcategories: ["a4"],
        tag: "test",
        size: "9007199254740993",
        postedAt: "2023-11-14T22:13:20.000Z",
        verification: "signature",
      };
      const client = await pool.connect();
      try {
        await saveBatch(client, "fixture", 1, [sample, sample]);
        assert.equal(
          (
            await repository.list({
              q: "film",
              category: 0,
              limit: 50,
              offset: 0,
            })
          ).total,
          1,
        );
        assert.equal(
          (await repository.get(sample.messageId))?.size,
          sample.size,
        );
        assert.equal(
          (await repository.list({ q: "' OR 1=1 --", limit: 50, offset: 0 }))
            .total,
          0,
        );
        assert.equal(
          (await repository.list({ category: 1, limit: 50, offset: 0 })).total,
          0,
        );
        assert.equal(
          (await repository.list({ limit: 50, offset: 100 })).total,
          1,
        );
        await assert.rejects(
          saveBatch(client, "fixture", 2, [
            { ...sample, messageId: "bad@spot.net", category: 9 },
          ]),
        );
        assert.equal((await repository.states())[0]!.lastArticle, "1");
        assert.equal(await repository.get("bad@spot.net"), null);
      } finally {
        client.release();
      }

      assert.equal(await repository.retrievalSince("2020-01-01"), "2020-01-01");
      await repository.setRetrievalSince("2023-01-01");
      assert.equal(await repository.retrievalSince(""), "2023-01-01");
      await repository.setRetrievalSince("");
      assert.equal(await repository.retrievalSince("2020-01-01"), "");
      assert.equal(
        (
          await repository.list({
            category: 0,
            subcategories: ["a4"],
            limit: 50,
            offset: 0,
          })
        ).total,
        1,
      );
      assert.equal(
        (
          await repository.list({
            category: 0,
            subcategories: ["a3"],
            limit: 50,
            offset: 0,
          })
        ).total,
        0,
      );

      const line = signedOverview({ article: 2 });
      const requested: string[] = [];
      let truncated = true;
      const server = await fakeNntp((command, socket) => {
        if (command === "GROUP free.pt") socket.write("211 2 1 2 free.pt\r\n");
        else if (command.startsWith("OVER")) {
          requested.push(command);
          if (truncated) socket.end(`224 overview\r\n${line}\r\n`, "latin1");
          else socket.write(`224 overview\r\n${line}\r\n.\r\n`, "latin1");
        }
      });
      const config = workerConfigSchema.parse({
        DATABASE_URL: url,
        NNTP_HOST: "127.0.0.1",
        NNTP_PORT: server.port,
        NNTP_TLS: "false",
        RETRIEVE_INITIAL_ARTICLES: "2",
      });
      try {
        const signal = new AbortController().signal;
        await assert.rejects(
          retrieve(pool, config, signal, () => {}),
          /closed/,
        );
        assert.equal(
          (await repository.states()).length,
          1,
          "failed NNTP response must not create a checkpoint",
        );
        truncated = false;
        await retrieve(pool, config, signal, () => {});
        const page = await repository.list({ limit: 50, offset: 0 });
        assert.equal(page.total, 2);
        assert.equal(
          page.items.find((spot) => spot.messageId !== sample.messageId)
            ?.verification,
          "signature",
        );
        await retrieve(pool, config, signal, () => {});
        assert.deepEqual(
          requested,
          ["OVER 1-2", "OVER 1-2"],
          "completed cursor is not fetched again",
        );
      } finally {
        await server.close();
      }
      const commands: string[] = [];
      const contentServer = await fakeNntp((command, socket) => {
        commands.push(command);
        if (command === "HEAD <sample@spot.net>") {
          socket.write("221 headers\r\nSubject: unavailable metadata\r\n.\r\n");
          return;
        }
        if (command === "BODY <nzb-fixture@spot.net>") {
          const data = deflateRawSync(
            '<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file subject="fixture"><groups><group>alt.binaries.test</group></groups><segments><segment bytes="10" number="1">file@spot.net</segment></segments></file></nzb>',
          );
          socket.write(
            "222 body\r\n" + binaryLines(data).join("\r\n") + "\r\n.\r\n",
            "latin1",
          );
          return;
        }
        const response = command.startsWith("HEAD ")
          ? ["221 headers", ...detailHeaders()]
          : command.startsWith("BODY ")
            ? ["222 body", ...binaryLines()]
            : ["220 article", ...commentArticle()];
        socket.write(
          response
            .map((line, index) =>
              index && line.startsWith(".") ? "." + line : line,
            )
            .join("\r\n") + "\r\n.\r\n",
          "latin1",
        );
      });
      const contentConfig = workerConfigSchema.parse({
        DATABASE_URL: url,
        NNTP_HOST: "127.0.0.1",
        NNTP_PORT: contentServer.port,
        NNTP_TLS: "false",
      });
      const content = new ContentService(pool, contentConfig);
      assert.equal(await content.cachedImage(fixtureId), null);
      const contentClient = await pool.connect();
      try {
        await saveBatch(contentClient, "content-fixture", 1, [
          { ...sample, messageId: fixtureId },
        ]);
        await saveBatch(
          contentClient,
          `127.0.0.1:${contentServer.port}/free.usenet`,
          1,
          [],
          null,
          [
            {
              messageId: commentId,
              spotId: fixtureId,
              postedAt: sample.postedAt,
              rating: 8,
            },
          ],
        );
        await assert.rejects(
          content.details(sample.messageId),
          (error: unknown) =>
            error instanceof ContentError && error.statusCode === 404,
        );
        const detail = await content.details(fixtureId);
        assert.equal(detail.verified, true);
        const image = await content.image(fixtureId);
        assert.equal(image?.contentType, "image/png");
        assert.deepEqual(image?.data, png);
        const comments = await content.comments(fixtureId, 0);
        assert.equal(comments.indexed, true);
        assert.equal(comments.items[0]?.body, "A comment with café.");
        assert.equal(comments.total, 1);
        assert.equal(comments.nextOffset, null);
        // Legacy cached descriptions must refresh to obtain the newly supported NZB references.
        await pool.query(
          "UPDATE spot_details SET data=data-'nzbSegments' WHERE message_id=$1",
          [fixtureId],
        );
        const nzb = await content.nzb(fixtureId);
        assert.match(nzb.toString(), /<nzb /);
        const count = commands.length;
        assert.deepEqual(await content.nzb(fixtureId), nzb);

        assert.deepEqual(await content.details(fixtureId), detail);
        assert.deepEqual(await content.image(fixtureId), image);
        assert.deepEqual(await content.cachedImage(fixtureId), image);
        assert.equal(await content.cachedImage("missing@fixture"), null);
        assert.deepEqual(await content.comments(fixtureId, 0), comments);
        assert.equal(
          commands.length,
          count,
          "cached content must not reconnect to NNTP",
        );
      } finally {
        contentClient.release();
        content.close();
        await contentServer.close();
      }
      const adultClient = await pool.connect();
      try {
        const before = await repository.list({ limit: 50, offset: 0 });
        await saveBatch(adultClient, "adult-fixture", 1, [
          {
            ...sample,
            messageId: "adult@spot.net",
            title: "Adult fixture film",
            subcategories: ["a4", "z3"],
          },
        ]);
        const feed = await repository.list({ limit: 50, offset: 0 });
        assert.equal(feed.total, before.total);
        assert.ok(
          !feed.items.some((spot) => spot.messageId === "adult@spot.net"),
        );
        assert.equal(
          (await repository.list({ q: "Adult fixture", limit: 50, offset: 0 }))
            .total,
          0,
        );
        for (const query of [
          { category: 0 },
          { category: 0, subcategories: ["a4"] },
          { category: 0, subcategories: ["z0"] },
          { category: 0, q: "Adult fixture" },
          { category: 1 },
        ]) {
          const result = await repository.list({
            ...query,
            limit: 100,
            offset: 0,
          });
          assert.ok(
            !result.items.some((spot) => spot.messageId === "adult@spot.net"),
          );
        }
        await saveBatch(adultClient, "notice-fixture", 1, [
          {
            ...sample,
            messageId: "notice@spot.net",
            title: "DISPOSE target@spot.net - old title",
            subcategories: ["a1", "z0"],
          },
          {
            ...sample,
            messageId: "adult-book@spot.net",
            title: "Magazine collection",
            tag: "erotic",
            subcategories: ["a11", "z2"],
          },
        ]);
        const main = await repository.list({ limit: 100, offset: 0 });
        assert.equal(main.total, before.total);
        const books = await repository.list({
          category: 0,
          subcategories: ["z2"],
          limit: 100,
          offset: 0,
        });
        assert.ok(
          !books.items.some((spot) => spot.messageId === "adult-book@spot.net"),
        );
        const explicit = await repository.list({
          category: 0,
          subcategories: ["z3"],
          limit: 50,
          offset: 0,
        });
        assert.equal(explicit.total, 2);
        assert.deepEqual(
          explicit.items.map((spot) => spot.messageId).sort(),
          ["adult-book@spot.net", "adult@spot.net"].sort(),
        );
        assert.ok(await repository.get("adult@spot.net"));
      } finally {
        adultClient.release();
      }
      const searchClient = await pool.connect();
      try {
        await saveBatch(searchClient, "newznab-fixtures", 1, [
          {
            ...sample,
            messageId: "tv-one@spot.net",
            title: "Public.Show.S01E02.1080p",
            subcategories: ["z1", "a9"],
          },
          {
            ...sample,
            messageId: "tv-two@spot.net",
            title: "Public.Show.S01E03.1080p",
            subcategories: ["z1", "a9"],
          },
          {
            ...sample,
            messageId: "movie@spot.net",
            title: "Public Movie 2026 2160p",
            subcategories: ["z0", "a15"],
          },
        ]);
      } finally {
        searchClient.release();
      }
      const indexer = new NewznabSearch(pool);
      const query = (overrides: Partial<NewznabQuery> = {}): NewznabQuery => ({
        t: "search",
        o: "xml",
        limit: 50,
        offset: 0,
        ...overrides,
      });
      assert.equal(
        (
          await indexer.search(
            query({ t: "tvsearch", q: "Public Show", season: "1", ep: "2" }),
          )
        ).items[0]?.messageId,
        "tv-one@spot.net",
      );
      assert.equal(
        (
          await indexer.search(
            query({ t: "movie", q: "Public Movie", year: "2026" }),
          )
        ).items[0]?.newznabCategory,
        2045,
      );
      const categories = await indexer.search(query({ cat: "5000,2045" }));
      assert.equal(categories.total, 3);
      assert.equal(
        (await indexer.search(query({ cat: "5000,2045", offset: 1, limit: 1 })))
          .total,
        3,
      );
      assert.equal((await indexer.search(query({ cat: "99999" }))).total, 0);
      assert.equal(
        (await indexer.search(query({ q: "' OR 1=1 --" }))).total,
        0,
      );
      assert.equal((await indexer.search(query({ maxage: 0 }))).total, 0);
      assert.ok(
        (await indexer.search(query())).items.every(
          (item) => item.newznabCategory !== 6000,
        ),
      );
      assert.equal((await indexer.search(query({ cat: "6000" }))).total, 2);
      assert.equal(await indexer.get("notice@spot.net"), null);
      let reads = 0;
      const warmerProvider = {
        async details(id: string) {
          reads++;
          if (id === sample.messageId) throw new Error("temporary failure");
          return {
            title: "cached",
            description: "",
            website: "",
            image: { segments: [], url: "" },
            previousMessageIds: [],
            verified: true,
          };
        },
        async image() {
          return null;
        },
        async comments() {
          return { items: [], total: 0, nextOffset: null, indexed: true };
        },
        close() {},
      };
      const firstWarm = await warmCache(
        pool,
        warmerProvider,
        new AbortController().signal,
        100,
        () => {},
      );
      assert.equal(firstWarm.failed, 1);
      assert.ok(firstWarm.completed > 0);
      const readCount = reads;
      await warmCache(
        pool,
        warmerProvider,
        new AbortController().signal,
        100,
        () => {},
      );
      assert.equal(
        reads,
        readCount,
        "finished work and deferred failures are not fetched repeatedly",
      );
      const lockClient = await pool.connect();
      try {
        await lockClient.query("SELECT pg_advisory_lock(734923)");
        assert.deepEqual(
          await warmCache(
            pool,
            warmerProvider,
            new AbortController().signal,
            100,
            () => {},
          ),
          { completed: 0, failed: 0 },
        );
      } finally {
        await lockClient.query("SELECT pg_advisory_unlock(734923)");
        lockClient.release();
      }
      await pool.query("DELETE FROM comment_bodies WHERE message_id=$1", [
        commentId,
      ]);
      await pool.query(
        "UPDATE content_warming SET next_attempt=now()-interval '1 minute' WHERE message_id=$1",
        [fixtureId],
      );
      const refresh = await warmCache(
        pool,
        warmerProvider,
        new AbortController().signal,
        100,
        () => {},
      );
      assert.equal(
        refresh.completed,
        1,
        "a newly missing comment body requeues its post",
      );
      await pool.query(
        "UPDATE content_warming SET completed=false,comment_offset=0,next_attempt=now() WHERE message_id=$1",
        [fixtureId],
      );
      const offsets: number[] = [];
      const paginated = {
        ...warmerProvider,
        async comments(_id: string, offset: number) {
          offsets.push(offset);
          return {
            items: [],
            total: 120,
            nextOffset: offset < 100 ? offset + 20 : null,
            indexed: true,
          };
        },
      };
      await warmCache(
        pool,
        paginated,
        new AbortController().signal,
        100,
        () => {},
      );
      assert.deepEqual(offsets, [0, 20, 40, 60, 80]);
      assert.equal(
        (
          await pool.query(
            "SELECT comment_offset FROM content_warming WHERE message_id=$1",
            [fixtureId],
          )
        ).rows[0].comment_offset,
        100,
      );
      await warmCache(
        pool,
        paginated,
        new AbortController().signal,
        100,
        () => {},
      );
      assert.deepEqual(offsets, [0, 20, 40, 60, 80, 100]);
      await pool.query("TRUNCATE content_warming");
      let active = 0,
        peak = 0;
      const parallelProviders = Array.from({ length: 3 }, () => {
        let busy = false;
        return {
          ...warmerProvider,
          async details() {
            assert.equal(busy, false);
            busy = true;
            active++;
            peak = Math.max(peak, active);
            try {
              await new Promise((resolve) => setTimeout(resolve, 15));
              return {
                title: "cache",
                description: "",
                website: "",
                image: { segments: [], url: "" },
                previousMessageIds: [],
                verified: true,
              };
            } finally {
              active--;
              busy = false;
            }
          },
        };
      });
      await warmCache(
        pool,
        parallelProviders,
        new AbortController().signal,
        100,
        () => {},
      );
      assert.equal(
        peak,
        3,
        "uses configured parallel lanes without exceeding the connection count",
      );
      assert.equal(active, 0);
    } finally {
      await pool.end();
    }
  },
);
