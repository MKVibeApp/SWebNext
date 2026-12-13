# SWebNext HTTP contract

Application routes are under `/api`. The UI API uses JSON; the Newznab endpoint
uses XML as documented in [NEWZNAB.md](NEWZNAB.md).
The service supports administrator and regular user accounts. Login sets an encrypted, HttpOnly, SameSite=Strict
cookie named `swebnext`. Sessions expire after 12 hours. An HTTPS public URL enables secure login cookies. Mutation requests with a foreign Origin are rejected.

| Method | Route | Authentication | Result |
| --- | --- | --- | --- |
| GET | /healthz | Public | 200 `{ "status": "ok" }` when PostgreSQL responds; 503 otherwise |
| GET | /api/oidc/login | Public when configured | Starts OIDC authorization with PKCE and a five-minute encrypted transaction cookie |
| GET | /api/oidc/callback | OIDC transaction cookie | Exchanges the authorization code and redirects to `/` with a session or `/?sso=failed` on failure |
| POST | /api/session | Public; 5 attempts / 5 minutes per IP | JSON `{username,password}`; 200 `{id,username,role}` and session cookie; 401 invalid credentials |
| GET | /api/session | Cookie | 200 `{id,username,role}`; 401 otherwise |
| POST | /api/logout | Cookie | 204; expires the session cookie |
| GET | /api/spots | Cookie | Paginated spot headers, described below |
| GET | /api/spots/:messageId | Cookie | One spot header; URL-encode the complete message ID; 404 if absent |
| GET | /api/retrieval | Cookie | `{states:[{group,lastArticle,updatedAt}]}`; last successful checkpoint per group |
| GET | /api/settings/retrieval | Cookie | `{since: "YYYY-MM-DD" or "", initialArticles:number}`; persisted in PostgreSQL |
| PUT | /api/settings/retrieval | Cookie | JSON `{since: "YYYY-MM-DD" or ""}`; saves the inclusive UTC posting-date cutoff and wakes the worker; returns current settings |
| GET | /api/spots/:messageId/details | Cookie | Full Spotnet XML metadata, description, image references and signature status; fetched on demand and cached |
| GET | /api/spots/:messageId/image | Cookie | Proxied raster image; 404 absent/unavailable; fetched on demand and cached |
| GET | /api/spots/:messageId/comments | Cookie | `{items,total,nextOffset,indexed}`; optional `offset` defaults to 0; 20 indexed headers per page, only verified comment bodies returned |

When SSO is configured with an HTTPS public URL, `GET /api/setup` includes
`sso: true`. With a configured provider, admin-only `GET /api/settings/users`
includes `oidcIssuer` and each user's nullable `oidcSubject`. Admins can send
`oidcSubject` in the existing `PUT /api/settings/users/:id` payload to set
the link, send null to remove it or omit the field to preserve it. Duplicate
subjects for the same issuer return 409. User creation does not accept links.

Content routes only accept locally indexed spot IDs. Provider failures return 502;
NNTP not configured returns 503. Invalid or expired articles are not fabricated.
Comment totals count indexed headers, so a page may contain fewer verified
comments; use nextOffset to continue. `indexed=false` means the comment group has
not yet been indexed. Settings PUT rejects unknown fields and impossible dates.
All mutation routes reject foreign Origins. Saving the same date wakes retrieval
without restarting history; changing it starts a resumable scan and preserves
existing spots. Blank disables the date cutoff and preserves the current cursor.

Spot list accepts `q` (1–200 characters, PostgreSQL simple text search syntax),
`category` (0 Image, 1 Sound, 2 Games, 3 Applications),
`subcategories` (comma-separated subcategory codes such as `z0,a4`; requires category,
all selected filters must match), `limit` (1–100, default 50),
and `offset` (0–100000, default 0). Unknown parameters are rejected. Results sort by
posting timestamp descending, then message ID descending. Erotica posts
(Image category with `z3`) are excluded from results and totals in every listing,
including searches, unless `category=0` and `subcategories` explicitly includes
`z3`. Other category or facet selections do not enable adult posts.
Image posts explicitly tagged erotic, erotica, xxx, porn, porno, pornography or
adult also belong to this section, including posts otherwise classified as Book.
DISPOSE/DELETE/REMOVE notices addressed to a message ID are excluded from all
listings and counts. Their commands are not executed. Classification depends on
publisher metadata; unlabelled or mislabelled content may still require correction. Offset pagination can
shift between requests while imports run; each response's count and rows share a
database snapshot. Result: `{items: Spot[],total:number,limit:number,offset:number}`.

