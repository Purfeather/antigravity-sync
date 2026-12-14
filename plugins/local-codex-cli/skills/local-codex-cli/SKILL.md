---
name: local-codex-cli
description: >-
  Use this skill whenever the user asks to invoke local Codex CLI on Windows,
  resume a previous Codex session to reuse codebase context/memory, check Codex
  quota/reset cards/working status, or redeem a Codex reset card
  (e.g., "让 Codex CLI 审查", "用 codex review", "call codex exec", "继续上次 Codex 会话",
  "resume codex session", "复用 Codex 记忆", "查看 Codex 额度/重置卡/工作状态").
  Solves PATH discovery for Codex Desktop / MSIX installs, UTF-8 prompt piping in PowerShell,
  read-only review vs workspace-write flags, multi-turn session reuse via `codex exec resume`,
  live app-server rate-limit & reset-credit queries, and clean output capture.
---

# Local Codex CLI & Monitor (Windows)

On Windows machines with OpenAI Codex Desktop installed, bare `codex` is often **not** on `PATH` and running `codex` interactively hangs in agent terminals. Follow this runbook to locate and invoke `codex.exe` reliably in non-interactive `exec` mode, reuse sessions across multi-turn review/fix workflows via `codex exec resume`, or query live quota, reset cards, and working status.

## 1. Locate `codex.exe`

Always resolve the executable dynamically using [scripts/find-codex.ps1](./scripts/find-codex.ps1) (or the fallback order below) rather than assuming `codex` is on `PATH`:

1. `Get-Command codex` (if globally installed via `@openai/codex` or added to `PATH`)
2. Newest `$env:LOCALAPPDATA\OpenAI\Codex\bin\*\codex.exe` (Codex Desktop bundled CLI)
3. Newest `C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe` (MSIX / Store bundle fallback)

Quick check (version + login status + live quota + reset cards + working status):
```powershell
node "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\codex-status.mjs"
# Append --json for structured output (includes recent sessions and their session IDs)
```
If `loggedIn` is `false`, stop and ask the user to sign in via Codex Desktop or `codex login` (never bypass authentication).

## 2. Standard Invocation Patterns

### Persistence Policy (`--ephemeral` vs Persistent Sessions)

- **Tasks that may have follow-ups, multi-turn edits, or iterative testing** (code review, architecture/plan design, bug triage, refactoring, test-fix loops): **omit `--ephemeral` by default** so Codex persists the rollout to `~/.codex/sessions`. Always extract and record the printed `session id: <uuid>` from stdout/stderr and report it back to the caller or user so subsequent turns can reuse the session via `codex exec resume`.
- **Strictly one-off stateless tasks** (single translation, quick syntax/format check, isolated question with no follow-up expected): pass `--ephemeral` to avoid cluttering local session history.

### A. Read-Only Code / Plan / Compliance Review (Recommended Default)

Use `codex exec -s read-only` (without `--ephemeral` for multi-turn workflows), **pipe the prompt via UTF-8 stdin (`-`)**, write the clean final report to `-o $outFile`, and capture `session id` from the CLI banner:

```powershell
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$codex = & "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"
$outFile = Join-Path $env:TEMP "codex-review-$(Get-Date -Format 'yyyyMMdd-HHmmss').md"

$prompt = @'
请对当前仓库的未提交改动（或指定文件）做一次严格审查，按 P1 / P2 / P3 分级列出真实问题、文件路径与行号、以及修复建议。不要修改任何文件。
'@

# Omit --ephemeral by default so Turn 2 can resume this session; add --ephemeral only for one-off stateless runs.
# Do NOT wrap the left pipeline in (...) or pipe to Out-String directly — unparenthesized Tee-Object streams live progress to the task log while still capturing $log.
$prompt | & $codex exec -s read-only --color never -C "D:\path\to\repo" -o $outFile - 2>&1 | Tee-Object -Variable log
$exitCode = $LASTEXITCODE
$logText = ($log | Out-String)
$sidMatch = [regex]::Match($logText, 'session id:\s*([0-9a-f-]+)', 'IgnoreCase')
$sessionId = if ($sidMatch.Success) { $sidMatch.Groups[1].Value } else { '' }
Write-Host "EXIT_CODE=$exitCode"
Write-Host "SESSION_ID=$sessionId"
Write-Host "OUTFILE=$outFile"
```

Then read `$outFile` with `read_file` to inspect the full untruncated review, and keep `$sessionId` in your response/notes so the next turn can continue without re-reading the entire codebase.

