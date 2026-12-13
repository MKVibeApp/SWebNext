import { MetadataLookup } from "../../src/metadata.js";
/** Disposable interoperability server; never connect this to a live database. */
import { createPool, migrate, PostgresRepository } from "../../src/database.js";
import { NewznabSearch } from "../../src/newznab.js";
import { buildApp } from "../../src/app.js";
import { webConfigSchema } from "../../src/config.js";
import { nzbXml } from "../nzb-fixtures.js";
import type { SpotContentProvider } from "../../src/types.js";
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL required");
const pool = createPool(url);
if (
  !(
    await pool.query("SELECT current_database() AS name")
  ).rows[0].name.endsWith("_test")
)
  throw new Error("Only disposable test databases allowed");
await migrate(pool);
for (const [id, title, type] of [
  ["tv", "Breaking.Bad.S01E01.1080p.WEB-DL", "z1"],
  ["movie", "Big.Buck.Bunny.2008.1080p.BluRay", "z0"],
])
  await pool.query(
    `INSERT INTO spots(message_id,title,poster,category,subcategories,tag,size,posted_at,verification) VALUES($1,$2,'Fixture',0,ARRAY[$3,'a9'],'',1000000000,now(),'signature') ON CONFLICT DO NOTHING`,
    [`${id}@interop.test`, title, type],
  );
const content: SpotContentProvider = {
  async details() {
    throw new Error("unused");
  },
  async image() {
    return null;
  },
  async comments() {
    return { items: [], total: 0, nextOffset: null, indexed: true };
  },
  async nzb() {
    return Buffer.from(nzbXml);
  },
  close() {},
};
const app = await buildApp(
  new PostgresRepository(pool),
  webConfigSchema.parse({
    DATABASE_URL: url,
    ADMIN_PASSWORD: "interop-test-password",
    SESSION_SECRET: "interop-only-secret-at-least-32-characters",
  }),
  undefined,
  false,
  content,
  undefined,
  undefined,
  {
    publicUrl: "http://127.0.0.1:3001",
    content,
    repository: new NewznabSearch(pool),
    keys: {
      async authenticate(key) {
        return key === "a".repeat(64);
      },
      async list() {
        return [];
      },
      async create() {
        throw new Error("unused");
      },
      async revoke() {
        return false;
      },
    },
    metadata: new MetadataLookup(
      {
        read: async () => ({
          tvmaze: true,
          tmdbToken: "interop-fixture-token",
        }),
      },
      async (url, options) => {
        if (String(url).startsWith("https://api.themoviedb.org/"))
          return Response.json({
            title: "Big Buck Bunny",
            original_title: "Big Buck Bunny",
            release_date: "2008-04-10",
          });
        return fetch(url, options);
      },
    ),
  },
);
app.addHook("onRequest", async (request) => {
  if (request.url.startsWith("/api?")) {
    const q = new URL(request.url, "http://local").searchParams;
    q.delete("apikey");
    console.log("Newznab request:", q.toString());
  }
});
app.addHook("onClose", async () => {
  await pool.end();
});
process.once("SIGTERM", () => void app.close());
await app.listen({ host: "127.0.0.1", port: 3001 });
console.log("Disposable Newznab interoperability server ready");