A Spot has `messageId`, `title`, `poster`, `category`, `subcategories` (string
array), `tag`, `size` (decimal byte count as a string), `postedAt` (ISO 8601 UTC),
and `verification` (`signature` or `hashcash`). `hashcash` means proof of work
passed but the header signature did not; it does **not** authenticate the poster.
This distinction preserves the original client's permissive key-7 handling
without labelling it a verified identity. Invalid proofs are never imported.

Errors use `{error:string}`. Validation returns 400, missing authentication 401,
cross-origin mutation 403, missing resource 404, rate limiting 429, and unexpected
server failure 500. No mutations are exposed for spots. Retrieval is a separate
worker process. Newznab search and downloads use separate API-key authentication.

This local contract is authoritative for the initial slice; route tests exercise
authentication, parameter validation, status codes and response shape. No
Postman workspace or external publication is needed for this private repository.

## NNTP settings

Authenticated `GET /api/settings/nntp` returns `{host,port,tls,username,group,
commentGroup,passwordSet}`. It never returns the password. Values come from the
saved database configuration. `PUT /api/settings/nntp` accepts the same connection fields (without
passwordSet) and an optional `password`: omitted preserves the current password;
an empty string clears it. Unknown fields, invalid ports/groups and line breaks
in credentials are rejected. An empty host disables new NNTP connections.
Saving notifies the worker; changes apply on its next retrieval cycle and to new
on-demand connections. Existing requests can finish using their original settings.
Settings are encrypted with AES-256-GCM using the generated database-backed key.
Retain the complete database when restoring a backup.

## Background cache settings

Owner-authenticated GET/PUT `/api/settings/cache` reads or replaces the complete
configuration: `{enabled:boolean,pauseSeconds:0..86400,frequencySeconds:5..86400,
connections:1..500,retrievalConnections:1..500,batchSize:1..500}` (all numeric fields are integers).
`pauseSeconds` is the wait after processing a batch; zero drains work continuously.
`frequencySeconds` is the polling interval when no work is due or caching is disabled.
`connections` controls background cache lanes. `retrievalConnections` controls a
shared database-coordinated budget for foreground post loading and the header
worker. Each lane uses at most one NNTP connection; the provider's allowance is
not assumed or hardcoded. Set the two limits to fit the account's capacity.
500 is a per-field application guard, not a provider account limit. Existing rows
without retrievalConnections default to 2; existing cache limits are preserved.
Lowering a limit allows in-flight requests/batches to finish before the new budget
fully applies. Settings persist in PostgreSQL.
Saving wakes a sleeping job immediately; an active batch finishes first. Foreign
Origins, unknown fields and out-of-range values are rejected as on other settings
routes. Defaults retain the existing one-connection, 25-post, 60-second behavior.

## API keys and NZB downloads

Owner-authenticated `GET /api/settings/api-keys` returns `{items}` with key metadata.
`POST` accepts `{name}` (1–80 characters), returns 201 with metadata and `key`
once. `DELETE /api/settings/api-keys/:id` revokes a key (204, or 404 if absent).
Only hashes are stored; at most 20 keys per user may be active. API keys cannot access session-protected settings routes.

`GET /api/spots/:messageId/nzb` requires an authenticated user cookie and returns a validated,
cached `application/x-nzb` attachment. The key-authenticated equivalent is
`GET /api?t=get&id=...&apikey=...`. See [NEWZNAB.md](NEWZNAB.md) for search parameters.

## First-run setup and persistent configuration

`GET /api/setup` publicly returns `{required:boolean,sso?:true}`. On an empty install,
`POST /api/setup` accepts `{username,password,nntp,publicUrl}`: username 1–200
characters, password 16–1024 characters, the existing NNTP settings shape, and a
blank or HTTP(S) public URL without credentials/query/fragment. NNTP host may be
blank to configure later. Creation is atomic and one-time; concurrent/repeated
setup returns 409. Foreign origins are rejected. Success returns 201; sign in
normally afterwards. No settings or secrets are exposed before setup.

Owner `GET/PUT /api/settings/general` persists `{publicUrl,initialArticles,
retrievalIntervalSeconds,retrievalBatchSize,theme}`. Theme is `system`, `light`,
or `dark`; `/api/settings/theme` PUT changes only `{theme}`. Public URL and
retrieval changes take effect without restarting. `/api/settings/account` PUT
requires `{username,currentPassword,password?}`; omitted password preserves it.
Changing the account invalidates that user’s existing sessions and requires signing in.
Admin passwords use salted scrypt hashes. Session/encryption keys are generated
once and stored in the database. NNTP ciphertext and its key share the database;
backups therefore contain usable secrets and must be protected as credentials.