#### Post-Review Handoff (Proactive Next-Step Prompt)

Whenever a read-only review finishes with a valid `$sessionId` and actionable findings, always include the `$sessionId` in your summary and **proactively offer the user explicit options** before stopping:
1. **In-place `resume` the same Codex session** (escalated to `-s workspace-write` via Section 2.E) to fix the agreed findings directly while reusing its codebase context and Prompt Cache;
2. Have the current agent apply the fixes instead;
3. Keep the review report only (no edits).

Never escalate a resumed session to `-s workspace-write` without the user's explicit choice.

### B. Built-in Git Diff Review (`codex exec review`)

For a fast review of uncommitted changes, a branch diff, or a commit:

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::new($false)
$codex = & "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"
$outFile = Join-Path $env:TEMP "codex-diff-review.md"

Set-Location "D:\path\to\repo"
# Omit --ephemeral if you may follow up on the review findings via `codex exec resume`; add --ephemeral for one-off checks.
& $codex exec review --uncommitted --color never -o $outFile 2>&1 | Tee-Object -Variable log
$exitCode = $LASTEXITCODE
$logText = ($log | Out-String)
$sidMatch = [regex]::Match($logText, 'session id:\s*([0-9a-f-]+)', 'IgnoreCase')
Write-Host "EXIT_CODE=$exitCode"
Write-Host "SESSION_ID=$(if ($sidMatch.Success) { $sidMatch.Groups[1].Value } else { '' })"
```

> **Flag gotcha**: `codex exec review` does **not** accept `-s` or `-C`. Always `Set-Location` to the repo first, or use `codex exec -s read-only -C <dir> -` when you need custom review instructions plus explicit sandbox control.

### C. Model & Reasoning Effort Selection

- By default, **omit `-m`** so Codex uses the user's configured default in `%USERPROFILE%\.codex\config.toml`.
- Override only when requested or needed:
  - `-m <model_name>`
  - `-c 'model_reasoning_effort="high"'` (or `"medium"` / `"low"` for quick checks)

### D. Delegating Edits (Only When User Explicitly Wants Codex to Edit)

- Use `-s workspace-write` (never `--dangerously-bypass-approvals-and-sandbox` unless explicitly requested in an externally sandboxed environment).
- If a prior `read-only` review session already exists for the same repo/task, prefer **resuming that `session id`** (Section 2.E) instead of starting from scratch.
- Inspect `git diff` and run tests yourself after Codex exits.

### E. Reusing an Existing Session (`codex exec resume`)

When continuing work in the same repository (e.g., Turn 1 `read-only` review → Turn 2 `workspace-write` fix → Turn 3 verification/re-test), resume the recorded `<session_id>` to preserve Codex's codebase understanding and maximize Prompt Cache reuse.

#### Verified Flag Placement (`codex-cli 0.171.0-alpha.13.2`)

`codex exec resume [OPTIONS] [SESSION_ID] [PROMPT]` splits flags between the parent `exec` command and the `resume` subcommand:

| Flag | Placement | Notes |
| :--- | :--- | :--- |
| `-s` / `--sandbox`, `-C` / `--cd`, `--color` | **MUST go BEFORE `resume`** | Placing `-s`, `-C`, or `--color` *after* `resume` fails immediately with `error: unexpected argument` (exit code `2`). |
| `--add-dir`, `-p` / `--profile`, `--approve-for-me` | **MUST go BEFORE `resume`** | Parent `codex exec` options only. |
| `-o` / `--output-last-message`, `-m` / `--model`, `-c` / `--config`, `-i` / `--image`, `--json`, `--ephemeral`, `--skip-git-repo-check`, `--output-schema`, `--worktree`, `--trust` | **Accepted AFTER `resume`** (and global flags also work before `resume`) | `-c 'sandbox_mode="workspace-write"'` also works after `resume` if you already `Set-Location` to the repo, though putting `-s` and `-C` before `resume` is clearer and consistent. |
| `--last`, `--all` | **AFTER `resume` only** | `--last` picks the most recent session for the current `cwd` (`--all` disables `cwd` filtering). Prefer explicit `<session_id>` over `--last`. |
| `-` (stdin prompt) | **Positional `[PROMPT]` AFTER `<session_id>`** | Reads UTF-8 prompt from stdin. |

#### Standard PowerShell Template (Same-Sandbox Follow-Up)

```powershell
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$codex = & "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"
$sessionId = "<session_id>"
$outFile = Join-Path $env:TEMP "codex-resume-$(Get-Date -Format 'yyyyMMdd-HHmmss').md"

