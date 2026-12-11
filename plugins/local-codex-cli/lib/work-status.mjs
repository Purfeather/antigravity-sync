import { execFile } from 'node:child_process';
import { existsSync, openSync, closeSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { formatWindowLabel } from './codex-rpc.mjs';

const execFileAsync = promisify(execFile);

const ACTIVE_SESSION_WINDOW_MS = 35_000;
const TAIL_BYTES = 64 * 1024;
const HEAD_BYTES = 64 * 1024;

/**
 * Inspect active `codex.exe` processes on Windows using PowerShell CIM query.
 * Distinguishes active CLI jobs (`codex exec` / `codex review`) from background Desktop/app-server processes.
 */
export async function inspectCodexProcesses(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    return { desktopRunning: false, activeCliJobs: [], rawProcesses: [] };
  }

  try {
    const psCmd =
      // Windows PowerShell 5.1 otherwise writes redirected output in the console code page.
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
      "Get-CimInstance Win32_Process -Filter \"Name='codex.exe'\" | Select-Object ProcessId, ParentProcessId, CreationDate, CommandLine | ConvertTo-Json -Compress";
    const run = options.execFileFn || execFileAsync;
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { encoding: 'utf8', timeout: 4000, windowsHide: true }
    );

    const trimmed = String(stdout || '').trim();
    if (!trimmed) {
      return { desktopRunning: false, activeCliJobs: [], rawProcesses: [] };
    }

    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : [parsed];

    let desktopRunning = false;
    const activeCliJobs = [];
    const rawProcesses = [];

    for (const proc of list) {
      const pid = Number(proc.ProcessId || 0);
      const cmd = String(proc.CommandLine || '');
      const createdAt = parseCimDate(proc.CreationDate);
      const elapsedSec = createdAt ? Math.max(0, Math.floor((Date.now() - createdAt) / 1000)) : null;

      // Ignore our own short-lived probe if it happens to appear
      if (/app-server\s+--stdio/i.test(cmd) && !/desktop|electron/i.test(cmd)) {
        // Could be Codex Desktop's internal app-server or our brief probe
        desktopRunning = true;
      }

      const mode = classifyCodexCommand(cmd);
      rawProcesses.push({ pid, mode, createdAt, elapsedSec });

      if (mode === 'exec' || mode === 'review' || mode === 'interactive') {
        activeCliJobs.push({
          pid,
          mode,
          cwd: extractCliCwd(cmd),
          sandbox: extractCliSandbox(cmd),
          model: extractCliFlag(cmd, ['-m', '--model']),
          startedAt: createdAt,
          elapsedSec,
        });
      } else if (mode === 'desktop' || mode === 'app-server' || mode === 'exec-server') {
        desktopRunning = true;
      }
    }

    return { desktopRunning, activeCliJobs, rawProcesses };
  } catch {
    return { desktopRunning: false, activeCliJobs: [], rawProcesses: [] };
  }
}

export function classifyCodexCommand(cmd) {
  const s = String(cmd || '');
  if (/(?:^|\s)app-server(?:\s|$)/i.test(s)) return 'app-server';
  if (/(?:^|\s)exec-server(?:\s|$)/i.test(s)) return 'exec-server';
  if (/(?:^|\s)remote-control(?:\s|$)/i.test(s)) return 'app-server';
  if (/(?:^|\s)exec\s+review(?:\s|$)|(?:^|\s)review(?:\s|$)/i.test(s)) return 'review';
  if (/(?:^|\s)(?:exec|e)(?:\s|$)/i.test(s)) return 'exec';
  if (/WindowsApps|OpenAI\\Codex\\bin/i.test(s)) return 'desktop';
  return 'interactive';
}

function extractCliCwd(cmd) {
  const m = String(cmd || '').match(/(?:-C|--cd)\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
  return m ? (m[1] || m[2] || m[3] || null) : null;
}

function extractCliSandbox(cmd) {
  const direct = extractCliFlag(cmd, ['-s', '--sandbox']);
  if (direct) return direct;
  const m = String(cmd || '').match(/(?:^|\s)(?:-c|--config)\s+["']?sandbox_mode\s*=\s*["']?([a-z-]+)["']?/i);
  return m ? m[1] : null;
}

function extractCliFlag(cmd, flags) {
  for (const f of flags) {
    const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|\\s)${escaped}\\s+(?:"([^"]+)"|'([^']+)'|(\\S+))`);
    const m = String(cmd || '').match(re);
    if (m) return m[1] || m[2] || m[3] || null;
  }
  return null;
}

