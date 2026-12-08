# AGENTS.md — Claude Studio (`agy-claude-studio`)

> Contributor & AI Coding Agent Guide. Read this before editing any code in this repository.
> Human contributor workflow, branch policy, and review expectations are also documented in [CONTRIBUTING.md](CONTRIBUTING.md).

## Project Overview

**Claude Studio** (`eosglyph/agy-claude-studio`) is an **MIT-licensed**, **zero-external-dependency** native UI aesthetics and productivity plugin for **Google Antigravity**, running on **Node.js >= 22**.

## Hard Tech Stack & Constraints

| Area | Constraint | Notes |
|---|---|---|
| Runtime | Node.js `>= 22` | Use built-in `fetch`, `WebSocket`, `zlib`, `node:test`. **Zero external npm runtime dependencies.** |
| License | MIT compliant | Never copy closed-source, unlicensed, or incompatible-license (e.g. GPL/AGPL) code; if reusing permissive MIT-compatible code, retain original copyright/license notices and attribute the source. |
| Injection Layer | Vanilla JS + CSS via CDP | `src/cdp.js` assembles `RUNTIME_PARTS` (`src/runtime/*.js` + `src/ui-runtime.js`) and `STYLE_PARTS` (`src/style.css` + `src/styles/*.css`) and injects into Antigravity renderer windows. |
| Sidecar UI | Native Node HTTP + Single-Response Assembled HTML | `sidecars/studio/main.mjs` + `server/*.mjs` assemble `ui/index.template.html`, `ui/styles/*.css`, and `ui/scripts/*.js` via `readStudioHtml()`; `sidecars/studio/index.html` is kept as a static bilingual restart-transition fallback for pre-restart legacy processes. |
| Windows Installer | `.NET Framework 4.x` (`csc.exe`) | **Strict C# 5 syntax only** in `installer/**/*.cs` and `scripts/WindowsFileAction.cs`. |
| Branching | Base off `dev`, target `dev` | Never open feature/fix PRs directly against `main` (`main` is the release branch). |

## Repository Map

