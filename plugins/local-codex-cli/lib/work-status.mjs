import { execFile } from 'node:child_process';
import { existsSync, fstatSync, openSync, closeSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import { formatWindowLabel } from './codex-rpc.mjs';

export function isExecSession(session) {
  const { source = '', originator = '' } = session || {};
  // Legacy logs may omit one field. Neither may contradict the other.
  return typeof source === 'string' && typeof originator === 'string'
    && (source !== '' || originator !== '')
    && (!source || source.toLowerCase() === 'exec')
    && (!originator || originator.toLowerCase() === 'codex_exec');
}

const execFileAsync = promisify(execFile);

const ACTIVE_SESSION_WINDOW_MS = 35_000;
const TAIL_BYTES = 64 * 1024;
const HEAD_BYTES = 64 * 1024;
const MAX_ZST_COMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_ZST_DECOMPRESSED_BYTES = 128 * 1024 * 1024;

/**
 * Inspect active `codex.exe` processes on Windows using PowerShell CIM query.
 * Distinguishes active CLI jobs (`codex exec` / `codex review`) from background Desktop/app-server processes.
 */
export async function inspectCodexProcesses(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    return { inspectionFailed: true, desktopRunning: false, activeCliJobs: [], rawProcesses: [] };
  }

  try {
    const psCmd =
      // Windows PowerShell 5.1 otherwise writes redirected output in the console code page.
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
      "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -ErrorAction Stop -Filter \"Name='codex.exe'\" | Select-Object ProcessId, ParentProcessId, CreationDate, CommandLine)";
    const run = options.execFileFn || execFileAsync;
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { encoding: 'utf8', timeout: 4000, windowsHide: true }
    );

    // An empty process list is encoded as []. Missing or invalid output is a failed probe.
    const parsed = JSON.parse(stdout);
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
    return { inspectionFailed: true, desktopRunning: false, activeCliJobs: [], rawProcesses: [] };
  }
}

