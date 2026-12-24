# Changelog

## v1.0.4 (2026-12-20)

- Make "归档管理" a mutually exclusive peer tab in Antigravity Settings (automatically clears native tab highlight while active and restores seamlessly on tab switch).
- Inherit the native Settings right-hand content pane layout classes for flush, peer-level embedding.

## v1.0.3 (2026-12-19)

- Adapt Settings page CDP injector to the updated Antigravity Settings sidebar layout and labels (`PREFERENCES` / `AGENT` groups, Chinese/English substring matching).
- Refine sidebar archive icon stroke weight, sizing, and idle/active muted-to-dark color transitions to match native Settings icons.

## v1.0.2 (2026-12-07)

- Fix UTF-8 encoding (remove BOM / mojibake) and update renamed tool/sidecar prefixes in `skills/agy-archive-manager/SKILL.md` (PR #1 by @Purfeather).

## v1.0.1 (2026-12-01)

- Rename canonical plugin & skill identifier to `agy-archive-manager` to avoid namespace collisions in AGY Market Catalog.

## v1.0.0 (2026-12-01)

- Initial public release of **agy-archive-manager** (`archive-manager`).
- Native embedding into Antigravity **Settings → Local Extensions** via CDP + Shadow DOM with automatic light/dark theme sync.
- Archived-day tracking, local disk usage calculation, and transcript summary preview.
- Search, age filtering, sorting, multi-select batch unarchive, and confirmed permanent deletion of local conversation storage.
- Opt-in scheduled auto-cleanup with retention days, check interval, starred/pinned/running protection, dry-run preview, and cleanup logs.
- Built-in MCP tools, Skill (`archive-manager`), and 8 automated unit/integration tests.
