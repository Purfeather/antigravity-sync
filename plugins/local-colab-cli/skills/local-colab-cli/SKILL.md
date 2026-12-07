---
name: local-colab-cli
description: >-
  Operate Google Colab GPUs/TPUs/CPUs on Windows via the locally installed official
  `google-colab-cli` (`colab.exe`) and the bundled Colab Monitor plugin. Check multi-account
  compute unit (CU) balances, monthly refresh dates, burn rates, and active GPU/TPU sessions;
  switch between multiple Google accounts without re-authenticating; safely stop idle VMs;
  and run remote Python/shell or training jobs without leaking compute units.
---

# Local Colab CLI & Monitor (Windows)

This skill pairs the **Colab Monitor** Antigravity Sidecar plugin (`local-colab-cli`) with the external, decoupled official `google-colab-cli` binary so you always receive upstream official updates.

## 1. Locate `colab.exe` & Check Multi-Account Status

Always resolve `colab.exe` dynamically via [scripts/find-colab.ps1](./scripts/find-colab.ps1) rather than assuming `colab` is on the current shell `PATH`:

1. `$env:COLAB_CLI_PATH` (explicit override)
2. `PATH` (applications named `colab`)
3. `$env:UV_TOOL_BIN_DIR\colab.exe`
4. The last valid `colabPath` from the shared locator cache
5. `~/.local/bin`, followed by `google-colab-cli/Scripts` under `%APPDATA%\uv\tools`, `~/.local/share/uv/tools`, and `~/.local/pipx/venvs` in that order

The monitor finds `uv` via `UV_PATH`, then `PATH`, cached `uvPath`, `~/.local/bin`, and `~/.cargo/bin`. On Unix, virtual environments use `bin` and both searches also check `/usr/local/bin` last.

The script and monitor share `%USERPROFILE%\.gemini\antigravity\plugin_data\local-colab-cli\locator-cache.json`. Each lookup checks that the file still exists. A changed path updates its own cache field atomically. A missing or damaged cache falls through to standard directories. Standalone preview only reads the cache.

Quick multi-account quota, refresh-date, CLI version, and active-session check:

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\local-colab-cli\skills\local-colab-cli\scripts\colab-status.mjs"
# Append --json for structured JSON output
# Append --check-update to query PyPI for newer official google-colab-cli versions
```

Use the monitor’s upgrade action to update the detected installation. If `<root>/bin/colab.exe` has a sibling `<root>/uv-tools` directory, the monitor supplies both directories to uv. Explicit `UV_TOOL_DIR` and `UV_TOOL_BIN_DIR` settings take precedence individually. For a standard installation with uv on `PATH`, run:

```powershell
uv tool install -U google-colab-cli
```

## 2. Authentication, Multi-Account Switching & Refresh Dates

- **Never use `colab auth` for local CLI login**:
  - `colab auth -s <name>` ONLY injects GCP credentials into a running remote VM kernel (interactive TTY; agents must never invoke it).
  - **Recommended multi-account setup**: Bind your Google accounts inside the **Colab Monitor** sidebar panel (`账号` -> `+ 添加账号`). Tokens are encrypted locally via Windows DPAPI (`%USERPROFILE%\.gemini\antigravity\plugin_data\local-colab-cli\tokens.dpapi`), never stored in plaintext.
  - **1-click account switch**: Switch in the **Colab Monitor** panel or via `colab-status.mjs --switch <alias-or-id>` (never switch silently if the previous account still has active GPU sessions — confirm first). Switching syncs the active token to `google-colab-cli` and swaps `~/.config/colab-cli/sessions.json` automatically.
  - **Single-account CLI fallback**: `colab logout` clears the cached OS keyring token; the next `colab usage` runs Google's copy-paste OAuth2 login flow. Verify active identity with `colab whoami`.
- **Quota vs. Refresh Dates**:
  - Colab's `ccu-info` / `colab usage` API only returns `Current balance`, `Usage rate`, and `Active assignments` — it does **not** return monthly grant dates or 90-day expiry timestamps.
  - Configure each account's monthly billing/reset day (1–31) once in **Colab Monitor** to track next grant countdowns alongside the 90-day unit expiry reminder.

## 3. Core Mental Model & Non-Interactive Rules

- **Session = remote billing VM + persistent Jupyter kernel**: `colab new` allocates a billing VM; `colab stop` terminates it and stops CU burn.
- **Persistent kernel state**: Consecutive `colab exec` calls in the same session share memory/variables until `colab restart-kernel` or `colab stop`.
- **Remote working directory**: Defaults to `/content`; prefer explicit `/content/...` paths for uploads/downloads.
- **Never run TTY-blocking commands from an Agent**: Do NOT call `colab repl`, bare `colab ssh` (without `-- CMD`), `colab auth`, or `colab drivemount`.

## 4. Standard Workflows

### One-Shot Script (Preferred — Auto-Stops VM Even on Error)
```powershell
$colab = & "$env:USERPROFILE\.gemini\config\plugins\local-colab-cli\skills\local-colab-cli\scripts\find-colab.ps1"
& $colab run --gpu A100 --high-mem --timeout 0 train.py arg1 arg2
```
- Pass `--timeout 0` for long training/eval runs (default idle-output timeout is 30s).
- `colab run` writes CLI status to `stderr` and script output to `stdout`.

### Persistent Multi-Step Session
1. **Allocate a named session (`-s <name>`)**:
   ```powershell
   & $colab new -s train --gpu A100 --high-mem
   ```
   - Supported `--gpu`: `T4`, `L4`, `G4`, `A100`, `H100`; `--tpu`: `V5E1`, `V6E1`; omit for CPU.
   - **Pitfall**: Verify actual VRAM with `nvidia-smi` before heavy training (A100 80GB requires `--high-mem`).
2. **Install packages & transfer files**:
   ```powershell
   & $colab install -s train unsloth
   & $colab upload -s train local_data.jsonl /content/data.jsonl
   & $colab download -s train /content/output_model.gguf .\output_model.gguf
   ```
3. **Run Python or single-shot Shell commands**:
   ```powershell
   & $colab exec -s train -f script.py
   & $colab exec -s train --env KEY=VALUE -f script.py
   & $colab ssh -s train -- "nvidia-smi --query-gpu=name,memory.total --format=csv,noheader"
   ```
4. **Attach in browser without allocating a second VM**:
   ```powershell
   & $colab url -s train --open
   ```
5. **Inspect status & logs**:
   ```powershell
   & $colab status -s train
   & $colab log -s train -n 20
   ```

## 5. Compute-Unit (CU) Safety Rules

1. At task completion, run `colab stop -s <name>` only for the session this task created. Refresh Colab Monitor and verify that this specific session’s endpoint has disappeared from a successfully retrieved assignments list. Use `colab stop --all` only when the user explicitly asks to stop every session on that account.
2. **Confirm before expensive accelerators**: Before launching `A100` (~5.4–8.5 CU/hr) or `H100` (~18 CU/hr), check current balance via `colab-status.mjs` and state the GPU type and estimated duration to the user.
3. **Checkpoint long jobs**: Persist checkpoints/artifacts to downloadable paths or user-mounted Drive periodically so backend preemption never loses training progress.
4. **Recovery**:
   - On `401`/`404`/`Session not found`: run `colab sessions` to prune stale local entries and `colab whoami` to verify auth.
   - On hung kernel: `colab restart-kernel -s <name>` (keeps VM) or `colab stop -s <name>` and recreate.