Application processes read persisted settings, not .env values. Docker connects
through a private shared Unix socket; PostgreSQL does not listen on TCP. Only
infrastructure location (DATABASE_URL for alternate deployments) remains a
process-level option, since the database must be reachable before settings load.

## Multiple users

The existing owner is migrated to an enabled administrator. Sessions identify a
user ID and version; role/enabled status is checked from PostgreSQL on each request.
Regular users may browse/download, manage their own API keys, change their own
account using their current password, and set their own theme. Server settings,
retrieval state and user management require the administrator role (403 otherwise).
There is no public registration.

Admin `GET /api/settings/users` returns `{items:[{id,username,role,enabled}]}`.
`POST` creates `{username,password,role,enabled}` (201); `PUT /:id` changes
`{username,role,enabled,password?,oidcSubject?}`. Roles are `admin` or `user`; passwords have
16–1024 characters. Usernames are unique ignoring case (409 on duplicate).
Updates invalidate the affected user's sessions. Disabling a user also revokes
all their API keys. The last active administrator cannot be disabled or demoted
(409), including concurrent requests. No passwords/hashes appear in user lists.

`GET/PUT /api/settings/theme` reads/writes the authenticated user's `{theme}`.
API-key list/create/revoke operations are scoped to the authenticated user;
other users' key IDs return 404. Disabled users cannot authenticate with a cookie
or API key. Shared server configuration and the indexed library remain common.

## Download client

Administrator-only `GET/PUT /api/settings/download-client` configures the shared
handler. Settings: `type` (disabled/sabnzbd/nzbget/nzbvortex/file/command), `url`,
`username`, optional `secret`, `category`, `paused`, optional `categoryMap`,
`directory`, `executable`, and `arguments` (at most 30 literal strings).
`categoryMap` accepts movies/series/books/erotica/images/music/games/applications;
missing or empty entries fall back to `category`. Paused submission is supported
by SABnzbd/NZBGet only. File/command handlers require an absolute directory; command
requires an absolute executable and a `{nzb}` argument placeholder.

`GET/PUT /api/settings/my-download-client` scopes settings to the current account.
GET includes `inherited`; absent overrides return blank defaults, never shared
credentials. PUT creates an explicit override, including Disabled. Regular personal
settings cannot select file/command (403). DELETE removes the override (204).
Omitted secrets retain only the credential in the same scope; `secret:""` clears it.
GET exposes `secretSet`, never the secret. Both stores use authenticated encryption.

`POST <settings-endpoint>/test` tests saved/effective settings without submitting
jobs or running a program. `GET /api/download-client` exposes effective type/enabled.
`POST /api/spots/:messageId/send` uploads/saves/executes via the current user's effective
handler and category mapping, returning `{jobId}` after acceptance/completion.
For file/command, jobId is the generated output path. No automatic submission retries.

`POST /api/spots/nzb` takes `{ids:[messageId,...]}` (1–50 entries; duplicate IDs are
collapsed). All spots must be visible. It returns `application/x-nzb`, attachment
`swebnext-selection.nzb`, combining file nodes and removing identical duplicates.
Inputs and output are bounded to 32 MiB. Invalid/unavailable content fails the whole
request without updating download flags. Successful preparation marks all included
spots downloaded in one SQL statement. Personal name blocks affect list discovery;
global moderation also blocks these direct bulk/single downloads.

Admin-only `GET/PUT /api/settings/metadata`: `{tvmaze,tmdbToken?}`. GET returns
`{tvmaze,tokenSet}`; omitted token preserves it, empty clears it. Tokens are encrypted
in PostgreSQL. The Newznab capabilities reflect the saved providers immediately.

Cache settings add `maxSizeMiB` (integer 1–1048576, default 1024). Saving a smaller
limit immediately prunes oldest payloads. Foreground and background writes share
the same transactional limit; PostgreSQL metadata/index/WAL space is additional.

## Compact library and retrieval status