$prompt = @'
基于刚才的审查结果，请进一步确认第 2 条 P1 问题是否会影响并发场景，只做分析不要改文件。
'@

$prompt | & $codex exec -s read-only -C "D:\path\to\repo" --color never resume $sessionId -o $outFile -
```

#### Escalating Turn 1 `read-only` Review → Turn 2 `workspace-write` Implementation

Verified empirically on `codex-cli 0.171.0-alpha.13.2`: passing `-s workspace-write` and `-C "<repo>"` **before `resume`** safely switches the resumed session's sandbox from `read-only` to `workspace-write [workdir, /tmp, $TMPDIR]` on the exact same `<session_id>`:

```powershell
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$codex = & "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"
$sessionId = "<session_id_from_turn_1>"
$outFile = Join-Path $env:TEMP "codex-fix-$(Get-Date -Format 'yyyyMMdd-HHmmss').md"

$prompt = @'
你刚才已经完成了审查。现在请按你提出的 P1/P2 修复方案直接修改代码，补充对应的单元测试，并运行测试确认全部通过。完成后汇报修改的文件清单和测试结果。
'@

# `-s workspace-write`, `-C`, and `--color never` MUST appear before `resume`!
$prompt | & $codex exec -s workspace-write -C "D:\path\to\repo" --color never resume $sessionId -o $outFile -
```

> **Branching alternative (`codex exec fork`)**: If you want to test an alternative fix starting from a completed review session without mutating the original session history, use `codex exec -s workspace-write -C "D:\path\to\repo" --color never fork $sessionId -o $outFile -`.

#### When to `resume` vs When to Start a Fresh Session

- **Use `resume` when**:
  - Staying in the **same repository and task thread** (review → fix → re-review, iterative bug fixing, incremental test refinement).
  - You want to reuse files Codex already read and benefit from Prompt Cache hits instead of re-paying discovery tokens and latency.
- **Start a fresh session when**:
  - Switching to an **unrelated repository or task** (mixing contexts degrades accuracy and wastes tokens).
  - The existing session's **context has grown very large or noisy** (e.g., many failed tool attempts, drifted assumptions, or massive token history where a clean prompt with a short summary is faster and cheaper).
  - Turn 1 was run with `--ephemeral` (no rollout file exists on disk to resume).

### F. Archiving & Cleaning Up Persistent Sessions (`codex delete` / `codex archive`)

Because non-ephemeral sessions persist rollout files (`.jsonl` / `.jsonl.zst`) **and** SQLite indexes (`state_*.sqlite`, `thread_history_*.sqlite`), **always use Codex's official commands** instead of manually deleting files under `~/.codex/sessions/`.

> **Post-Task Cleanup Reminder**: When a persistent `codex exec` review/fix workflow concludes (whether after the resumed fix is verified, or if the user decides no further turns are needed), **proactively remind the user** that the persistent Codex CLI session (`<session_id>`) is still on disk and ask if they would like to delete (`codex delete --force <session_id>`) or archive (`codex archive <session_id>`) it—or preview older `codex_exec` sessions with `scripts/codex-cleanup.mjs`. Only execute deletion after the user confirms.

#### 1. Single-Session Cleanup (After a Multi-Turn Task Is Complete)

```powershell
$codex = & "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\find-codex.ps1"

# Permanently delete a finished session (non-interactive; --force requires a UUID)
& $codex delete --force <session_id>

# Or archive (hide from active list while keeping it recoverable)
& $codex archive <session_id>
# Restore later if needed:
& $codex unarchive <session_id>
```

#### 2. Safe Batch Cleanup of Stale `codex exec` Sessions

Use the bundled [scripts/codex-cleanup.mjs](./scripts/codex-cleanup.mjs) helper. It defaults to **dry-run preview** and **only targets `codex_exec` sessions** (never touches Codex Desktop / `vscode` chats, subagent threads, pinned sessions, or sessions modified within the last 60 seconds):

```powershell
# 1. Dry-run preview: list codex_exec sessions older than 7 days (safe, deletes nothing)
node "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\codex-cleanup.mjs" --days 7

# 2. After confirming the preview list, execute permanent deletion via official `codex delete --force`
node "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\codex-cleanup.mjs" --days 7 --apply

