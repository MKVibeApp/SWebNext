// Only run inside the disposable interoperability network, never against user applications.
if (process.env.SWEBNEXT_INTEROP !== "1")
  throw new Error("Set SWEBNEXT_INTEROP=1 for the disposable test environment");
for (const [name, port, key] of [
  ["sonarr", 8989, "b".repeat(32)],
  ["radarr", 7878, "c".repeat(32)],
]) {
  const base = `http://127.0.0.1:${port}/api/v3`,
    headers = { "X-Api-Key": key, "Content-Type": "application/json" };
  async function api(path, body) {
    const r = await fetch(base + path, {
      headers,
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    const value = await r.json();
    if (!r.ok)
      throw new Error(JSON.stringify({ name, path, status: r.status, value }));
    return value;
  }
  await api("/indexer/test", await api("/indexer/1"));
  const profile = (await api("/qualityprofile"))[0].id;
  if (!(await api("/rootfolder")).length)
    await api("/rootfolder", { path: name === "sonarr" ? "/tv" : "/movies" });
  let path;
  if (name === "sonarr") {
    const found = await api("/series/lookup?term=tvdb:81189");
    const series =
      (await api("/series")).find((s) => s.tvdbId === 81189) ??
      (await api("/series", {
        ...found[0],
        qualityProfileId: profile,
        rootFolderPath: "/tv",
        monitored: false,
        seasonFolder: true,
        addOptions: {
          searchForMissingEpisodes: false,
          searchForCutoffUnmetEpisodes: false,
        },
      }));
    let episodes = [];
    for (let n = 0; n < 20; n++) {
      episodes = await api(`/episode?seriesId=${series.id}`);
      if (episodes.length) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const episode = episodes.find(
      (e) => e.seasonNumber === 1 && e.episodeNumber === 1,
    );
    if (!episode) throw new Error("No test episode available");
    path = `/release?episodeId=${episode.id}`;
  } else {
    const found = await api("/movie/lookup?term=tmdb:10378");
    const movie =
      (await api("/movie")).find((m) => m.tmdbId === 10378) ??
      (await api("/movie", {
        ...found[0],
        qualityProfileId: profile,
        rootFolderPath: "/movies",
        monitored: false,
        minimumAvailability: "released",
        addOptions: { searchForMovie: false },
      }));
    path = `/release?movieId=${movie.id}`;
  }
  const releases = await api(path);
  console.log(
    JSON.stringify({
      name,
      releases: releases.length,
      titles: releases.map((r) => r.title),
    }),
  );
  const fixture = releases.find((r) =>
    r.title.includes(name === "sonarr" ? "Breaking" : "Bunny"),
  );
  if (!fixture) throw new Error("Expected fixture missing");
  const download = await fetch(fixture.downloadUrl);
  const nzb = await download.text();
  console.log(
    JSON.stringify({
      name,
      nzbStatus: download.status,
      nzbValid: nzb.includes("file-segment@spot.net"),
    }),
  );
}
