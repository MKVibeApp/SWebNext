# Newznab API

Contract based on https://newznab.readthedocs.io/en/latest/misc/api.html.

Endpoint: `GET /api` (also `/api/`). `t=caps` is public. All other functions require
an API key in `apikey` or `X-Api-Key`; a browser session alone is not sufficient.
API keys grant read/search/download access only, never settings access.

Implemented functions: `caps`, `search`, `tvsearch`, `movie`, `music`, `book`,
`details`, `get`. Search supports `q`, comma-separated OR categories `cat`, `limit`
(1–100, default 50), `offset` (0–100000), `maxage` (days), and `year`. TV search also
supports numeric `season` and `ep` (S/E prefixes accepted). Text is matched against
normalized titles; season/episode filters are applied separately. Movie, TV, music
and book searches restrict their respective categories. Empty searches provide
recent releases. XML RSS 2.0 responses include stable IDs, dates, sizes, categories,
XML-escaped download links, and accurate total/offset pagination.

Only XML is supported. ID lookups are configurable in Settings → Newznab metadata:
TVmaze resolves TVDB (`tvdbid`), TVmaze (`tvmazeid`), IMDb (`imdbid`) and TVRage (`rid`)
for `tvsearch`. A TMDB Read Access Token enables movie `imdbid`/`tmdbid` and series
`tmdbid`; with TVmaze disabled it also resolves series `imdbid`/`tvdbid`. IMDb accepts
numeric IDs with or without `tt`; other IDs are positive decimal numbers. Multiple
IDs from Sonarr/Radarr are supported. Movies prefer TMDB then IMDb; series prefer
TVDB, TVmaze, TMDB, IMDb, then TVRage, among enabled providers. A not-found response
tries the next provided ID; a provider failure stays an error. The selected ID is
used for title resolution; additional supplied IDs are not independently verified.
`caps` advertises only configured parameters.

Resolved canonical/original titles are matched as normalized token phrases against
spot titles, before count/pagination. Existing `q`, category, age, season and episode
constraints still apply. Movie release year is used unless the caller supplies a
year. Spots do not yet have verified external-ID associations; same-title ambiguity
is still possible. Missing IDs return empty feeds; disabled/unsupported lookups return
203, malformed parameters 201, and upstream failures HTTP 503/error 900. A failing
lookup never silently becomes a broad title-less search. Lookup cache: up to 1000
entries, 24-hour matches and 5-minute misses, memory only, at most eight concurrent
lookups, bounded 1 MiB responses, and same-origin redirects only.

Protocol errors use HTTP 200 with `<error code="..." description="..."/>`.
No registration/cart/NFO or JSON output. Sources:
https://www.tvmaze.com/api,
https://developer.themoviedb.org/reference/find-by-id,
https://developer.themoviedb.org/docs/authentication-application.

Adult results are included only when XXX categories are explicitly requested.
Moderation notices and locally hidden spots are always excluded. Personal sender-name
blocks belonging to the API-key owner apply to searches, details and NZB retrieval. Categories use standard Newznab IDs;
unsupported categories match nothing. The UI taxonomy remains unchanged.

NZBs are read from the post's Spotnet XML segment references, decoded using the
Spotnet binary escapes, assembled in order and raw-DEFLATE decompressed with
strict compressed/decompressed size limits. Well-formed NZB XML is validated;
entity declarations and unsupported doctypes are rejected. Successful files are
cached in PostgreSQL. Missing or invalid NZBs return errors, never dummy downloads.
Existing cached details without NZB references are refreshed on first NZB download.

User settings: GET `/api/settings/api-keys` lists metadata, POST creates a named
key and reveals its random secret once, DELETE `/:id` revokes it. Only SHA-256 key
hashes are stored. Maximum 20 active keys per user. Keys belong to the creating user; disabling that
user revokes their keys. API-key query URLs and X-Api-Key headers
are redacted from application request logs. Protect upstream proxy logs separately.

Set the public URL in Settings to the externally reachable address behind a proxy;
otherwise generated links use the incoming scheme/Host. Downloads use that same
API key. Use an address reachable by the client container, not its own localhost.

## Interoperability verification

Sonarr 4.0.20.3014 and Radarr 6.4.4.10685 passed their indexer connection tests,
RSS parsing, interactive multi-ID searches and retrieval of returned fixture NZB
URLs in isolated containers. TVmaze lookup was live; TMDB HTTP responses and NZB
payloads were fixtures. Actual user-client downloading/import and live TMDB token
validation remain deployment-specific. See [manual test notes](test/manual/README.md)
for versions, image digests, test scope and reproduction instructions.