`GET /api/spots` adds optional `sort=title|comments|genre|poster|date|size`,
`direction=asc|desc`, literal case-insensitive substring filters `poster`/`genre`,
inclusive UTC dates `from`/`until`, integer byte bounds `minSize`/`maxSize`,
`minComments`, and `state=all|favorites|unread|read|downloaded|new`. Default order remains
newest first; equal values use message ID descending for stable pagination. All
filters/order run in PostgreSQL before pagination, preserving adult-content rules.
Items add `genre`, `commentCount` (indexed direct comment headers), `favorite`,
`read`, `downloaded`. Personal flags are isolated by authenticated user, never a
client-supplied account ID. A downloaded flag means an NZB was served or a client
accepted it, not that binary downloading completed.

`PUT /api/spots/:messageId/state` accepts one or more boolean `favorite`, `read`,
`downloaded` flags. Unspecified flags are preserved. Opening post metadata marks
it read. Sending an NZB or retrieving its browser download marks it downloaded.
Newznab API-key downloads do not currently update personal library state.

`GET /api/sync-status` returns `status`, `phase`, `lastBatch`, `heartbeat` for any
signed-in user. Status is active/waiting/error/unconfigured/offline; phase is
spots/comments/null. Timestamps are ISO UTC, rendered in the browser's timezone.
The worker reports every 15 seconds; a heartbeat older than 60 seconds is offline.
`lastBatch` is the latest committed header batch, not the time of the last poll.
No server addresses, credentials or raw provider errors are exposed here.

## Poster view

`GET /api/settings/library` returns `{ view: "list" | "posters" }` for the current
account. `PUT` accepts exactly that object; preferences persist per user in
PostgreSQL, with existing accounts defaulting to list. No user ID is accepted.

`GET /api/spots/:messageId/thumbnail` returns the already-cached image with the same
session authentication as post images. It never opens NNTP connections or fetches
external URLs. Missing covers return 404/no-store; successful images have a private
five-minute browser cache. The payload is the original cached image, not a resized
thumbnail.

The poster UI uses `GET /api/spots/:messageId/image` with lazy image loading. This
endpoint reuses cached images and retrieves missing images automatically, subject
to the configured post-retrieval connection budget and cache size limit. Refreshing
the library retries unavailable covers.

## Personal library and moderation

All routes below require a browser session. User IDs always come from that session.

- `GET /api/library/filters`: `{items:[{id,name,query}]}` for the current account.
- `POST /api/library/filters`: `{name,query}` creates a preset (201). `query` accepts
  the `/api/spots` query allowlist and validation; limit/offset are discarded.
- `PUT /api/library/filters/:id`: the same body replaces/renames an owned preset.
- `DELETE /api/library/filters/:id`: deletes an owned preset (204); other owners' IDs
  return 404. Names are 1–80 characters, at most 100 presets per user.
- `POST /api/library/visit`: establishes/touches the shared per-account visit and
  returns `{newSince}`. `/api/spots` also touches the visit. After 30 minutes of
  inactivity, the cutoff becomes the preceding visit's last activity. Initial
  visits use now. `state=new` and each result's `isNew` use `spots.indexed_at`.
- `POST /api/library/action`: `{action:"read-all"|"clear-downloads"}` returns 204.
  Mark-all-read uses an import-time watermark; individual read changes made after
  that watermark take precedence. Favorites are unaffected.
- `GET /api/library/blocks`: `{items:[{poster}]}`. `PUT` with `{poster,blocked}` adds
  or removes an exact case-insensitive display-name block (204). Names are not
  cryptographic identities. Browser list totals/pagination and the owner's Newznab
  results/get/details honor blocks; direct browser spot links remain available.
- `POST /api/spots/:messageId/report`: `{reason}` (3–2000 characters), 204. One report
  per user/post; repeated open submissions update the reason without duplicating rows.
  Resolved reports cannot be rewritten by reporters (409).
- Admin-only `GET /api/moderation/reports?status=open|resolved&offset=0`: up to 50
  reports, with reporter name, reason, spot title, timestamp and current hidden flag.
- Admin-only `PUT /api/moderation/reports/:id`: `{action:"hide"|"dismiss"|"restore"}`,
  204. Records an audit event and marks the report resolved. Hide/restore affects
  all users and Newznab, while keeping source data for restoration. Invalid role
  receives 403. Reports and decisions are local, never published to Usenet.

## Personal interface language

- Authenticated `GET /api/settings/language` returns `{language:null|"en"|"nl"|"fr"|"de"}`.
- Authenticated `PUT /api/settings/language` accepts exactly `{language:"en"|"nl"|"fr"|"de"}`
  and returns 204. It always updates the current session's user; no user ID is accepted.
  Both admins and regular users may change their own preference. Invalid languages
  or extra fields return 400; unauthenticated requests return 401.
