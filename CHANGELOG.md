# Changelog

## [1.1.0](https://github.com/MKVibeApp/SWebNext/releases/tag/v1.1.0) — 2026-12-13

- Add optional OpenID Connect sign-in with Authentik.
- Let administrators link and unlink existing accounts by issuer and subject.
  Local password login, roles and group permissions remain available.
- Pass the optional OIDC settings to the web service in Docker Compose.

## [1.0.1](https://github.com/MKVibeApp/SWebNext/releases/tag/v1.0.1) — 2026-12-13

- Show the app version in the header in place of the Early Access label.

## [1.0.0](https://github.com/MKVibeApp/SWebNext/releases/tag/v1.0.0) — 2026-12-13

- Index Usenet spots and comments, search the library and receive in-app or
  email notifications for saved filters.
- Integrate Sonarr and Radarr through Newznab and submit NZBs to download clients.
- Publish signed spots and comments, manage user permissions and moderate reports.
- Deploy the web app, worker and cache with PostgreSQL using Docker Compose
  on Linux AMD64 or ARM64.
- Render 30 original smileys for existing `[img=…]` message codes.
