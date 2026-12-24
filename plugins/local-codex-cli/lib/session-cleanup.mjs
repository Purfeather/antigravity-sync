import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, isAbsolute, sep } from 'node:path';
import { inspectCodexProcesses, isExecSession, parseSessionFile } from './work-status.mjs';
import { findCodexExecutable } from './codex-locator.mjs';

export { isExecSession };

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_GUARD_MS = 60_000;
const DAY_MS = 86_400_000;

export function isValidSessionUuid(id) {
  return typeof id === 'string' && UUID_RE.test(id);
}

function stripExtendedPathPrefix(p) {
  return String(p || '').replace(/^\\\\\?\\/, '');
}

function normalizeTimestampMs(msVal, secVal) {
  const ms = Number(msVal);
  const sec = Number(secVal);
  return Math.max(
    Number.isFinite(ms) && ms > 0 ? ms : 0,
    Number.isFinite(sec) && sec > 0 ? (sec > 1e12 ? sec : sec * 1000) : 0
  );
}

function resolveExistingRolloutPath(rolloutPath) {
  const clean = stripExtendedPathPrefix(rolloutPath);
  if (!clean) return null;
  try {
    if (existsSync(clean)) return clean;
    if (!clean.endsWith('.zst') && existsSync(`${clean}.zst`)) {
      return `${clean}.zst`;
    }
  } catch {
    // ignore stat failure
  }
  return null;
}

function resolveRolloutStat(rolloutPath) {
  const resolved = resolveExistingRolloutPath(rolloutPath);
  if (!resolved) return null;
  try {
    return statSync(resolved);
  } catch {
    // ignore stat failure
  }
  return null;
}

function findLatestStateSqlite(codexHome) {
  try {
    const entries = readdirSync(codexHome, { withFileTypes: true });
    const candidates = entries
      .filter((e) => /^state_(\d+)\.sqlite$/i.test(e.name))
      .map((e) => ({
        name: e.name,
        num: Number(e.name.match(/^state_(\d+)\.sqlite$/i)?.[1] || 0),
        path: join(codexHome, e.name),
      }))
      .sort((a, b) => b.num - a.num);
    return candidates[0]?.path || null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function listSessionsFromSqlite(dbPath, id) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return null;
  }

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const cols = new Set(db.prepare('PRAGMA table_info(threads)').all().map((c) => c.name));
    if (!cols.has('id')) return null;

    const selectCols = [
      'id',
      cols.has('source') ? 'source' : "'' AS source",
      cols.has('originator') ? 'originator' : "'' AS originator",
      cols.has('cwd') ? 'cwd' : "'' AS cwd",
      cols.has('model') ? 'model' : "'' AS model",
      cols.has('cli_version') ? 'cli_version' : "'' AS cli_version",
      cols.has('archived_at') ? 'archived_at' : 'NULL AS archived_at',
      cols.has('title') ? 'title' : "'' AS title",
      cols.has('rollout_path') ? 'rollout_path' : "'' AS rollout_path",
      cols.has('updated_at_ms') ? 'updated_at_ms' : '0 AS updated_at_ms',
      cols.has('updated_at') ? 'updated_at' : '0 AS updated_at',
      cols.has('created_at_ms') ? 'created_at_ms' : '0 AS created_at_ms',
      cols.has('created_at') ? 'created_at' : '0 AS created_at',
      cols.has('archived') ? 'archived' : 'NULL AS archived',
      cols.has('is_pinned') ? 'is_pinned' : 'NULL AS is_pinned',
      cols.has('tokens_used') ? 'tokens_used' : '0 AS tokens_used',
    ];

    const query = `SELECT ${selectCols.join(', ')} FROM threads`;
    const rows = id ? db.prepare(`${query} WHERE id = ? COLLATE NOCASE`).all(id) : db.prepare(query).all();
    return rows.map((row) => {
      const cwd = stripExtendedPathPrefix(row.cwd);
      const updatedAt = normalizeTimestampMs(row.updated_at_ms, row.updated_at);
      const createdAt = normalizeTimestampMs(row.created_at_ms, row.created_at);
      const rollout = resolveRolloutStat(row.rollout_path);
      return {
        id: String(row.id || '').toLowerCase(),
        model: row.model || null,
        cliVersion: row.cli_version || null,
        source: String(row.source || ''),
        originator: String(row.originator || ''),
        cwd,
        projectName: cwd ? basename(cwd) : '',
        title: String(row.title || '').trim(),
        updatedAt: Math.max(updatedAt, createdAt, rollout?.mtimeMs || 0),
        archived: Boolean(row.archived || row.archived_at),
        incomplete: row.archived == null || row.is_pinned == null,
        isPinned: Boolean(row.is_pinned),
        tokensUsed: Number(row.tokens_used || 0),
        sizeBytes: rollout?.size || 0,
        rolloutMtimeMs: rollout?.mtimeMs || 0,
        rolloutPath: stripExtendedPathPrefix(row.rollout_path),
      };
    });
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
}