- Login and `GET /api/session` include `language`. Null means no explicit preference;
  the browser selects a supported language, defaulting to English.
- First-run `POST /api/setup` accepts an optional `language` for the initial admin.
  API payloads, category IDs and Newznab protocol responses remain language-neutral.

- `GET /api/library/unread`: authenticated navigation counts for the current user,
  `{total,categories:{"0":123},types:{"0:z0":100,"0:z3":20}}`. Missing entries mean
  zero. Counts cover the complete library, independent of current search filters.
  They use the same read watermark, per-spot overrides, moderation, sender blocks
  and control-message exclusions as list results. Adult posts only contribute to
  the explicit `0:z3` section, never the main total or Image category total.

## Statistics and retention

- Session-only `GET /api/library/statistics?days=7|30|90` (default 30) returns
  `generatedAt`, `days`, full visible-library `total`, `unread`, `favorites`,
  `downloaded`, `totalSize` (decimal byte string) and `categories` (`category,count`).
  `daily` contains zero-filled UTC dates with separate `posted` and `indexed`
  counts; `hours` has 0–23 with counts and `weekdays` has 0–6 (Sunday first).
  Time charts use the selected period. Adult, moderated, blocked and control
  records are excluded exactly as for the main list. No user ID is accepted.
- Admin-only `GET /api/settings/retention` returns `settings`, a read-only `preview`,
  `lastRun`, `lastDeletedSpots`, `lastDeletedComments` (last batch, not lifetime),
  and `databaseBytes` (actual database size, decimal byte string).
- Admin-only `POST /api/settings/retention/preview` validates
  `{days:0..36500,preserveFavorites:boolean}` and calculates `cutoff`, `spots`,
  `comments` and `protectedSpots` without saving or deleting anything.
- Admin-only `PUT /api/settings/retention` accepts the same strict body, saves it
  and wakes the worker; returns 204. Zero disables cleanup. Cleanup applies to all
  users; reports/moderation are always protected and favorites can be preserved.
  A settings change resets the hourly check timer. Cleanup is not a request-time
  operation and is never run by the preview endpoint.

## Personal download history and STARTTLS

- Session-only `GET /api/library/downloads?q=...&offset=0&section=library|erotica`
  returns a `SpotPage` with 50 results and `downloadedAt` (ISO timestamp or null).
  It forces the current user, downloaded state and newest-download-first order;
  unknown legacy timestamps sort last. Search is optional and at most 200
  characters; offset is 0–100000. Unknown fields, including user IDs, are rejected.
  Visibility rules match the corresponding library/erotica section.
- Browser NZB, combined NZB, successful client submissions and Newznab `t=get`
  update the requesting account's download flag and timestamp after content
  retrieval/submission succeeds. Newznab uses the API key owner. Failures do not
  create a download entry. Changing read/favorite state preserves the timestamp;
  clearing download history clears both the flag and timestamp for that user.
- `/api/spots` also includes `downloadedAt` and accepts `sort=downloaded`.
- The NNTP settings body accepts optional `starttls:boolean` (omitted means false).
  `tls:true` selects implicit TLS; `tls:false,starttls:true` selects STARTTLS;
  both false select plain TCP. Both true is invalid (400). Password preservation,
  encryption at rest and administrator-only access are unchanged. The same
  fields are supported in first-run setup's nested `nntp` object.

## Download queue

- Session-only `GET /api/download-client/queue?scope=personal&offset=0` returns
  `{type,items,total,offset}`. Scope is `personal` (default) or admin-only `shared`.
  Personal scope requires saved personal settings; it never falls back to the
  shared client. Offset is 0–100000, page size 50, unknown query fields rejected.
- `POST` on the same URL accepts strict `{id,action:"pause"|"resume"}` and returns
  the refreshed page. IDs target one client job; `all` and multi-ID strings are
  rejected. SABnzbd must confirm the affected job, NZBGet must return true.
- Items contain `id,title,category,status,size,remaining,paused,controllable`.
  Sizes are bytes; status is the original client state. `controllable` identifies
  queued/downloading/paused jobs, not post-processing jobs. The UI uses localized
  status groups. The complete selected client queue is exposed, including jobs
  submitted outside SWebNext. There is no claim of per-job user ownership.
- Only SABnzbd and NZBGet are supported (409 for other handlers). Requests have a
  15-second timeout, a 4 MiB response cap, reject redirects and redact upstream
  errors. No retry is performed; after an uncertain action refresh the queue.
  The API never returns the client credentials, destination paths or raw logs.

## Extended library and download management

