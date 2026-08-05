# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.3] - 2026-08-05

### Fixed

- The `tinify-dev` CLI did nothing (silent exit 0) when invoked through a
  package-manager bin symlink - `npx @tinify-dev/client`, `npm exec`, and
  globally installed bins were all affected. The entry-point guard compared
  `process.argv[1]` (the `.bin` symlink) against `import.meta.url` (the real
  file) and never matched; both sides are now resolved with `realpathSync`
  before comparing. Running `node dist/cli.js` directly was unaffected.

## [0.1.2] - 2026-07-26

### Added

- `repository`, `homepage`, and `bugs` in `package.json`, so the npm page links
  back to the source and to tinify.dev instead of leaving both out of the
  sidebar. No runtime change.

## [Unreleased]

### Added

- `BatchOperation` now includes `"convert"`, and `CreateBatchParams.options`
  accepts `ConvertOptions` (`format`: `avif` | `webp` | `jpeg` | `png`, plus
  optional `quality_mode`) — matching the server's `CreateBatch` schema.
  Compress batch options take `target_size_bytes` (already part of
  `CompressOptions`).
- `ImageResultData.target_size_achieved?: boolean` — present only when
  `compress` ran with `target_size_bytes`.

## [0.1.0] - 2026-07-24

### Added

- Initial release of `@tinify-dev/client`.
- `TinifyClient` with `compress`, `resize`, `crop`, `convert` (beta), `usage`, and `download`.
- Durable batch API: `createBatch`, `uploadBatchFiles`, `commitBatch`, `getBatch`, `cancelBatch`, `waitForBatch`, `downloadBatchArchive`.
- Automatic idempotency keys (reused across retries) with per-call override.
- Retries for 429/503/network failures honoring `Retry-After`, with exponential backoff and full jitter.
- Typed error envelope: `TinifyApiError` (`status`, `code`, `requestId`, `details`, `retryAfter`), `TinifyNetworkError`, `TinifyTimeoutError`.
- `tinify-dev` CLI: `compress`, `resize`, `crop`, `convert`, `usage`.
- Dual ESM + CJS build with bundled type declarations. Zero runtime dependencies.