function parseCimDate(val) {
  if (!val) return null;
  if (typeof val === 'number') return val;
  const s = String(val);
  // PowerShell ConvertTo-Json serializes DateTime as "/Date(1796...)/"
  const msMatch = s.match(/\/Date\((\d+)\)\//);
  if (msMatch) return Number(msMatch[1]);
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Scan recent `~/.codex/sessions` JSONL files to extract:
 * - active/recent sessions (cwd, originator, model, state, last activity, token count)
 * - fallback rate_limits snapshot if app-server RPC is unavailable
 */
export function scanCodexSessions(options = {}) {
  const codexHome = options.codexHome || join(homedir(), '.codex');
  const sessionsRoot = join(codexHome, 'sessions');
  const maxSessions = Number(options.maxSessions) || 6;
  const now = options.now || Date.now();

  if (!existsSync(sessionsRoot)) {
    return { sessions: [], activeSessions: [], fallbackRateLimits: null };
  }

  const allFiles = [];
  collectRecentJsonlFiles(sessionsRoot, allFiles);
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const topFiles = allFiles.slice(0, maxSessions);
  const sessions = [];
  let fallbackRateLimits = null;

  for (const fileInfo of topFiles) {
    const parsed = parseSessionFile(fileInfo.path, fileInfo.mtimeMs, now);
    if (!parsed) continue;
    if (!fallbackRateLimits && parsed.rateLimitsSnapshot) {
      fallbackRateLimits = parsed.rateLimitsSnapshot;
    }
    const { rateLimitsSnapshot: _omit, ...publicSession } = parsed;
    sessions.push(publicSession);
  }

  const activeSessions = sessions.filter((s) => s.isActive);
  return { sessions, activeSessions, fallbackRateLimits };
}

function collectRecentJsonlFiles(dir, out, depth = 0) {
  if (depth > 4) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  // Sort directory names descending (e.g. 2026 -> 12 -> 03) so we visit newest dates first
  entries.sort((a, b) => b.name.localeCompare(a.name));

  let dirsVisited = 0;
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // Only descend into the newest few year/month/day folders for speed
      const limit = depth === 0 ? 2 : depth === 1 ? 3 : 5;
      if (dirsVisited >= limit && out.length >= 12) continue;
      dirsVisited++;
      collectRecentJsonlFiles(full, out, depth + 1);
    } else if (entry.name.endsWith('.jsonl')) {
      try {
        const st = statSync(full);
        out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // ignore unreadable file
      }
    }
  }
}

export function parseSessionFile(filePath, mtimeMs, now = Date.now()) {
  try {
    const headText = readSliceUtf8(filePath, 0, HEAD_BYTES);
    const st = statSync(filePath);
    const tailStart = Math.max(0, st.size - TAIL_BYTES);
    const tailText = tailStart === 0 ? headText : readSliceUtf8(filePath, tailStart, TAIL_BYTES);

    const headLines = headText.split(/\r?\n/).filter(Boolean);
    let meta = {};
    for (const line of headLines.slice(0, 5)) {
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'session_meta' && obj.payload) {
          meta = obj.payload;
          break;
        }
      } catch {
        // Fallback: extract key fields if base_instructions made line 1 exceed HEAD_BYTES
        if (line.includes('"session_meta"')) {
          const cwdMatch = line.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          const origMatch = line.match(/"originator"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          const idMatch = line.match(/"id"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          if (cwdMatch || origMatch) {
            try {
              meta = {
                id: idMatch ? JSON.parse(`"${idMatch[1]}"`) : null,
                cwd: cwdMatch ? JSON.parse(`"${cwdMatch[1]}"`) : null,
                originator: origMatch ? JSON.parse(`"${origMatch[1]}"`) : null,
              };
              break;
            } catch {
              // ignore unescape error
            }
          }
        }
      }
    }

    const tailLines = tailText.split(/\r?\n/).filter(Boolean);
    // If we sliced mid-line at tailStart > 0, drop the first partial line
    const cleanTail = tailStart > 0 ? tailLines.slice(1) : tailLines;

    let lastEventKind = 'idle';
    let lastEventTs = mtimeMs;
    let model = null;
    let totalTokens = null;
    let rateLimitsSnapshot = null;

    for (const line of cleanTail) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }

      if (obj.timestamp) {
        const ts = Date.parse(obj.timestamp);
        if (Number.isFinite(ts)) lastEventTs = ts;
      }

      if (obj.type === 'turn_context' && obj.payload?.model) {
        model = obj.payload.model;
      }

      if (obj.type === 'event_msg' && obj.payload) {
        const pt = obj.payload.type;
        if (pt === 'task_complete' || pt === 'turn_aborted') {
          lastEventKind = 'completed';
        } else if (pt === 'agent_reasoning' || pt === 'exec_command_begin') {
          lastEventKind = 'working';
        } else if (pt === 'token_count') {
          const info = obj.payload.info;
          if (info?.total_token_usage?.total_tokens != null) {
            totalTokens = Number(info.total_token_usage.total_tokens);
          }
          if (obj.payload.rate_limits) {
            rateLimitsSnapshot = normalizeJsonlRateLimits(obj.payload.rate_limits, lastEventTs);
          }
        }
      } else if (obj.type === 'response_item' && obj.payload) {
        const pt = obj.payload.type;
        if (pt === 'reasoning' || pt === 'custom_tool_call' || pt === 'function_call') {
          lastEventKind = 'working';
        } else if (pt === 'message') {
          lastEventKind = 'responding';
        }
      }
    }

    const ageMs = Math.max(0, now - mtimeMs);
    const isActive = ageMs <= ACTIVE_SESSION_WINDOW_MS && lastEventKind !== 'completed';

    return {
      id: meta.id || basename(filePath, '.jsonl'),
      cwd: meta.cwd || null,
      projectName: meta.cwd ? basename(meta.cwd) : '未命名工作区',
      originator: meta.originator || 'codex',
      cliVersion: meta.cli_version || null,
      model,
      totalTokens,
      lastEventKind,
      isActive,
      updatedAt: mtimeMs,
      ageSec: Math.floor(ageMs / 1000),
      rateLimitsSnapshot,
    };
  } catch {
    return null;
  }
}