- Queue GET/POST accept `view=queue|history` (default queue); history rejects POST
  actions. Queue action enum adds `top` and `remove`. Both act on one ID. Removal
  is SABnzbd `queue/delete` with `del_files=0`, or NZBGet `GroupDelete`; client
  cleanup rules still apply. History items include ISO `completedAt` (the client's
  record timestamp), original status and byte size, with no filesystem paths/logs.
- Session-only `GET /api/library/filters/export` downloads
  `{format:"swebnext-filters",version:1,items:[{name,query}]}`. POST the same format
  to `/api/library/filters/import` (max 256 KiB, 100 items) to add validated filters.
  Live search validation applies, pagination is dropped, unknown fields rejected.
  Returns `{added,skipped}`; exact duplicates are skipped. Transactional per-user
  locking shares the 100-filter cap with ordinary saves. Any failure rolls back
  the entire import. No user ID, import replacement or legacy XML is accepted.
- Spots include nullable `posterKey` (SHA-256) and `spotterId` (CRC32 ID).
  `GET /api/library/identity-blocks` lists the current user's blocks. POST accepts
  only `{messageId}` and derives identity from a stored, verified header; it never
  accepts caller-supplied keys. Missing identity returns 409. DELETE
  `/api/library/identity-blocks/:key` removes only the caller's block (204).
- Admin-only `GET /api/moderation/log?offset=0&action=hide|restore|dismiss` returns
  `{items,hasMore}` with 50 rows ordered by timestamp/id descending. `action` is
  optional, offset 0–100000. Entries include id, action, createdAt, administrator,
  messageId, title and reason. No mutation endpoint exists for the audit trail.


## Spotnet identity and public comments

All endpoints below require a browser session (not a Newznab API key). User IDs
are taken from the session and cannot be supplied by the caller.

- `GET /api/account/spotnet` returns `{identity:null|{name,spotterId}}`.
- `PUT /api/account/spotnet` accepts strict `{name}`: 2–50 ASCII letters, digits,
  spaces, dot, underscore or hyphen; first character alphanumeric. Creates the
  encrypted RSA identity once, then renames without rotating the key. Five
  updates/minute/IP. No private-key endpoint exists.
- `POST /api/spots/:messageId/comments` accepts strict
  `{requestId:"UUID",body:"text",rating:0..10}`. The trimmed body must be 2–10240
  Latin-1 characters, excluding controls except tabs/newlines, with at most 900
  characters per line. Newlines normalize to CRLF; the normalized body must also
  fit in 10,240 bytes. A score of zero is unrated.
  Replies currently require classic `[A-Za-z0-9_-]{1,150}@spot.net` spot IDs.
  Unknown spots return 404, missing identity 409, invalid input 400.
- Returns `{requestId,messageId,status,body,rating,poster,createdAt}`. Status is
  `pending|accepted|rejected|unknown|failed`. `failed` means preparation or connection
  failed before attempting POST; nothing was sent. `pending` can mean an in-flight request or
  an interrupted process, so treat it as unconfirmed. `accepted` is the NNTP
  server's 240 confirmation, not a guarantee of worldwide propagation.
- Same user/request ID/body/rating/spot returns the persisted result; a changed
  payload returns 409. A fresh ID is limited to one per user/minute (429), with
  transactional per-user locking. Never automatically retry with a new UUID.
  The transport itself never retries POST. Ten route requests/minute/IP.
- `GET /api/spots/:messageId/submissions` returns `{items:[...]}`, up to 20 latest
  submissions belonging only to the current account. Submission records survive
  index/cache pruning. No provider credentials, signing key or raw NNTP response
  is included. No delete/repost/recall endpoint is provided.


## Full spot publication

Session-only, scoped to the authenticated account; Newznab API keys cannot publish.

- `POST /api/publications` prepares a draft, without NNTP calls. Strict JSON:
  `{title,description,website,tag,category,subcategories,nzb,image}`. NZB/image are
  standard base64 strings, not data URLs. Request cap 8 MiB, decoded NZB cap 4 MiB,
  image cap 1 MiB (PNG/JPEG). Title 5–150 Latin-1 characters without `|` or MIME
  markers; tag max99; description 30–9000 characters; website empty or HTTP(S)
  URL without credentials. Category 0–3, 3–10 unique compatible subcategory codes,
  exactly one `z` type and one `a` format. NZB segment bytes determine release size.
  One successful preparation/user/minute; route also limits to three/IP/minute.