# Archive instead of deleting:
node "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\codex-cleanup.mjs" --days 7 --mode archive --apply

# Clean a single explicit session UUID:
node "$env:USERPROFILE\.gemini\config\plugins\local-codex-cli\skills\local-codex-cli\scripts\codex-cleanup.mjs" --id <session_id> --apply
```

## 3. Quota, Reset Cards & Sidecar Panel

- **Sidecar UI**: This plugin bundles the **Codex Monitor** Aux Pane sidecar (`sidecars/monitor`), which displays live subscription quota rings, reset countdowns, banked reset card counts/expiration dates, safe two-step reset card redemption, active CLI jobs, and a `codex_exec`-only session manager with safe single/batch manual deletion (`codex delete --force`).
- **CLI Status Query**: Run `codex-status.mjs` (or with `--json`) to read live `account/rateLimits/read` data and active working state.
- **Redeeming a Reset Card**: **NEVER** redeem a reset card automatically without explicit user confirmation. Always show the current used/remaining percentage and card expiry first, and only run `--redeem --confirm` (or let the user click confirm in the Codex Monitor panel) after they explicitly confirm.

## 4. Critical Pitfalls & Operational Rules

1. **Use UTF-8 for native CLI pipes**: Set `$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)` when piping prompt text to Codex and reading its output.
2. **Never run bare `codex` without `exec`**: Bare `codex` launches an interactive TUI and will hang until killed.
3. **Never pass long/Chinese prompts as raw CLI positional arguments**: Use stdin (`-`) with a single-quoted here-string (`@' ... '@`) or `Get-Content -Raw -Encoding UTF8 prompt.txt | & $codex exec ... -` to avoid PowerShell quoting/escaping bugs.
4. **Always use `-o <file>` and unparenthesized `Tee-Object` for live logs**: Codex prints intermediate tool logs to stdout/stderr; `-o` writes the clean final message directly to disk without truncation. Avoid `$log = (... 2>&1) | Out-String` or `(... 2>&1) | Tee-Object` (outer parentheses buffer everything in memory until `codex.exe` exits, making background task logs appear empty). Stream with `... 2>&1 | Tee-Object -Variable log`, capture `$exitCode = $LASTEXITCODE`, then regex-match `($log | Out-String)`.
5. **Expect 1–5 minutes for deep reviews/refactors**: When calling `run_command`, pass `WaitMsBeforeAsync: 5000` and `NotificationTimeoutSeconds: 300` (or `600` for large diffs), then wait reactively for completion — do **not** poll in a loop.
6. **Non-Git directories**: Add `--skip-git-repo-check` if the target directory is not inside a Git repository.
7. **`resume` flag placement trap**: `-s`, `-C`, and `--color` belong to `codex exec` and **must be placed before `resume`**. Putting them after `resume` causes an immediate CLI parse error (exit code `2`).
8. **Cannot resume `--ephemeral` sessions**: Sessions started with `--ephemeral` are not persisted to disk (`no rollout found`). Omit `--ephemeral` whenever follow-up turns are possible, and always extract & pass back the `session id`.
9. **Never rely on `--last` in multi-session workflows**: `--last` filters by current `cwd` (unless `--all` is passed) and can accidentally resume a different terminal's or Codex Desktop's newer session. Always pass the explicit `<session_id>` UUID.
10. **Explicit authorization before escalating sandbox on `resume`**: Only switch a resumed `read-only` session to `-s workspace-write` when the user explicitly asks Codex to edit code, and always inspect `git diff` and run tests independently afterward.
11. **Do not endlessly resume bloated sessions**: If a session accumulates huge context or gets stuck in a loop, start a fresh session with a concise summary rather than paying high per-turn context overhead.
12. **Never manually delete `~/.codex/sessions/*.jsonl*` files**: Always clean up sessions via official `codex delete --force <uuid>`, `codex archive <uuid>`, or `scripts/codex-cleanup.mjs` so SQLite indexes stay consistent. Always run `codex-cleanup.mjs` in dry-run preview mode and confirm with the user before passing `--apply` for batch deletion.
13. **Verify findings independently**: Treat Codex's output as a peer review; read the cited files and confirm each finding before applying fixes.
14. **Close the loop after review and after completion**: After a read-only review with findings, proactively offer the option to `resume` the same `<session_id>` with `-s workspace-write` to fix in place; once the overall Codex CLI task wraps up, proactively remind the user that the persistent session can be deleted or archived via official cleanup commands.