export function classifyCodexCommand(cmd) {
  const s = String(cmd || '');
  // Match the first command, not words in the prompt passed to "exec".
  const mode = s.match(/(?:^|\s)["']?(app-server|exec-server|remote-control|review|exec|e|resume)["']?(?=\s|$)/i);
  if (mode) {
    const name = mode[1].toLowerCase();
    if (name === 'remote-control') return 'app-server';
    if (name === 'exec' || name === 'e') {
      return /^\s+review(?:\s|$)/i.test(s.slice(mode.index + mode[0].length)) ? 'review' : 'exec';
    }
    if (name === 'resume') return 'interactive';
    return name;
  }
  if (/\\app\\Codex\.exe"?(\s|$)/i.test(s)) return 'desktop';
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
  const codexHome = options.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex');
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
    if (parsed.rateLimitsSnapshot && (!fallbackRateLimits || parsed.rateLimitsSnapshot.fetchedAt > fallbackRateLimits.fetchedAt)) {
      fallbackRateLimits = parsed.rateLimitsSnapshot;
    }
    const { rateLimitsSnapshot: _omit, ...publicSession } = parsed;
    sessions.push(publicSession);
  }

  sessions.sort((a, b) => b.updatedAt - a.updatedAt);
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
    } else if (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zst')) {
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
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const isZst = filePath.toLowerCase().endsWith('.jsonl.zst');
    let head;
    let tail;
    let tailStart = 0;
    if (isZst) {
      if (typeof zlib.zstdDecompressSync !== 'function' || st.size <= 0 || st.size > MAX_ZST_COMPRESSED_BYTES) {
        return null;
      }
      const compressed = readSliceBuffer(fd, 0, st.size);
      const rawBuf = zlib.zstdDecompressSync(compressed, { maxOutputLength: MAX_ZST_DECOMPRESSED_BYTES });
      const full = rawBuf.toString('utf8');
      const nl = full.indexOf('\n');
      head = nl >= 0 ? full.slice(0, nl) : full;
      if (rawBuf.length > TAIL_BYTES) {
        tailStart = rawBuf.length - TAIL_BYTES;
        tail = rawBuf.subarray(tailStart - 1).toString('utf8');
      } else {
        tailStart = 0;
        tail = full;
      }
    } else {
      head = readSliceUtf8(fd, 0, Math.min(st.size, HEAD_BYTES));
      // Read complete metadata, never infer a deletion target from a regex on truncated JSON.
      if (!head.includes('\n') && st.size > HEAD_BYTES) {
        head = readSliceUtf8(fd, 0, Math.min(st.size, 1024 * 1024));
      }
      tailStart = Math.max(0, st.size - TAIL_BYTES);
      tail = tailStart ? readSliceUtf8(fd, tailStart - 1, TAIL_BYTES + 1) : head;
    }
    const first = JSON.parse(head.split('\n', 1)[0]);
    if (first.type !== 'session_meta' || typeof first.payload?.id !== 'string' || !first.payload.id) return null;
    const meta = first.payload;
    const cleanTail = tail.split(/\r?\n/);
    if (tailStart) cleanTail.shift();
    const filenameId = basename(filePath).match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i)?.[1];
    let incomplete = !cleanTail.some(line => line.trim()) || Boolean(filenameId && filenameId.toLowerCase() !== meta.id.toLowerCase());

    let lastEventKind = 'idle';
    let lastEventTs = Date.parse(first.timestamp || meta.timestamp) || 0;
    let model = null;
    let totalTokens = null;
    let rateLimitsSnapshot = null;

    for (const [index, line] of cleanTail.entries()) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        incomplete = true;
        continue;
      }

      if (obj.type === 'session_meta' && (tailStart || index > 0)) incomplete = true;
      if (obj.timestamp) {
        const ts = Date.parse(obj.timestamp);
        if (Number.isFinite(ts)) lastEventTs = Math.max(lastEventTs, ts);
        else incomplete = true;
      }

      if (obj.type === 'turn_context') {
        lastEventKind = 'working';
        model = obj.payload?.model || model;
      }

      if (obj.type === 'event_msg' && obj.payload) {
        const pt = obj.payload.type;
        if (pt === 'task_complete' || pt === 'turn_aborted') {
          lastEventKind = 'completed';
        } else if (['task_started', 'turn_started', 'user_message', 'agent_reasoning', 'exec_command_begin'].includes(pt)) {
          lastEventKind = 'working';
        } else if (pt === 'token_count') {
          const info = obj.payload.info;
          if (info?.total_token_usage?.total_tokens != null) {
            totalTokens = Number(info.total_token_usage.total_tokens);
          }
          if (obj.payload.rate_limits) {
            rateLimitsSnapshot = normalizeJsonlRateLimits(obj.payload.rate_limits, lastEventTs || mtimeMs);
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

    // NTFS can defer the last-write time until the writer closes its handle.
    const updatedAt = Math.max(mtimeMs || 0, st.mtimeMs, lastEventTs);
    const ageMs = Math.max(0, now - updatedAt);
    const isActive = lastEventKind === 'working' || lastEventKind === 'responding'
      || (lastEventKind !== 'completed' && ageMs <= ACTIVE_SESSION_WINDOW_MS);

    return {
      id: meta.id,
      title: String(meta.title || '').trim(),
      isPinned: Boolean(meta.is_pinned || meta.isPinned),
      sizeBytes: st.size,
      incomplete: incomplete || fstatSync(fd).size !== st.size,
      cwd: meta.cwd || null,
      projectName: meta.cwd ? basename(meta.cwd) : '未命名工作区',
      source: meta.source ?? '',
      archived: Boolean(meta.archived || meta.archived_at),
      originator: meta.originator ?? '',
      cliVersion: meta.cli_version || null,
      model,
      totalTokens,
      lastEventKind,
      isActive,
      updatedAt,
      lastEventTs,
      ageSec: Math.floor(ageMs / 1000),
      rateLimitsSnapshot,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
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

function readSliceBuffer(fd, offset, length) {
  const buf = Buffer.alloc(length);
  const bytesRead = readSync(fd, buf, 0, length, offset);
  if (bytesRead !== length) throw new Error('Incomplete session read');
  return buf;
}

function readSliceUtf8(fd, offset, length) {
  return readSliceBuffer(fd, offset, length).toString('utf8');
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
  const activeSession = sessionScan?.activeSessions?.find((s) => !s.archived && isExecSession(s));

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

  if (activeSession) {
    return {
      state: 'working',
      label: '对话工作中',
      detail: `${activeSession.projectName} (${activeSession.originator})`,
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