- Returns a summary: `{id,messageId,title,status,nextPart,totalParts,nntpCode,
  createdAt,size,poster,category,subcategories,description,website,tag,hasPayload}`.
  `id` is a generated UUID. No article payload, signing key or secret is returned.
- `GET /api/publications` returns `{items:[...]}` (latest20, this user only).
  `GET /api/publications/:id` returns one summary; other users' IDs return404.
- `GET /api/publications/:id/image` returns the private preview while its payload
  is retained, with validated image MIME and `nosniff`; otherwise404.
- `POST /api/publications/:id/publish` explicitly sends the prepared articles.
  Five requests/IP/minute. Atomic claim prevents concurrent duplicate sends.
  `prepared`, `failed` (pre-send failure), and `rejected` may be sent/resumed;
  `accepted`, `sending`, `unknown`, and `discarded` only return their status.
  `nextPart` is the number of accepted/checkpointed articles. Rejected attempts
  include a numeric `nntpCode`; connection-loss uncertainty never triggers retries.
  Stale `sending` becomes `unknown` after five minutes when listing/preparing.
- `DELETE /api/publications/:id` discards stored payload (204), not Usenet content;
  sending records return409. The journal/status of accepted/unknown records remains.
- Only one retained plan per user, at most16 MiB; preparing a new draft clears the
  previous payload. Completed payloads are deleted. Category/index filtering still
  applies to published spots (including the separate erotica section).
- NNTP settings accept optional `binaryGroup`, default `alt.binaries.ftd` when
  absent. It is encrypted alongside the existing settings and editable by admins.
  Comment submission responses/history now also include nullable `nntpCode`.


## Central blocklist and outgoing spam reports

Blocklist endpoints are admin-session-only:

- `GET /api/settings/blocklist` returns `{settings:{enabled,url,intervalHours},
  count,lastAttempt,lastSuccess,error}`. Default disabled, empty URL,24 hours.
- `PUT` accepts exactly the settings object. Enabled requires a public HTTPS URL
  without user/password/fragment; hostnames resolve and are pinned at fetch time.
  Interval1–168 hours. Changing source clears previous entries, not exceptions.
- `POST /api/settings/blocklist/refresh` updates an enabled feed (2/IP/minute).
  Failed/invalid updates preserve the list and expose a generic status error.
  The worker checks due updates each retrieval cycle, including without NNTP setup.
- `GET /api/settings/blocklist/entries?offset=0&q=` returns `{items,total}`,
  50/page, offset0–10000, query max200. Entries contain posterKey (SHA-256),
  spotterId (display only), name (untrusted feed label), and allowed (exception).
- `PUT /api/settings/blocklist/exception` accepts strict
  `{posterKey:"64 lowercase hex",allowed:boolean}`; true requires a current feed
  entry, false removes the exception. Returns204. Exceptions do not override
  personal blocks or manual spot moderation.

All signed-in users can use these browser-session endpoints (not Newznab keys):

- `GET /api/spots/:messageId/usenet-report` returns `{report:null|{messageId,
  reason,status,nntpCode,createdAt}}` for the current user only.
- `POST` to the same URL accepts strict `{reason}`. Trimmed Latin-1,3–2000 chars,
  at most900 chars/line. Requires an existing visible spot and personal Spotnet
  identity. Creates/sends the signed report to the configured report group.
- A database uniqueness constraint enforces one report/user/spot; per-user locks
  serialize claims. A changed reason on an existing report returns409. Accepted,
  pending or unknown reports return the existing status, without sending again.
  Failed/rejected reports reuse the same signed article/message ID explicitly,
  at most once/user/minute (plus5 route requests/IP/minute).
- Statuses: pending/accepted/rejected/failed/unknown. A stale pending attempt
  becomes unknown after5 minutes when read; no automatic retry is allowed.
  `nntpCode` is numeric/null, not raw provider text. A report does not create a
  comment, rating, automatic hide or deletion. No bulk reporting endpoint exists.
- NNTP settings add optional `reportGroup`, default `free.willey`; admin-editable
  and encrypted with existing settings. Retries retain the original group/article.

### Incoming Usenet moderation

The worker retrieves `REPORT <message-id> title` references from the configured NNTP report group using the same date bootstrap, checkpoints, interval and connection budget as spot/comment retrieval. Headers are unverified reports, not authenticated votes or unique people. They never trigger automatic hiding.

