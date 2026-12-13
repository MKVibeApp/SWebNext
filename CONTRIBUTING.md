# Contributing to SWebNext

Use an issue to describe a bug or propose a change. Include the SWebNext
version and the steps that reproduce the problem. Report suspected security
issues through the [private reporting process](SECURITY.md).

## Development

Fork the project, create a branch from `main` and install Node.js 24.
Run `npm ci`. For local development, set `DATABASE_URL` to a development
PostgreSQL database, then run `npm run dev` and `npm run dev:web` in separate
terminals. See [development and checks](README.md#development-and-checks).

## Before opening a pull request

Run the following checks from the repository root.

```sh
npm run format:check
npm run typecheck
npm test
npm run build
```

The database integration test requires `TEST_DATABASE_URL` to point to a
disposable PostgreSQL 17 database whose name ends in `_test`. It truncates
tables. GitHub Actions provides a fresh test database for pull requests.

Describe the user-visible change and the checks you ran. Include a regression
test for a bug fix where practical. Update all four translations in
`web/locales/catalog.json` for new interface text. Use synthetic examples in
fixtures and redact account data from screenshots and logs.

Contributions follow the [project license](LICENSE.md) and
[code of conduct](CODE_OF_CONDUCT.md).