> Before editing a feature, consult [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the system dataflow diagram and the feature-to-file module map.

```text
docs/
  ARCHITECTURE.md     System architecture diagram, assembly manifests, and feature-to-file module map
src/
  cdp.js              CDP discovery/injection, DEFAULT_CONFIG, CONFIG_VALIDATORS, sanitizeConfig, REMOVE_EXPRESSION
  ui-runtime.js       Slim renderer runtime orchestrator (mounts modular parts & exports clearRuntimeDom)
  runtime/*.js        Modular renderer domains (dock, hud, periodic, effort, thought-translation, quota-retry, menus, etc.)
  style.css           Base theme tokens & palette entry
  styles/*.css        Ordered domain stylesheets assembled via cdp.STYLE_PARTS
  *-core.js           Pure logic modules (usage, effort, periodic, i18n, ai-translate, ripple, mascot, notify, scripts, sidecar, watcher, quota-retry, stream-steps, fork)
  inject.js / remove.js   Manual inject / remove / watcher entrypoints
  lifecycle.js        Cross-platform single-instance lock & PID ownership checks
plugin/mcp-host.js    Antigravity native MCP host (single-instance CDP watcher lifecycle)
sidecars/studio/      Sidecar HTTP backend (main.mjs + server/*.mjs), assembled UI (ui/index.template.html + ui/styles/*.css + ui/scripts/*.js), and static pre-restart transition fallback (index.html)
skills/               Built-in Antigravity skills (studio-doctor, studio-setup, studio-notify, studio-translation-protect)
locales/              Multi-language packs (zh-CN + manifest bundled; other locales fetched on demand)
installer/            Windows C# 5 installer sources (setup/Program.cs, common/CdpClient.cs, common/MiniJson.cs)
scripts/              Build, locale pack, changelog, hook, and ops scripts
test/                 Domain-named node:test suite (test/*.test.mjs), shared helpers (test/helpers/), and hygiene gates (test/gates/)
```

## Verification Commands

Always run these before opening or updating a PR:

```bash
node --check src/cdp.js && node --check src/ui-runtime.js
npm run test:gates
npm run test:fast
npm test
# Required when touching installer/**/*.cs or scripts/WindowsFileAction.cs:
npm run build:installer
```

For any change touching runtime JS, CSS, CDP, or Sidecar behavior, unit tests with mocked DOM are **not** sufficient on their own—verify the real flow end-to-end inside a live Google Antigravity window, including disabling/removing the plugin to confirm clean teardown.

## Never Rules (Strict Guardrails)

### Dependencies, License & Security
- **Never** add external npm runtime dependencies (`dependencies` in `package.json`).
- **Never** copy closed-source, unlicensed, or incompatible-license (e.g. GPL/AGPL) code. When reusing code from another permissive (MIT/BSD/ISC) open-source project, preserve its original copyright/license notice and credit the source in the PR.
- **Never** expose or inject API keys, webhook URLs, or secrets into renderer pages, logs, or `config.example.json`. Keep credentials isolated in the local `plugin_data` directory.
- **Never** bypass host security checks or remove third-party plugin protection rules from `i18n-compat.json`.

### CSS & Renderer Performance
- **Never** write unscoped or document-level `:has(...)` selectors in `src/style.css` or `src/styles/*.css` (e.g., `*:has(...)`, `div:has(...)`), wildcard `:has(... *)`, or high-frequency attribute `:has([role="..."])` (Blink indexes `HasInvalidationSet` by attribute name; PDF.js text-layer spans and large DOM trees can freeze the renderer).
- **Never** write wildcard `* { scrollbar-width }` rules. Use targeted JS `data-ag-cs-*` attributes with scoped selectors instead.
- **Never** benchmark `:has()` CSS A/B performance in a renderer window that previously loaded broad `:has()` rules without a full restart—Blink's `AncestorsOrSiblingsAffectedByHas` DOM flags are sticky until process restart.

### Host DOM, Runtime & Test Invariants
- **Never** add unguarded or always-on host injections: every DOM, CSS, or behavioral injection must be explicitly bound to a config toggle (wired through `DEFAULT_CONFIG`, `CONFIG_VALIDATORS`, Studio settings, runtime guards, and `REMOVE_EXPRESSION`), and turning off the toggle or disabling the plugin must cleanly restore native host behavior.
- **Never** move Antigravity's React-managed DOM nodes or mutate inline `style` directly on `[data-testid="sidecar-iframe-slot"]` (causes React reconciliation conflicts; use custom `data-*` attributes + CSS variables + `!important` overrides).
- **Never** break the file-menu / `isOwnPluginNode` boundary checked by `test/file-link-action.test.mjs` in `src/runtime/chat-actions.js` and `src/ui-runtime.js`.
- **Never** use `window.electronNative.revealInFilePicker` (it silently no-ops).
- **Never** forget `fs.realpathSync.native(...)` when comparing temp directory paths in Windows tests (avoids `RUNNER~1` 8.3 short-path mismatches on CI).
- **Never** let `buildConfigScriptExpression` / refresh expressions in `src/cdp.js` exceed the 3072-character budget checked by `test/cdp-watcher.test.mjs` and `test/dual-ring-quota-hud.test.mjs` (keep host-only config keys out of renderer refresh payloads).

### C# Installer & Compatibility
- **Never** use C# 6+ syntax in `installer/**/*.cs` or `scripts/WindowsFileAction.cs` (no `$""` string interpolation, `?.`, `??=`, expression-bodied `=>` members, target-typed `new()`, or pattern matching)—it breaks compilation under Windows `.NET Framework 4.x csc.exe`.

### UI Copy & Documentation
- **Never** use hype marketing phrases or emoji-cluttered headings in user-facing UI, READMEs, or Release notes.
- **Never** edit `CHANGELOG.md` entries for `v2.1.0 (Upstream)` or earlier upstream history.
- **Never** add, delete, or rename modular source files (`src/runtime/*`, `src/styles/*`, `src/*-core.js`, `sidecars/studio/server/*`, `sidecars/studio/ui/*`) or change assembly/dataflow architecture without updating [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (verified by `npm run test:gates`).
- **Never** cram nested bordered cards, heavy dark full-width toasts, or metadata-truncating native `<select>` dropdowns into the narrow (`~220px`) Studio sidecar; follow flat Claude aesthetics (`1px` hairline dividers, generous whitespace, theme-adaptive glass pill toasts).

## Branch & PR Expectations

- Always branch from `dev` and open PRs targeting `dev`.
- Follow Conventional Commits for PR titles (`feat:`, `fix:`, `perf:`, `i18n:`, `refactor:`, `docs:`, `test:`, `chore:`). Commit granularity inside a PR is flexible.
- Disclose AI assistance in the PR template and ensure the diff has been reviewed and verified.
