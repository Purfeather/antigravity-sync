---
name: local-codex-cli
description: >-
  Use this skill whenever the user asks to invoke local Codex CLI on Windows,
  check Codex quota/reset cards/working status, or redeem a Codex reset card
  (e.g., "让 Codex CLI 审查", "用 codex review", "call codex exec", "查看 Codex 额度/重置卡/工作状态").
  Solves PATH discovery for Codex Desktop / MSIX installs, UTF-8 prompt piping in PowerShell,
  read-only review vs workspace-write flags, live app-server rate-limit & reset-credit queries,
  and clean output capture.
---

# Local Codex CLI & Monitor (Windows)

On Windows machines with OpenAI Codex Desktop installed, bare `codex` is often **not** on `PATH` and running `codex` interactively hangs in agent terminals. Follow this runbook to locate and invoke `codex.exe` reliably in non-interactive `exec` mode, or query live quota, reset cards, and working status.

## 1. Locate `codex.exe`

Always resolve the executable dynamically using [scripts/find-codex.ps1](./scripts/find-codex.ps1) (or the fallback order below) rather than assuming `codex` is on `PATH`:

1. `Get-Command codex` (if globally installed via `@openai/codex` or added to `PATH`)
2. Newest `$env:LOCALAPPDATA\OpenAI\Codex\bin\*\codex.exe` (Codex Desktop bundled CLI)
3. Newest `C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe` (MSIX / Store bundle fallback)

Quick check (version + login status + live quota + reset cards + working status):
```powershell
node "C:\Users\Administrator\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\codex-status.mjs"
# Append --json for structured output
```
If `loggedIn` is `false`, stop and ask the user to sign in via Codex Desktop or `codex login` (never bypass authentication).

## 2. Standard Invocation Patterns

### A. Read-Only Code / Plan / Compliance Review (Recommended Default)

Use `codex exec -s read-only --ephemeral` and **pipe the prompt via UTF-8 stdin (`-`)**, writing the clean final report to a file with `-o`:

```powershell
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$codex = & "C:\Users\Administrator\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"
$outFile = Join-Path $env:TEMP "codex-review-$(Get-Date -Format 'yyyyMMdd-HHmmss').md"

$prompt = @'
请对当前仓库的未提交改动（或指定文件）做一次严格审查，按 P1 / P2 / P3 分级列出真实问题、文件路径与行号、以及修复建议。不要修改任何文件。
'@

$prompt | & $codex exec -s read-only --ephemeral --color never -C "D:\path\to\repo" -o $outFile -
```

Then read `$outFile` with `read_file` to inspect the full untruncated review.

### B. Built-in Git Diff Review (`codex exec review`)

For a fast review of uncommitted changes, a branch diff, or a commit:

```powershell
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$codex = & "C:\Users\Administrator\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"
$outFile = Join-Path $env:TEMP "codex-diff-review.md"

Set-Location "D:\path\to\repo"
& $codex exec review --uncommitted --ephemeral --color never -o $outFile
# Alternatives: --base main  |  --commit <SHA>
```

> **Flag gotcha**: `codex exec review` does **not** accept `-s` or `-C`. Always `Set-Location` to the repo first, or use `codex exec -s read-only -C <dir> -` when you need custom review instructions plus explicit sandbox control.

### C. Model & Reasoning Effort Selection

- By default, **omit `-m`** so Codex uses the user's configured default in `%USERPROFILE%\.codex\config.toml`.
- Override only when requested or needed:
  - `-m <model_name>`
  - `-c 'model_reasoning_effort="high"'` (or `"medium"` for quick checks)

### D. Delegating Edits (Only When User Explicitly Wants Codex to Edit)

- Use `-s workspace-write` (never `--dangerously-bypass-approvals-and-sandbox` unless explicitly requested in an externally sandboxed environment).
- Inspect `git diff` and run tests yourself after Codex exits.

## 3. Quota, Reset Cards & Sidecar Panel

- **Sidecar UI**: This plugin bundles the **Codex Monitor** Aux Pane sidecar (`sidecars/monitor`), which displays live subscription quota rings, reset countdowns, banked reset card counts/expiration dates, safe two-step reset card redemption, and active CLI/Desktop working status.
- **CLI Status Query**: Run `codex-status.mjs` (or with `--json`) to read live `account/rateLimits/read` data and active working state.
- **Redeeming a Reset Card**: **NEVER** redeem a reset card automatically without explicit user confirmation. Always show the current used/remaining percentage and card expiry first, and only run `--redeem --confirm` (or let the user click confirm in the Codex Monitor panel) after they explicitly confirm.

## 4. Critical Pitfalls & Operational Rules

1. **Always set UTF-8 encoding before piping Chinese prompts**: PowerShell 5.1/7 piping without `[Console]::InputEncoding = [System.Text.Encoding]::UTF8` can corrupt CJK text under GBK/CP936.
2. **Never run bare `codex` without `exec`**: Bare `codex` launches an interactive TUI and will hang until killed.
3. **Never pass long/Chinese prompts as raw CLI positional arguments**: Use stdin (`-`) with a single-quoted here-string (`@' ... '@`) or `Get-Content -Raw -Encoding UTF8 prompt.txt | & $codex exec ... -` to avoid PowerShell quoting/escaping bugs.
4. **Always use `-o <file>` for long reviews**: Codex prints intermediate tool logs to stdout/stderr; `-o` writes the clean final message directly to disk without truncation.
5. **Expect 1–5 minutes for deep reviews**: When calling `run_command`, pass `WaitMsBeforeAsync: 5000` and `NotificationTimeoutSeconds: 300` (or `600` for large diffs), then wait reactively for completion — do **not** poll in a loop.
6. **Non-Git directories**: Add `--skip-git-repo-check` if the target directory is not inside a Git repository.
7. **Verify findings independently**: Treat Codex's output as a peer review; read the cited files and confirm each finding before applying fixes.