function normalizeJsonlRateLimits(rl, timestampMs) {
  if (!rl || typeof rl !== 'object') return null;
  const normWin = (w) => {
    if (!w) return null;
    const usedPercent = Math.max(0, Math.min(100, Math.round(Number(w.used_percent ?? w.usedPercent ?? 0))));
    const mins = Number(w.window_minutes ?? w.windowDurationMins ?? 0) || null;
    const resetsAtSec = Number(w.resets_at ?? w.resetsAt ?? 0) || null;
    return {
      usedPercent,
      remainingPercent: 100 - usedPercent,
      windowDurationMins: mins,
      windowLabel: formatWindowLabel(mins),
      resetsAt: resetsAtSec ? resetsAtSec * 1000 : null,
    };
  };

  return {
    source: 'jsonl-cache',
    fetchedAt: timestampMs || Date.now(),
    ordinaryUsageAllowed: null,
    planType: rl.plan_type || rl.planType || null,
    limitId: rl.limit_id || rl.limitId || 'codex',
    limitName: rl.limit_name || rl.limitName || null,
    rateLimitReachedType: rl.rate_limit_reached_type || null,
    spendControlReached: rl.spend_control_reached ?? null,
    primary: normWin(rl.primary),
    secondary: normWin(rl.secondary),
    credits: rl.credits
      ? {
          hasCredits: Boolean(rl.credits.has_credits ?? rl.credits.hasCredits),
          unlimited: Boolean(rl.credits.unlimited),
          balance: rl.credits.balance ?? '0',
        }
      : null,
    extraBuckets: [],
    resetCredits: null,
  };
}

function readSliceUtf8(filePath, offset, length) {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = readSync(fd, buf, 0, length, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * Derive a unified human-readable working state from live processes + session activity.
 */
export function summarizeWorkState({ loginStatus, processes, sessionScan }) {
  if (loginStatus && !loginStatus.loggedIn) {
    return {
      state: 'logged_out',
      label: '未登录',
      detail: loginStatus.raw || '请先在 Codex Desktop 或终端执行 codex login',
    };
  }

  const cliJobs = processes?.activeCliJobs || [];
  const activeSessions = sessionScan?.activeSessions || [];

  if (cliJobs.length > 0) {
    const job = cliJobs[0];
    const modeLabel = job.mode === 'review' ? '代码审查中' : 'CLI 执行中';
    const target = job.cwd ? basename(job.cwd) : '本地任务';
    return {
      state: 'working',
      label: modeLabel,
      detail: `${target}${cliJobs.length > 1 ? ` 等 ${cliJobs.length} 个任务` : ''}`,
    };
  }

  if (activeSessions.length > 0) {
    const s = activeSessions[0];
    return {
      state: 'working',
      label: '对话工作中',
      detail: `${s.projectName} (${s.originator})`,
    };
  }

  if (processes?.desktopRunning) {
    return {
      state: 'idle',
      label: '空闲待命',
      detail: 'Codex 后台服务在线',
    };
  }

  return {
    state: 'idle',
    label: '空闲待命',
    detail: '随时可通过 CLI 或 Antigravity 派发任务',
  };
}
