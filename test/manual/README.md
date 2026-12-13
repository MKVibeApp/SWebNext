# Newznab interoperability checks

Verified on 2026-11-08 with disposable LinuxServer containers:

- Sonarr 4.0.20.3014, image digest
  `sha256:673dc4609a5672bc8e46069c86ffcea283a86b48d34a6c93d8da8c24a1b87571`.
- Radarr 6.4.4.10685, image digest
  `sha256:ade5937813c6ae415b29db729386e53fea3ecf067a019849bafbe2d2a6ec02ba`.

Both accepted the indexer test (HTTP 200) and saved it (201), parsed RSS results,
returned the expected release from an interactive ID search, and supplied an NZB
URL that returned valid fixture XML (200). Sonarr supplied TVDB, IMDb, TVRage and
TVmaze IDs together; Radarr supplied TMDB and IMDb together. These requests are
supported by the production resolver's priority/fallback behavior.

The test used a separate PostgreSQL database ending in `_test`, the real repository
and HTTP/Newznab implementation, and two fixture spots. TVmaze resolution was live.
TMDB HTTP responses and NZB content were fixtures: no TMDB user token was available,
no NNTP payloads were downloaded, and no user's clients/settings were touched.
This verifies the indexer boundary, not completion/import of real Usenet downloads.

## Reproduce

1. Build the Docker `test` target as `swebnext:test`. Create a disposable PostgreSQL
   container and a dedicated database ending in `_test`.
2. Start `npx tsx test/manual/newznab-server.ts` in the test image, with
   `TEST_DATABASE_URL` pointing to that database. It listens only on loopback:3001
   and refuses database names without `_test`. The fixture Newznab key is 64 `a`s.
3. Start disposable Sonarr/Radarr containers sharing the server's network namespace,
   without publishing host ports. Use separate temporary `/config` bind mounts,
   ports 8989/7878, and test API keys of 32 `b`s / 32 `c`s respectively. Create writable
   `/tv` / `/movies` directories inside the corresponding containers. Never point
   these scripts at an existing installation.
4. Wait for all three services to be ready. Inside the test server container run
   `SWEBNEXT_INTEROP=1 node test/manual/test-indexers.mjs`, then
   `SWEBNEXT_INTEROP=1 node test/manual/search-indexers.mjs`.
5. The second script registers test root folders, adds unmonitored fixture titles
   with automatic searches disabled, performs interactive searches, and fetches
   only the returned fixture NZB URLs. The setup script expects fresh installations;
   the search script can reuse its test series/movie.
6. Remove all temporary containers, config folders and database volumes afterwards.

Container documentation:
https://docs.linuxserver.io/images/docker-sonarr/
https://docs.linuxserver.io/images/docker-radarr/