function collectJsonlFiles(dir, out, depth = 0) {
  if (depth > 5) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsonlFiles(full, out, depth + 1);
    } else if (entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zst'))) {
      try {
        const st = statSync(full);
        out.push({ path: full, mtimeMs: st.mtimeMs });
      } catch {
        // ignore race
      }
    }
  }
}

function readSqliteSession(s, sessionsRoot, now) {
  if (s.archived || !isExecSession(s)) return s;
  const resolvedRollout = resolveExistingRolloutPath(s.rolloutPath);
  if (!resolvedRollout) return { ...s, incomplete: true };
  try {
    const path = relative(realpathSync(sessionsRoot), realpathSync(resolvedRollout));
    if (!(path.endsWith('.jsonl') || path.endsWith('.jsonl.zst')) || path.startsWith('..' + sep) || isAbsolute(path)) {
      return { ...s, incomplete: true };
    }
  } catch {
    return { ...s, incomplete: true };
  }
  const detail = parseSessionFile(resolvedRollout, s.updatedAt, now);
  if (!detail || String(detail.id).toLowerCase() !== s.id) return { ...s, incomplete: true };
  if (!isExecSession(detail)) return { ...s, source: detail.source, originator: detail.originator, incomplete: true };
  return {
    ...s,
    rolloutPath: resolvedRollout,
    cwd: s.cwd || stripExtendedPathPrefix(detail.cwd),
    title: s.title || detail.title,
    model: detail.model || s.model,
    cliVersion: detail.cliVersion || s.cliVersion,
    sizeBytes: detail.sizeBytes,
    totalTokens: Math.max(s.tokensUsed, detail.totalTokens || 0),
    lastEventKind: detail.lastEventKind,
    lastEventTs: detail.lastEventTs,
    updatedAt: detail.updatedAt,
    isActive: detail.isActive,
    archived: s.archived || detail.archived,
    isPinned: s.isPinned || detail.isPinned,
    incomplete: s.incomplete || detail.incomplete,
  };
}

function listSessionsFromJsonl(sessionsRoot, id, now, hasDatabase) {
  const files = [];
  collectJsonlFiles(sessionsRoot, files);
  const sessions = [];
  for (const f of files) {
    const parsed = parseSessionFile(f.path, f.mtimeMs, now);
    if (typeof parsed?.id !== 'string' || (id && parsed.id.toLowerCase() !== id)) continue;
    const { rateLimitsSnapshot, ...detail } = parsed;
    sessions.push({
      ...detail,
      id: detail.id.toLowerCase(),
      cwd: stripExtendedPathPrefix(detail.cwd),
      tokensUsed: detail.totalTokens || 0,
      rolloutPath: f.path,
      // A busy, damaged or unsupported database can be hiding a pin or archive.
      incomplete: detail.incomplete || hasDatabase,
    });
  }
  return sessions;
}

export function processBlockedReason(processes) {
  if (processes?.inspectionFailed || !Array.isArray(processes?.activeCliJobs)) {
    return '无法确认 CLI 进程状态，已暂停清理。';
  }
  // A resume may change cwd and the process list does not reliably identify its thread.
  return processes.activeCliJobs.length ? '有活跃 CLI 任务，结束后才能清理。' : null;
}

export function execDeleteBlockedReason(session, now = Date.now()) {
  if (!session) return '找不到该会话，请刷新后重试。';
  if (!isValidSessionUuid(session.id)) return '会话 UUID 无效。';
  if (!isExecSession(session)) return '仅允许删除 codex_exec 会话，已保护 Desktop 和其他会话。';
  if (session.archived) return '会话已归档，无法删除。';
  if (session.isPinned) return '会话已置顶，请先取消置顶。';
  if (session.incomplete) return '无法核实会话文件、归档或置顶状态，已阻止删除。';
  if (session.isActive || ['working', 'responding'].includes(session.lastEventKind)) return '会话活跃中，无法删除。';
  if (!Number.isFinite(session.updatedAt) || session.updatedAt <= 0) return '无法确认最近活动时间，已阻止删除。';
  const lastUpdate = Math.max(session.updatedAt, session.rolloutMtimeMs || 0, session.lastEventTs || 0);
  if (now - lastUpdate < ACTIVE_GUARD_MS) return '最近 60 秒内有更新，仍在活跃保护中。';
  return null;
}

export async function listCodexSessions(options = {}) {
  const codexHome = options.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex');
  const root = join(codexHome, 'sessions');
  const now = options.now ?? Date.now();
  const dbPath = findLatestStateSqlite(codexHome);
  const rows = dbPath && !options.preferJsonl ? await listSessionsFromSqlite(dbPath, options.id) : null;
  if (rows) {
    return { backend: 'sqlite', dbPath, sessions: rows.map(s => readSqliteSession(s, root, now)) };
  }
  return { backend: 'jsonl', sessions: listSessionsFromJsonl(root, options.id, now, Boolean(dbPath)) };
}

