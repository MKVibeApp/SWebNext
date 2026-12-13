# SWebNext — an MKVibe.app product

SWebNext is a Usenet spot index built with TypeScript, React, Fastify and PostgreSQL. It uses its own database schema.

## Start with Docker

**A fresh installation needs only Docker with Compose and the `compose.yaml`
below. The `.env` file is optional.** The example uses the published Linux
image for AMD64 and ARM64 and starts PostgreSQL, the web app and two workers.
For an existing installation, see [Upgrading](#upgrading) first.

### 1. Prepare an installation directory

Install Docker Engine with Docker Compose or Docker Desktop. Check that Compose
is available, then create a directory for this installation.

```sh
docker compose version
mkdir -p swebnext
cd swebnext
```

### 2. Create compose.yaml

Download [compose.yaml](compose.yaml) or save the example below as `compose.yaml` in the new directory. It pins the app to
`v1.1.0` and makes it accessible on the Docker host at port 3000.

```yaml
name: swebnext
x-database-settings: &database-settings
  POSTGRES_USER: ${POSTGRES_USER:-swebnext}
  POSTGRES_DB: ${POSTGRES_DB:-swebnext}
services:
  db:
    image: postgres:17-alpine
    command: [postgres, "-c", "listen_addresses="]
    network_mode: none
    environment:
      <<: *database-settings
      POSTGRES_HOST_AUTH_METHOD: trust
    volumes:
      - postgres-data:/var/lib/postgresql/data
      - postgres-socket:/var/run/postgresql
    healthcheck:
      test: [CMD-SHELL, 'pg_isready -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"']
      interval: 5s
      timeout: 5s
      retries: 10
    restart: unless-stopped
  web:
    image: ${SWEBNEXT_IMAGE:-ghcr.io/mkvibeapp/swebnext/app:v1.1.0}
    environment:
      <<: *database-settings
      OIDC_ISSUER: ${OIDC_ISSUER:-}
      OIDC_CLIENT_ID: ${OIDC_CLIENT_ID:-}
      OIDC_CLIENT_SECRET: ${OIDC_CLIENT_SECRET:-}
    volumes:
      - postgres-socket:/var/run/postgresql
      - nzb-output:/downloads
    ports:
      - 127.0.0.1:3000:3000
    depends_on:
      db: { condition: service_healthy }
    healthcheck:
      test:
        [
          CMD,
          node,
          -e,
          "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
        ]
      start_period: 10m
      interval: 15s
      timeout: 5s
      retries: 5
    restart: unless-stopped
    init: true
  worker:
    image: ${SWEBNEXT_IMAGE:-ghcr.io/mkvibeapp/swebnext/app:v1.1.0}
    environment: *database-settings
    command: [node, dist/worker.js]
    volumes:
      - postgres-socket:/var/run/postgresql
    depends_on:
      web: { condition: service_healthy }
    restart: unless-stopped
    init: true
  cache:
    image: ${SWEBNEXT_IMAGE:-ghcr.io/mkvibeapp/swebnext/app:v1.1.0}
    environment: *database-settings
    command: [node, dist/cache-worker.js]
    volumes:
      - postgres-socket:/var/run/postgresql
    depends_on:
      web: { condition: service_healthy }
    restart: unless-stopped
    init: true
volumes:
  postgres-data:
  postgres-socket:
  nzb-output:
```

### 3. Start SWebNext

Run these commands from the directory containing `compose.yaml`.

```sh
docker compose up -d --wait
docker compose ps
```

The `db` and `web` services should be healthy and both `worker` and `cache`
should be running. If startup fails, check `docker compose logs --tail=100`.

### 4. Finish setup in your browser

1. Open <http://localhost:3000> on the Docker host.
2. Create an administrator account with a password of 16–1024 characters.
3. Enter your Usenet provider's NNTP settings, or leave the hostname blank
   and configure the connection later in **Settings**.
4. For local use, leave the public URL blank. Finish setup and sign in.

### Optional .env file

The example works as written. To follow the latest published release, save
this line in a file named `.env` beside `compose.yaml` and run the upgrade
commands below. Docker Compose reads this file automatically.

```dotenv
SWEBNEXT_IMAGE=ghcr.io/mkvibeapp/swebnext/app:latest
```

To select a specific release, replace `latest` with its tag, such as `v1.1.0`.
Use the browser for administrator and NNTP credentials. SWebNext generates
its own application keys during setup.

### Upgrading

Back up PostgreSQL first. If you used the private preview, update any
`SWEBNEXT_IMAGE` override to `ghcr.io/mkvibeapp/swebnext/app:v1.1.0`.
Keep the existing Compose project name, database
user and database name so the containers reuse your volumes and accounts.
For older deployments with different defaults, set `COMPOSE_PROJECT_NAME`,
`POSTGRES_USER` and `POSTGRES_DB` in `.env` to their previous values before
starting the new services. If migrating from environment-based application
settings, follow the [legacy migration steps](#legacy-application-settings) first.

Set `SWEBNEXT_IMAGE` in `.env` to the desired release and run

```sh
docker compose up -d --no-build --pull always --wait
```

This updates the web app and both workers together. If the cookie name
changed since your previous version, sign in again.

### Building from source

From a source checkout, build the local image once and use it for all three
application services. The environment variable applies to this command only.

```sh
docker build -t swebnext:local .
SWEBNEXT_IMAGE=swebnext:local docker compose up -d --wait
```

GitHub Actions publishes each release under its version tag and `latest`.

### Storage and network access

PostgreSQL stores SSO links, administrator credentials,
NNTP connection, public URL, per-user language/theme, retrieval date/timing/batches, cache settings,
and API keys. Session and encryption keys are generated once in the database.
Admin passwords are salted scrypt hashes; NNTP passwords are encrypted and never
returned by the settings API. Because the encryption key is also in the database,
protect full database backups as credentials.

Docker shares a private PostgreSQL Unix socket with the application containers.
The database has no network interface or TCP listener; socket clients use local
trust authentication. Do not mount that socket or data volume into untrusted
containers. Infrastructure paths and port bindings live in Compose, not the
application database. Alternate deployments may supply DATABASE_URL to locate
PostgreSQL before application settings can be loaded.

The web port binds to `127.0.0.1:3000`. For remote use, put an HTTPS reverse proxy
in front, forward the original Host, and set the public URL in Settings. An HTTPS
public URL makes login cookies Secure; sign in through that HTTPS address.
Newznab download links use this URL immediately. The rate limiter currently uses
the direct peer address, so proxied users share its limits.

```sh
docker compose logs -f worker cache
docker compose down  # preserves database and settings
```

## Single sign-on with Authentik

SSO is optional and included in the Docker image starting with v1.1.0.
When upgrading, update the web service in your Compose file to pass all
three OIDC variables as shown in the [Compose example](#2-create-composeyaml).
Keep the existing database settings and volume mounts.

1. Complete local setup first. In **Settings → General**, set the public URL
   to your HTTPS origin, for example `https://spots.example.org`. Forward the
   original Host header from your reverse proxy.
2. In Authentik, create an application with a [confidential OAuth2/OpenID provider](https://docs.goauthentik.io/add-secure-apps/providers/oauth2).
   Use the default per-provider issuer, an RSA signing key (RS256), the
   `openid` scope and a stable, unique subject. Register the strict redirect URI
   `https://spots.example.org/api/oidc/callback` with your own hostname.
3. Set these variables in the private `.env` file next to the updated Compose
   file. Copy the exact issuer from the discovery document, including the final
   slash. Keep the client secret on the web server.

   ```dotenv
   OIDC_ISSUER=https://auth.example.org/application/o/swebnext/
   OIDC_CLIENT_ID=replace-with-client-id
   OIDC_CLIENT_SECRET='replace-with-client-secret'
   ```

4. Run `docker compose up -d --wait` to apply the settings. Sign in locally as an
   administrator and open **Settings → Users → Edit**. For **SSO ID (sub)**,
   copy the exact case-sensitive `sub` claim issued by this provider for the
   intended user. Verify the identity before saving, especially for admins.
   The subject depends on the provider's subject mode and can differ from
   the username and numeric user ID. Never paste the entire token.
5. Test **Sign in with SSO** in a private window. Only enabled, explicitly
   linked accounts can sign in. Local roles and group permissions still apply.
   Clear the ID and save to unlink and invalidate the user's sessions.

Password login remains available. Signing out ends the SWebNext session only.
To revoke all access, disable the local account too. Removing the three
variables and recreating the web service hides SSO and retains existing links.

## Interface language

Choose Nederlands, English, Français or Deutsch in the top bar or your personal
settings. The choice applies immediately and persists per account in PostgreSQL,
including after signing in on another device. Login and initial setup also offer
a language picker. Accounts without a saved preference use the browser language;
unsupported browser languages fall back to English.

Interface labels, categories, date/number formatting and common application
messages follow this preference. Spot titles, descriptions, comments, sender names
and saved-filter names retain their original text. Technical provider diagnostics,
product names and the required TMDB attribution are preserved.

Translations live in `web/locales/catalog.json`, with columns English, Dutch,
French and German. Existing Dutch source keys are aliases during the transition.
Use `t()` for visible text and `message()` for interpolated status stored in React
state; pass user content as parameters, never as translation keys. Keep category
IDs and API query values unchanged. Run `npm test` to check all four translations
and interpolation placeholders.

## Forgotten administrator password

Run this in the directory containing `compose.yaml` on the Docker host:

```sh
docker compose exec web node dist/reset-password.js
```

The command selects the first active administrator by ID, displays its username and asks twice for a new password
(16–1024 characters). Input is hidden and never passed as a command-line argument.
It does not require the old password. Ctrl+C cancels without changes. A successful
reset invalidates that administrator’s browser sessions immediately; sign in again. The username,
NNTP settings, API keys and library are preserved. No restart is needed.
Docker/container access is required; there is no unauthenticated HTTP reset route.
If setup has not been completed, use the browser setup page instead.

## Settings

Regular users can browse/download and manage their account, theme, API keys and personal download client.
Administrators additionally manage users, NNTP and shared application/retrieval
settings. Existing installations retain their account as an administrator;
existing API keys remain assigned to that account.

- **My account:** each user can change their username/password using the current
  password. Changes invalidate that user’s sessions.
- **Users (administrators only):** create accounts, choose User or Administrator,
  edit usernames, reset passwords, and disable/re-enable accounts. Disabling an
  account signs out its sessions and revokes its API keys. The last active admin
  cannot be disabled or demoted. There is no public registration.
- **Usenet connection:** hostname, port, TLS, username/password, spot and comment
  groups. TLS on 563 is the default. Blank password preserves the saved password;
  Clear saved password removes it. Empty hostname pauses new connections.
- **Application settings:** public URL, initial article count, header retrieval
  interval, and headers per batch. Changes apply without rebuilding.
- **Library history:** inclusive UTC posting date for spots and comments. Changing
  the date restarts a resumable history scan while keeping existing posts. Clearing
  it keeps the cursor; a new index uses the initial article count instead.
- **Background caching:** enable/disable, batch pause, idle frequency, batch size,
  post retrieval connections, and cache retrieval connections. Connection budgets
  are independent; set their combined limits to fit your provider account.
  Maximum cache size defaults to 1024 MiB (1 GiB); change it here to fit your disk.
- **Newznab API:** each user manages their own named, revocable read/download keys.
  Copy each secret once; other users cannot list or revoke your keys.
- **Dark/light mode:** toggle in the main header; the preference persists in the
  database per user and applies after signing in from another browser.

All categories come from `free.pt`; comment headers come from
`free.usenet`. Individual binary groups do not need configuration. Historical
scans can take time because article dates are not reliably ordered. Imports resume
from committed checkpoints, skip unavailable ranges, and never advance after an
incomplete network response.

The cache service prefetches descriptions, images and verified comments, newest
posts first. Completed content is skipped; newly indexed comments requeue posts.
Large threads resume in chunks, and failures retry after an hour. Foreground
requests fetch uncached content on demand. NZBs download on demand and persist
in PostgreSQL. The combined cache payload limit covers images, NZBs, descriptions
and comment bodies. Oldest fetched entries are evicted under a shared transaction
lock; oversized entries are served without being cached. Lowering the limit prunes
immediately, and the scheduler also prunes existing caches even when warming is
disabled. Background prefetch stops at 90% capacity to avoid continual churn;
foreground requests continue to use the full budget. Posts, accounts, settings and
comment headers are not removed.

This is a cached-payload budget, not a quota for the entire PostgreSQL volume:
indexes, the post library, table overhead and WAL need additional disk space.
PostgreSQL reuses deleted space; lowering the cache limit does not immediately
shrink its existing files on disk.

For an external cron scheduler, stop the continuous cache service and run:

```sh
docker compose run --rm --no-deps cache node dist/cache-worker.js --once
```

## Download clients

Settings contains **Mijn downloadclient** for every user and **Gedeelde downloadclient**
for administrators. Accounts inherit the shared client until they save their own
settings. An explicit personal Disabled setting disables submission; **Terug naar
gedeelde instellingen** removes the override. Personal settings never copy or reveal
shared credentials. Secrets are encrypted in PostgreSQL, preserved when omitted,
and cleared when explicitly requested.

SABnzbd, NZBGet and NZBVortex accept direct NZB uploads. Configure a reachable base
URL without `/api` or `/jsonrpc`, credentials, and an optional default category.
Reverse-proxy prefixes are supported. The saved-connection test authenticates without
submitting a download. SABnzbd/NZBGet support paused submission; NZBVortex does not.
Optional category mappings select client categories for movies, series, books,
erotica, images/other, music, games and applications, falling back to the default.

Administrators can also select **NZB opslaan op server** or **Serverprogramma uitvoeren**
for the shared handler. `/downloads` is a persistent Docker volume owned by the
application user. To integrate a watched folder, replace its Compose mount with
an appropriate writable host bind mount. Output files get unique names and are
published with an atomic rename. They are downloads, not cache entries: they remain
until the operator/client removes them. Program handlers take an absolute executable
path and one argument per line, with `{nzb}` required and `{title}` / `{category}`
optional. The executable must exist in the container (custom image or read-only
script mount). No shell is invoked; commands run as the application user, with a
30-second timeout and bounded captured output. The test checks directory/executable
access without running the program. Regular users cannot configure server handlers.

Selection works in both list and poster views. **Selectie als één NZB downloaden**
combines up to 50 selected spots into one valid NZB, deduplicating identical file
entries; input/output is bounded to 32 MiB. Failed retrieval/validation aborts the
whole result and does not mark the selection downloaded. Sequential submission to
the effective download client remains available and stops on the first failure.
Requests never automatically retry an ambiguous submission: check the client queue
or output directory first. A downloaded flag means served/accepted, not that Usenet
payloads finished downloading. Queue management remains future work.

## Newznab

Configure a client with the reachable server URL, path `/api`, and a key created
in Settings. Capabilities, title search, TV season/episode filters, RSS, details
and NZB downloads are supported. **Newznab metadata** settings add ID resolution:

- TVmaze (enabled by default): TVDB, TVmaze, IMDb and TVRage IDs for series.
- TMDB (optional API Read Access Token): IMDb/TMDB IDs for movies, TMDB IDs for
  series, and IMDb/TVDB series lookup when TVmaze is disabled.

`caps` advertises only configured ID parameters. Multiple IDs from Sonarr/Radarr
are supported: films prefer TMDB then IMDb; series prefer TVDB, TVmaze, TMDB, IMDb,
then TVRage, considering only enabled providers. Unknown IDs fall back to the next
provided ID; service failures remain retryable errors. The selected ID resolves to
canonical/original titles and then searches the local index. Movie
release year is applied when the caller did not supply one. This is title matching,
not a claim that every spot carries a verified external ID. Unknown IDs return an
empty feed; provider failures return retryable errors rather than unfiltered results.
Lookups use fixed provider hosts, 10-second request deadlines, bounded responses,
and a process-local cache of at most 1000 entries (one day for matches, five minutes
for misses). This cache is in memory and does not grow the database or disk cache.

See [NEWZNAB.md](NEWZNAB.md) for protocol details and verification notes, and
[API.md](API.md) for browser endpoints. Metadata sources:
[TVmaze API](https://www.tvmaze.com/api),
[TMDB external-ID lookup](https://developer.themoviedb.org/reference/find-by-id).

## Legacy application settings

Before replacing the old containers, back up PostgreSQL. The explicit one-time
`node dist/import-legacy.js` command accepts the old environment as a JSON object
on stdin, connects using its DATABASE_URL and imports the admin credentials,
secret and initial defaults. Existing saved NNTP/cache/history settings win.
Run this using the new image with connectivity to the old database, while the old
containers still provide the legacy settings. It refuses to overwrite an existing
owner account. Then use the new Compose file and remove the old `.env` from the
project. Normal startup never reads these legacy application variables.

## Development and checks

Use Node.js 24. For non-Docker development, supply DATABASE_URL for a development
PostgreSQL instance, then run `npm run dev` and `npm run dev:web`. Setup and settings
still live in the database. Vite proxies `/api` to port 3000.

```sh
npm ci
npm run typecheck
npm test
npm run build
TEST_DATABASE_URL=postgres://swebnext:password@localhost:5432/swebnext_test npm test
```

The database test truncates its target tables and requires a database name ending
in `_test`. Never point it at production. Tests cover setup races, hashed admin
authentication, settings persistence, session invalidation, Newznab keys/search,
NZB validation, and NNTP retrieval using a local fixture server. GitHub Actions
and GitLab CI run the type check, tests with PostgreSQL 17 and production build
on Node.js 24. Both retain the built `public/` directory for seven days.

See the [contribution guide](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md)
and [changelog](CHANGELOG.md). Use the [security policy](SECURITY.md) to report
vulnerabilities privately. The [license](LICENSE.md) includes third-party notices.

## Compact library

The discovery list uses compact rows with watchlist stars, titles,
indexed comment counts, genres, posters, timestamps, sizes and direct NZB links.
Click a column heading to toggle ascending/descending order across the full
library. Filters support poster/genre text, inclusive UTC date bounds, MiB size
bounds, minimum comments and personal library state. Click a genre or poster in a
row to filter it. Existing category and subcategory filters still apply.

Watchlist, read and downloaded flags persist per account. Opening a post marks it
read; successful browser NZB retrieval or client acceptance marks it downloaded.
Select visible rows to submit multiple NZBs to the configured shared client. The
sequence stops on the first failure, preserves unsent selections and never retries
automatically. A download flag does not indicate that the client finished the job.

Latest sync displays the exact last committed batch timestamp, including seconds,
in your browser's timezone. The card polls every ten seconds and distinguishes
active retrieval of posts/comments, waiting, failed retrieval, missing NNTP setup
and a stopped/stale worker. Cache warming is a separate process and is not included
in this retrieval indicator.

## Poster view

Use **Lijst / Posters** above the results to switch to a portrait cover grid inspired
by Spotnet Helper. The choice persists per account. Cards show the real
post image, title, genre, poster, size, time, comment count and personal status.
Watchlist, selection, NZB downloads and sending to SABnzbd/NZBGet work in both
views; filters, sorting and pagination are shared. Sort controls remain available
above the grid, and returning from a post preserves the grid's scroll position.

Covers load automatically as cards approach the viewport. Existing cached images
are reused; missing images are retrieved through the post-image endpoint and
stored within the configured cache size limit. NNTP requests share the configured
post-retrieval connection budget. Unavailable images have a placeholder; refreshing
the library retries them. No external movie-rating or poster service is implied;
ratings aren't invented for the cards.

## Saved filters, new spots and local moderation

Open **Opgeslagen filters & bibliotheek** above the results to save the current
search, categories, filters and sort order. Apply, rename/update or delete presets;
each account has its own presets (up to 100). Pagination is not saved.

Choose **Nieuw sinds vorig bezoek** in the library-state filter. New badges use
the local import timestamp rather than the original Usenet posting date. A visit
continues until 30 minutes without a library request. The next request advances
the new-since boundary to the previous visit's last activity; returning from a
post or refreshing within a visit keeps that boundary. The first visit establishes
a baseline, so the existing library is not all marked new. **Alles als gelezen
markeren** applies to the indexed library for the current account. Later imports
remain unread. **Downloadgeschiedenis wissen** clears personal flags only; it
never changes the download client's queue or files.

On a post, use **Afzender blokkeren** to hide that exact sender name (case
insensitive) from your browser results and your API-key's Newznab results/downloads.
Personal blocks are reversible under **Blokkades** and do not delete posts; direct
browser links remain available. Names are display names, not verified identities.

**Spot melden** submits a local report to administrators. Administrators use
**Blokkades & moderatie** to review open/resolved reports, hide a spot for everyone,
dismiss a report or restore a hidden spot. Global hiding also excludes direct post,
image, comment and NZB routes and Newznab searches/downloads. Decisions are audited
in the database; spot data remains available for restoration. To send a public report, use the separate Usenet spam-report action.

The category sidebar displays personal unread counts for the whole library and
refreshes them after opening a spot, library actions, and every 15 seconds. Adult
spots count only in the Erotica subsection. The button below the categories marks
all existing spots in all categories as read for your account; subsequent imports
remain unread. It does not change other users' read status.

## Statistics and library retention

Open **Statistics** in the sidebar for personal library totals, category counts,
and daily/weekday/hourly graphs. Choose 7, 30 or 90 days. Original posting dates
and import dates are separate, with UTC time buckets. The same visibility rules
as the main library apply, including sender blocks and exclusion of adult posts.

Administrators can configure **Settings → Library retention**. The default is
**0 days (disabled)**. Preview a policy before saving it. A positive value removes
spots older than that many rolling 24-hour days, using their original Usenet
posting time, for all users. Favorites from any user are preserved by default;
reported/moderated spots are always retained for the audit history.

The worker checks hourly and processes backlogs over successive passes, with at
most 500 spots and 500 comments per pass. Associated cached images/details/NZBs,
comment bodies and per-user read/download state are removed as well. Expired spots
are rejected during subsequent imports, while the retrieval cursor advances.
Disabling or extending retention cannot restore deleted data; changing the initial
retrieval date can request a new history scan of what your provider still retains.
The initial date does not override an active retention policy.

The settings page shows actual database disk usage. Freed PostgreSQL space is
available for reuse; deleting rows does not guarantee that Docker's database
volume shrinks. The cache payload size limit remains a separate setting.

## Personal download history

Open **My downloads** in the sidebar. This page shows only your own recorded NZB
downloads and successful download-client submissions, newest first, with search,
pagination and the last download time. Downloads using your Newznab API keys are
recorded for your account as well. This records handing off an NZB, not completion
of the actual Usenet file download. Repeat downloads update the existing spot's
last-download time; this is a spot history, not a separate log of every attempt.

Existing download flags are preserved. Their timestamp is unknown until the next
download, and is shown as “Date not recorded”. Previously unrecorded API downloads
cannot be reconstructed. Adult downloads are available only in the explicit
Erotica section; moderation and your sender blocks apply. Clearing download
history affects only your account and retains favorites/read state. Retention
removes history when its associated spot is deleted.

## NNTP connection security

Setup and NNTP settings offer implicit TLS (usually port 563), STARTTLS (usually
119), and unencrypted TCP. Selecting a different mode adjusts the default port
119/563; custom ports are preserved. Existing TLS settings retain their behavior.
Both encryption modes verify certificates and the configured hostname/IP and
require TLS 1.2 or newer. STARTTLS upgrades the connection before sending login
credentials; refusal or a failed handshake closes it without falling back to
plaintext. This applies to headers, details, images, comments and NZB retrieval.
The mode is persisted with your encrypted NNTP settings.

Implementation references: [NNTP STARTTLS, RFC 4642](https://www.rfc-editor.org/rfc/rfc4642.html)
and [Node TLS socket and identity verification](https://github.com/nodejs/node/blob/main/doc/api/tls.md).

## Download queue

Open **Download queue** in the sidebar to view your personally configured SABnzbd
or NZBGet client. Administrators can explicitly select the shared client. Ordinary
users inheriting shared settings cannot inspect or control the shared queue.
A personally configured client exposes its entire queue, including jobs added
outside SWebNext; it is not filtered by SWebNext download history.

The page displays status, size, remaining bytes and download progress, with 50
jobs per page. It refreshes every 10 seconds while visible. Pause/resume affects
one download only; it does not override a global pause or control post-processing.
Queue status is live client data and is not stored as spot download history.
Other handlers (NZBVortex, file and command) do not provide queue management here.

Protocol references: [SABnzbd API](https://sabnzbd.org/wiki/advanced/api),
[NZBGet listgroups](https://nzbget.com/documentation/api/listgroups/) and
[editqueue](https://nzbget.com/documentation/api/editqueue/).

## Download management, sender identities and filter backups

The download queue now also offers **Move to top**, **Remove from queue**, and a
**Client history** view of successful, failed, removed and warning-status jobs.
Moving to top respects client priority rules. Removing requires a confirmation:
SABnzbd receives `del_files=0`; NZBGet uses `GroupDelete` and may remove incomplete
files according to its cleanup settings. SWebNext does not change client settings.
History is read-only, live from the client, and separate from My downloads (NZB
handoff history). It never exposes client file paths, passwords or detailed logs.

Newly retrieved headers with both valid header and message-ID signatures store
an SHA-256 fingerprint of the signing key and the classic short Spotter
ID. **Block signing key** follows this key across display-name changes. It applies
to this user's lists, counts, statistics and Newznab results/downloads. Direct
browser links remain available, matching existing personal name-block behavior.
The short CRC32 Spotter ID is only displayed, never trusted as a unique identity.
Unverified/hashcash-only headers do not get this action. Existing verified spots
can gain a key during a header rescan when title and sender match; this upgrade
does not automatically rewind retrieval or claim to identify all historic posts.
Key blocks can be removed under Blocks & moderation, even if the spot was pruned.
They are private to the account. A signing key identifies a pseudonym, not a real
person, and users can use a different key.

Saved filters can be exported/imported under **Saved filters & library**. The
versioned SWebNext JSON format includes names and query settings, not account IDs
or API keys. Imports add filters, skip exact name/query duplicates, preserve
existing filters, and are atomic. Maximum 100 filters/account and 256 KiB/file.
Classic XML filters can also be imported and exported.

Administrators can expand **Moderation history** on the moderation page and filter
by hide, restore or dismiss. Entries show administrator, exact timestamp, spot
and original report. This is a read-only view of the existing audit trail.


## Public comments and ratings

Under **Settings → Account → Spotnet identity**, choose a public posting name.
This creates a personal 2048-bit RSA identity, stored encrypted in PostgreSQL.
Renaming preserves its key and Spotnet ID; it does not change your login name.
Private keys are never returned to the browser. Preserve the database and its
installation secret in backups to retain these identities. Legacy key
import and key export/rotation are not implemented yet. Full spot publication is
available as described below.

Open a spot and use **Write a comment**, optionally selecting a score from 1–10.
A score of zero means no rating. Comments use the configured NNTP server and
comment group, TLS/STARTTLS settings and the shared retrieval connection budget.
Your Usenet account must permit posting. The browser explicitly publishes to
public Usenet; this is not a local comment, and cannot be edited or recalled here.
The public name and signature are sent, never the local login name or password.

The classic Spotnet protocol uses Latin-1, RSA-SHA1 signatures and a message ID
with proof of work and embedded rating. Emoji and other unrepresentable text
are rejected rather than silently replaced; smiley tags are supported. Maximum
10,240 bytes after CRLF normalization, 900 characters per line, at least two characters. Replies
currently require a classic alphanumeric/underscore/hyphen `@spot.net` spot ID.
The signature binds the message ID, comment text and public name, using the
verification form supported by the original `verifyComment` implementation.

Each submission has a UUID, saved before contacting NNTP. Repeating it returns
its stored status without another POST; reuse with changed content is rejected.
Accounts may begin one submission per minute. A lost final response is marked
unconfirmed, not automatically retried. A process crash can leave `pending` with
unknown delivery; the UI also presents this as unconfirmed. Recent submissions
show the last 20 attempts for this user and spot. Accepted replies enter the local
comment index/cache immediately, within the existing cache limit. NNTP acceptance
does not guarantee propagation to other providers. Failed/unconfirmed attempts
are never inserted into the public comment index. The submission journal is
persistent account data, not regenerable cache, and has no automatic age cleanup.

Transport reference: [NNTP article posting, RFC 3977 §6.3.1](https://www.rfc-editor.org/rfc/rfc3977#section-6.3.1).


## Publishing full spots

**Publish a spot** in the sidebar prepares a signed Spotnet post using the current
user's Spotnet identity. Supply an existing NZB (up to 4 MiB), a PNG/JPEG image
(up to 1 MiB, dimensions at most 10,000×10,000 and 40 million pixels), a title,
description, optional tag/website and categories. Select one type, one
format and at least one other subcategory; maximum ten codes including the type.
Options are restricted to the selected type. The release size is calculated from
NZB segment byte counts; SWebNext does not upload the release files themselves.
Titles/tags use Latin-1; descriptions support Unicode via XML entities.

Preparation validates the uploads and produces a persistent review screen with
the image, description, categories and size. **Preparing sends nothing to Usenet.**
Only **Publish to Usenet** sends the articles: first the image, then the deflated
NZB, and finally the signed spot header/XML. All header lines stay within 998
bytes, using folding for 2048-bit identities. The binary group is configured in
**Settings → Usenet → Binary posting group**, default `alt.binaries.ftd`; the
existing spot group remains `free.pt` by default. Groups are fixed in a prepared
draft; prepare a new draft after changing groups. The current server/TLS/account
settings apply at send time. Publications share the configured retrieval connection
budget, use one connection sequentially, and have a 90-second connection deadline.

Each accepted article advances a durable checkpoint. A definite NNTP rejection
can be retried explicitly with the same publication ID; already accepted articles
are skipped. An uncertain acknowledgement or interrupted process is never
retransmitted automatically. `sending` records with no checkpoint for five minutes
become `unknown` when listing/preparing publications. They stay non-retryable;
check provider retrieval before manually deciding to create another publication.
Accepted attachments can remain on Usenet even if the final spot is never sent.
Discarding a local draft does not recall any articles.

The final accepted spot enters the local library. **My publications** shows the
latest 20 submissions for the current account, with accepted article counts and
numeric NNTP rejection codes (e.g. 440). No raw provider messages or credentials
are returned. Comments now also retain/display numeric rejection codes; historical
failures without a stored code remain unknown. This does not enable posting on
provider accounts where it is disabled.

Only the latest draft per account retains its attachment payload, capped at
16 MiB after encoding; accepted or discarded payloads are removed. Preparing a
new spot discards the previous draft payload but preserves the small submission
journal. Drafts/journals are persistent account data, separate from the regenerable
content-cache budget. Protocol tests use local fixtures;
live provider acceptance and native-client interoperability still require a
posting-enabled Usenet account.


## Central blocklists and public spam reports

Administrators can configure **Settings → Administration → Central sender
blocklist**. This is disabled by default, with no feed selected. Supply a trusted
public HTTPS XML URL, save, then update manually or let the worker refresh every
1–168 hours (default24). One feed URL is
`https://spotlist.store/spotnet/blacklist.xml`; choosing a source determines whose
spots your entire installation hides. No third-party list is enabled by upgrade.

Supported format: `<Keys><Key Name="optional label">base64 RSA modulus</Key></Keys>`.
The parser matches historical PHP base64 decoding, including legacy padding and
unused trailing bits. Keys are matched by the SHA-256 fingerprint of decoded
modulus bytes, **not** the collision-prone short Spotnet ID or sender name.
Only spots whose stored headers verified the signing identity can match; old
records without a verified key need a header rescan. Unidentified senders are not
guessed or blocked by name. The UI lists keys, names, short IDs and local exceptions.
Exceptions override only this central feed; personal blocks and local moderation
still apply. Exceptions persist across feed refreshes and source changes.

The central filter applies to lists, unread counts, statistics, personal download
history, direct spot/content/NZB routes and Newznab search/downloads. Index rows are
kept, so disabling the feed or adding an exception makes spots visible again.
Fetching is HTTPS-only, validates/pins public DNS addresses, refuses redirects and
credentials, times out after15 seconds, and caps XML at1 MiB/10,000 keys. XML
entities/DTDs and unexpected structure are rejected. A failed update retains the
previous list; replacing the source clears the old source's entries. Settings
changes during a fetch prevent its stale result from being applied. Failure
messages do not expose the upstream response or URL credentials.

At a post, expand **Public Usenet spam report** to explicitly publish a signed
`REPORT` article under your own Spotnet identity. This is separate from the local
administrator report and never runs when you click the local report action. It
uses the configurable **Spam report group** (default `free.willey`) and the same
NNTP credentials, TLS settings and retrieval connection budget. Reasons use
Latin-1, 3–2000 characters and at most900 characters per line. A public report is
not an edit/removal command and cannot be recalled here.

Each user can have one report per spot. Repeating an accepted/pending/unknown
request does not send again. A definite rejection or pre-send failure permits an
explicit retry with the same message ID, reason and signed article after one
minute; no automatic retry occurs. Unconfirmed attempts remain blocked. Pending
records older than five minutes become unknown when their status is read. The UI
shows acceptance/rejection/uncertainty and a numeric NNTP error where available.
Provider posting permission is still required.

### Incoming moderation

The retrieval worker also scans the NNTP report group (default `free.willey`). Configure it under NNTP settings; the existing retrieval start date, interval and connection budget apply. The sync card indicates report retrieval. A spot shows the number of received report headers, explicitly marked unverified: multiple reports do not mean multiple people, and do not automatically hide it.

Administrators can inspect received reports and signed withdrawals under moderation. Valid protocol-moderator withdrawals and matching signed author withdrawals hide content without deleting it, including in Newznab. An author withdrawal is limited to five days after the spot and uses the authenticated header timestamp. Administrators may allow a target locally; this exception survives rescans but does not bypass other moderation or sender blocks. Signed withdrawals received before their target start applying when the matching spot arrives.

Existing spot checkpoints are preserved; historical withdrawals already passed by an older worker are not retroactively discovered unless the configured retrieval start date triggers a rescan. Incoming references and withdrawals are small durable metadata records, not part of the regenerable image/body cache.

### More download controls

The download queue now supports low/normal/high priority and category edits for SABnzbd and NZBGet. Failed history entries can be explicitly retried from their current history page. SABnzbd uses its retry API; NZBGet returns the item to its queue using `HistoryReturn`. No completed jobs or entire queues are retried automatically. Existing personal/shared queue access restrictions still apply.

### Filters and notifications

The saved-filter panel imports both SWebNext JSON and classic XML. XML hierarchy paths are shown in filter names and reconstructed on export. Imports are atomic and preserve existing filters. Supported classic expressions include category trees, exclusions, text fields, sizes (including k/m/g), dates, sender IDs, counters and read/watch/download states. An unsupported expression produces an error instead of silently altering the filter. Use JSON for a lossless native export when a query cannot be represented by the classic format. The active classic expression can be cleared separately. Large expressions use the authenticated POST search endpoint.

Select a saved filter and enable notifications to follow newly indexed matches. The worker scans opted-in filters and creates one summary per matching batch. The Notifications page lets you reopen a search or mark notifications read. Summaries are limited to the most recent 1,000 per user; enabling a filter does not announce its existing backlog. Results respect the user's blocks, moderation and group permissions.

For email, an administrator configures **Settings → Administration → Notification email server**. SMTP credentials are encrypted in PostgreSQL; TLS or mandatory STARTTLS verifies certificates. Then users opt in with their address under account settings. Saving does not send a test message. Delivery runs in the worker, separately from the web request. A failed or interrupted delivery is shown as unconfirmed and is not automatically sent again; the in-app summary remains available.

### Access, identity and appearance

Administrators can create security groups, select browse/download/queue/publish/comment/report/filter/API permissions and assign regular users. Administrators retain full access; ungrouped regular users keep their existing permissions. Group changes apply to subsequent requests, including Newznab. A group with members cannot be deleted until its members are reassigned.

A central allowlist uses the same bounded public-HTTPS Keys XML format as the blocklist. It is disabled initially. Matching keys override the central blocklist only: personal blocks, local moderation and withdrawals still apply. Excluding a key from the allowlist removes that override.

On a spot, administrators can confirm external film/series IDs. Newznab uses these exact associations even when the title differs or lookup services are unavailable, and excludes known conflicting associations from title fallback. These are human-confirmed links, not automatic identity verification based on a filename.

Own spots have a replacement/repost action that loads available original attachments into an editable publication form. Preparation creates a new signed article with a PREVSPOTS reference; it does not alter the existing article or send anything until Publish is selected. A separate signed withdrawal requires the same original signing key and a spot no more than five days old. Rejected submissions may reuse the journalled ID/article; uncertain outcomes are not automatically retried.

Personal appearance settings accept CSS and reusable CSS templates. Compact and larger-text presets are included. CSS is persisted per user and always disabled on the Settings page; open `/#settings` to repair or remove an unwanted stylesheet. Importing a template only fills the editor until Save is selected.

Older headers now support validated B/Q encoded words for UTF-8, Latin-1, Windows-1252 and ASCII. Original signature bytes are preserved. Pre-2011 key-1 unsigned headers are visibly labelled legacy and never treated as authenticated identities or withdrawals. Old personal key-2 withdrawal headers require author signatures and cannot acquire moderator authority.
