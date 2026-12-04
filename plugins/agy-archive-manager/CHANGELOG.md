# Changelog

## v1.0.1 (2026-12-01)

- Rename canonical plugin & skill identifier to `agy-archive-manager` to avoid namespace collisions in AGY Market Catalog.

## v1.0.0 (2026-12-01)

- Initial public release of **agy-archive-manager** (`archive-manager`).
- Native embedding into Antigravity **Settings → Local Extensions** via CDP + Shadow DOM with automatic light/dark theme sync.
- Archived-day tracking, local disk usage calculation, and transcript summary preview.
- Search, age filtering, sorting, multi-select batch unarchive, and confirmed permanent deletion of local conversation storage.
- Opt-in scheduled auto-cleanup with retention days, check interval, starred/pinned/running protection, dry-run preview, and cleanup logs.
- Built-in MCP tools, Skill (`archive-manager`), and 8 automated unit/integration tests.