export function sessionsById(sessions) {
  const index = new Map();
  for (const s of sessions) {
    const id = String(s.id).toLowerCase();
    index.set(id, index.has(id) ? null : s);
  }
  return index;
}

export async function recheckSession(listed, candidate, { codexHome, now, list = listCodexSessions, inspect = inspectCodexProcesses }) {
  const processError = processBlockedReason(await inspect());
  if (processError) return { error: processError };
  const current = await list({ codexHome, id: candidate.id, now: now() });
  const target = sessionsById(current.sessions).get(candidate.id.toLowerCase());
  if (!target || current.backend !== listed.backend || current.dbPath !== listed.dbPath
      || target.rolloutPath !== candidate.rolloutPath) {
    return { error: '会话已消失或来源不明确，请刷新后重试。' };
  }
  const error = execDeleteBlockedReason(target, now());
  if (!error && (target.updatedAt !== candidate.updatedAt || target.sizeBytes !== candidate.sizeBytes)) {
    return { error: '会话已更新，请刷新后重新确认。' };
  }
  return { target, error };
}

export function selectCleanupCandidates(sessions, options = {}) {
  const now = Number(options.now ?? Date.now());
  const days = Number(options.days ?? 7);
  if (!Number.isFinite(days) || days < 0 || !Number.isFinite(now)) return [];
  return [...sessionsById(sessions || []).values()]
    .filter(s => {
      const check = s?.archived && options.previewArchived ? { ...s, archived: false } : s;
      return !execDeleteBlockedReason(check, now) && now - s.updatedAt >= days * DAY_MS;
    })
    .sort((a, b) => a.updatedAt - b.updatedAt);
}

export async function runSessionCleanup(options = {}) {
  const mode = options.mode ?? 'delete';
  const apply = options.apply === true;
  const days = Number(options.days ?? 7);
  const explicitId = options.id;
  const execFn = options.execFileSyncFn || execFileSync;
  const codexHome = options.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex');
  const now = () => options.now ?? Date.now();
  const reject = error => ({ ok: false, mode, apply, error, matchedCount: 0, candidates: [], results: [] });
  if (explicitId !== undefined && !isValidSessionUuid(explicitId)) return reject('Invalid session UUID');
  if (!['archive', 'delete'].includes(mode) || !Number.isFinite(days) || days < 0) return reject('Invalid cleanup options');
  if (options.includeArchived && apply) return reject('Archived sessions are protected. Omit --include-archived.');

  const listed = await listCodexSessions({ codexHome, now: now(), preferJsonl: options.preferJsonl });
  const { backend } = listed;
  const previewArchived = options.includeArchived && !apply && mode === 'delete';
  const candidates = selectCleanupCandidates(listed.sessions, { now: now(), days: explicitId ? 0 : days, previewArchived })
    .filter(s => !explicitId || s.id === explicitId.toLowerCase());
  if (explicitId && !candidates.length) {
    return reject(execDeleteBlockedReason(sessionsById(listed.sessions).get(explicitId.toLowerCase()), now()) || 'Unknown session');
  }

  const totalBytes = candidates.reduce((acc, s) => acc + Number(s.sizeBytes || 0), 0);

  if (!apply || candidates.length === 0) {
    return {
      ok: true,
      backend,
      mode,
      apply,
      days,
      matchedCount: candidates.length,
      totalBytes,
      candidates,
      results: [],
    };
  }

  const codexPath = options.codexPath || findCodexExecutable().path;
  if (!codexPath) {
    return {
      ok: false,
      backend,
      mode,
      apply,
      days,
      error: 'codex.exe not found on PATH or standard install locations',
      matchedCount: candidates.length,
      totalBytes,
      candidates,
      results: [],
    };
  }

  const results = [];
  for (const session of candidates) {
    const { target, error } = await recheckSession(listed, session, { codexHome, now, inspect: options.inspectCodexProcesses });
    if (error || (!explicitId && now() - target.updatedAt < days * DAY_MS)) {
      results.push({ id: session.id, ok: false, error: error || 'Session recently updated' });
      continue;
    }
    const cliArgs = mode === 'archive' ? ['archive', session.id] : ['delete', '--force', session.id];
    try {
      const stdout = String(
        execFn(codexPath, cliArgs, {
          env: { ...process.env, CODEX_HOME: codexHome },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 15_000,
          windowsHide: true,
        }) || ''
      ).trim();
      results.push({ id: session.id, ok: true, message: stdout });
    } catch (err) {
      const msg = String(err?.stderr || err?.stdout || err?.message || err).trim();
      results.push({ id: session.id, ok: false, error: msg });
    }
  }

  const failedCount = results.filter((r) => !r.ok).length;
  return {
    ok: failedCount === 0,
    backend,
    mode,
    apply,
    days,
    matchedCount: candidates.length,
    succeededCount: results.length - failedCount,
    failedCount,
    totalBytes,
    candidates,
    results,
  };
}