- `GET /api/spots/:messageId/report-count`: authenticated visible-spot header count (`{count}`).
- `GET /api/moderation/incoming?kind=reports|notices&offset=0`: admin-only journal, 50 rows per page. Reports include source ID, target ID, claimed reporter and date. Notices include signature authority, applicability and local exception state.
- `PUT /api/moderation/incoming/exception`: admin-only `{spotId,allowed}`. A persistent per-target exception bypasses incoming withdrawals only; manual hiding and personal/central blocklists remain effective.

Signed `DELETE`, `DISPOSE`, and `REMOVE` headers from the spot group are stored independently of target arrival. Key-2 moderator signatures are trusted via the original protocol anchor. Key-7 author withdrawals require valid header and message-ID signatures, the same full signing-key fingerprint as the target, and a signed timestamp within five days after the target. Hashcash-only notices cannot hide content. Withdrawals hide matching spots from browsing, counts, Newznab and content/NZB access without deleting the spot. Unknown targets and nonmatching authors/dates remain inspectable. No incoming report bodies or attachments are fetched.

### Parity extensions

- `POST /api/spots/search` accepts the same validated search object as GET `/api/spots` (64 KiB body limit). The optional `classic` JSON string represents supported classic expressions; clients cannot submit SQL or internal notification watermarks.
- `GET /api/library/filters/export.xml`, `POST /api/library/filters/import.xml` (`{xml}`): classic XML import/export. Unsupported conditions reject the whole operation. Parent paths are preserved; native JSON remains the lossless format for otherwise unrepresentable native searches.
- `PUT /api/library/filters/:id/notifications` (`{enabled}`), `GET /api/library/notifications?offset=0`, `PUT /api/library/notifications/read` (`{id?}`): owner-only notification preferences/inbox/read state. Omitting `id` marks all the owner's notifications read.
- `GET/PUT /api/settings/notification-email` (`{enabled,email}`): owner email preference. `GET/PUT /api/settings/smtp`: administrator-only encrypted SMTP configuration (`enabled,host,port,secure,username,from,password?`). Omitted password preserves the stored credential; an empty password clears it. GET reports `passwordSet` only. Delivery is opt-in, uses verified TLS and never happens merely because settings were saved.
- `GET/POST /api/settings/groups`, `PUT/DELETE /api/settings/groups/:id`: admin-only security groups (`{name,permissions}`). Allowed permissions are `browse,download,queue,publish,comment,report,filters,api`. `PUT /api/settings/group-member` accepts `{userId,groupId}` with null to unassign. Members must be reassigned before deleting a group. User groups cannot grant administrator privileges. Session endpoints and Newznab enforce current permissions.
- `GET/PUT /api/settings/appearance`: owner-only `{css}`, max 32,768 characters. No other user's appearance is affected; settings UI never applies custom CSS.
- `/api/settings/whitelist`, `/refresh`, `/entries`, `/exception` mirror the blocklist endpoints and admin controls. The allowlist bypasses only the central blocklist. A local `allowed:true` exception on this feed excludes that key from the allowlist.
- `GET/PUT /api/spots/:messageId/external-ids`: GET returns visible associations and whether the caller may edit; PUT is admin-only `{family:"movie"|"tv",ids:{imdbid?,tmdbid?,tvdbid?,tvmazeid?,rid?}}`. Saving replaces that family's associations; an empty object removes them. Newznab returns exact matches independently of title resolution, prevents known conflicting fallback matches and includes confirmed ID attributes in RSS.
- `GET /api/spots/:messageId/ownership`: `{owned}` based on the original verified signing key. `GET /api/spots/:messageId/repost-data`: owner-only, publication-permission protected, bounded original attachments and metadata for the editor. `POST /api/publications` accepts optional `previousId`, verifies ownership and signs its predecessor reference. It still creates a reviewable draft, not a publication.
- `GET/POST /api/spots/:messageId/withdrawal`: own journal/eligibility or `{confirm:true}` to explicitly publish. Original verified identity and five-day window are mandatory; accepted/pending/unknown submissions cannot be resent. Accepted withdrawals are applied by normal retrieval, not by deleting the spot locally.
- Queue actions additionally support `{id,action:"priority",priority:"low"|"normal"|"high"}`, `{id,action:"category",category}`, and `{id,action:"retry"}`. Retry requires `view=history` and a failed item on that page; other actions require the queue view.

Adapter references: [SABnzbd API](https://sabnzbd.org/wiki/configuration/4.5/api), [NZBGet editqueue](https://nzbget.com/documentation/api/editqueue/), [Nodemailer SMTP](https://nodemailer.com/smtp). Integration tests use fake transports; they do not modify a real download queue or send email/Usenet posts.
