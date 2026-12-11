import { execFileSync } from 'node:child_process';
import { existsSync, openSync, readSync, closeSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { findCodexExecutable } from './codex-locator.mjs';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_GUARD_MS = 60_000;
const DAY_MS = 86_400_000;
const HEAD_BYTES = 64 * 1024;

export function isValidSessionUuid(id) {
  return UUID_RE.test(String(id || '').trim());
}

function stripExtendedPathPrefix(p) {
  return String(p || '').replace(/^\\\\\?\\/, '');
}

function normalizeTimestampMs(msVal, secVal) {
  const ms = Number(msVal);
  if (Number.isFinite(ms) && ms > 0) return ms;
  const sec = Number(secVal);
  if (Number.isFinite(sec) && sec > 0) return sec > 1e12 ? sec : sec * 1000;
  return 0;
}

function resolveRolloutSize(rolloutPath) {
  const clean = stripExtendedPathPrefix(rolloutPath);
  if (!clean) return 0;
  try {
    if (existsSync(clean)) return statSync(clean).size;
    if (!clean.endsWith('.zst') && existsSync(`${clean}.zst`)) {
      return statSync(`${clean}.zst`).size;
    }
  } catch {
    // ignore stat failure
  }
  return 0;
}

function findLatestStateSqlite(codexHome) {
  try {
    const entries = readdirSync(codexHome, { withFileTypes: true });
    const candidates = entries
      .filter((e) => e.isFile() && /^state_(\d+)\.sqlite$/i.test(e.name))
      .map((e) => ({
        name: e.name,
        num: Number(e.name.match(/^state_(\d+)\.sqlite$/i)?.[1] || 0),
        path: join(codexHome, e.name),
      }))
      .sort((a, b) => b.num - a.num);
    return candidates[0]?.path || null;
  } catch {
    return null;
  }
}

async function listSessionsFromSqlite(codexHome) {
  const dbPath = findLatestStateSqlite(codexHome);
  if (!dbPath) return null;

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
      cols.has('title') ? 'title' : "'' AS title",
      cols.has('rollout_path') ? 'rollout_path' : "'' AS rollout_path",
      cols.has('updated_at_ms') ? 'updated_at_ms' : '0 AS updated_at_ms',
      cols.has('updated_at') ? 'updated_at' : '0 AS updated_at',
      cols.has('created_at_ms') ? 'created_at_ms' : '0 AS created_at_ms',
      cols.has('created_at') ? 'created_at' : '0 AS created_at',
      cols.has('archived') ? 'archived' : '0 AS archived',
      cols.has('is_pinned') ? 'is_pinned' : '0 AS is_pinned',
      cols.has('tokens_used') ? 'tokens_used' : '0 AS tokens_used',
    ];

    const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM threads`).all();
    return rows.map((row) => {
      const cwd = stripExtendedPathPrefix(row.cwd);
      const updatedAt = normalizeTimestampMs(row.updated_at_ms, row.updated_at);
      const createdAt = normalizeTimestampMs(row.created_at_ms, row.created_at);
      return {
        id: String(row.id || '').trim(),
        source: String(row.source || ''),
        originator: String(row.originator || ''),
        cwd,
        projectName: cwd ? basename(cwd) : '',
        title: String(row.title || '').trim(),
        updatedAt: updatedAt || createdAt,
        archived: Boolean(row.archived),
        isPinned: Boolean(row.is_pinned),
        tokensUsed: Number(row.tokens_used || 0),
        sizeBytes: resolveRolloutSize(row.rollout_path),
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
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const st = statSync(full);
        out.push({ path: full, mtimeMs: st.mtimeMs, sizeBytes: st.size });
      } catch {
        // ignore race
      }
    }
  }
}

function parseJsonlSessionMeta(filePath) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const firstLines = text.split(/\r?\n/).filter(Boolean).slice(0, 5);
    for (const line of firstLines) {
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'session_meta' && obj.payload) {
          return obj.payload;
        }
      } catch {
        if (line.includes('"session_meta"')) {
          const idMatch = line.match(/"id"\s*:\s*"([^"]+)"/);
          const cwdMatch = line.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/);
          const origMatch = line.match(/"originator"\s*:\s*"([^"]+)"/);
          const srcMatch = line.match(/"source"\s*:\s*"([^"]+)"/);
          return {
            id: idMatch ? idMatch[1] : '',
            cwd: cwdMatch ? JSON.parse(`"${cwdMatch[1]}"`) : '',
            originator: origMatch ? origMatch[1] : '',
            source: srcMatch ? srcMatch[1] : '',
          };
        }
      }
    }
  } catch {
    // ignore read error
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function listSessionsFromJsonl(codexHome) {
  const sessionsRoot = join(codexHome, 'sessions');
  if (!existsSync(sessionsRoot)) return [];
  const files = [];
  collectJsonlFiles(sessionsRoot, files);
  const sessions = [];
  for (const f of files) {
    const meta = parseJsonlSessionMeta(f.path);
    if (!meta?.id) continue;
    const cwd = stripExtendedPathPrefix(meta.cwd);
    sessions.push({
      id: String(meta.id).trim(),
      source: String(meta.source || ''),
      originator: String(meta.originator || ''),
      cwd,
      projectName: cwd ? basename(cwd) : '',
      title: '',
      updatedAt: f.mtimeMs,
      archived: false,
      isPinned: false,
      tokensUsed: 0,
      sizeBytes: f.sizeBytes,
      rolloutPath: f.path,
    });
  }
  return sessions;
}

export function isExecSession(session) {
  const src = String(session?.source || '').toLowerCase();
  const orig = String(session?.originator || '').toLowerCase();
  return src === 'exec' || orig === 'codex_exec';
}

export async function listCodexSessions(options = {}) {
  const codexHome = options.codexHome || join(homedir(), '.codex');
  if (options.preferJsonl !== true) {
    const sqliteSessions = await listSessionsFromSqlite(codexHome);
    if (sqliteSessions) {
      return { backend: 'sqlite', sessions: sqliteSessions };
    }
  }
  return { backend: 'jsonl', sessions: listSessionsFromJsonl(codexHome) };
}

export function selectCleanupCandidates(sessions, options = {}) {
  const now = Number(options.now || Date.now());
  const days = options.days !== undefined ? Number(options.days) : 7;
  const mode = options.mode === 'archive' ? 'archive' : 'delete';
  const includeArchived = Boolean(options.includeArchived);
  const cutoffMs = Number.isFinite(days) && days > 0 ? days * DAY_MS : 0;

  return (sessions || [])
    .filter((s) => {
      if (!isValidSessionUuid(s.id)) return false;
      if (!isExecSession(s)) return false;
      if (s.isPinned) return false;
      if (mode === 'archive' && s.archived) return false;
      if (mode === 'delete' && !includeArchived && s.archived) return false;
      const ageMs = Math.max(0, now - Number(s.updatedAt || 0));
      if (ageMs < ACTIVE_GUARD_MS) return false;
      if (cutoffMs > 0 && ageMs < cutoffMs) return false;
      return true;
    })
    .sort((a, b) => Number(a.updatedAt || 0) - Number(b.updatedAt || 0));
}

export async function runSessionCleanup(options = {}) {
  const mode = options.mode === 'archive' ? 'archive' : 'delete';
  const apply = Boolean(options.apply);
  const days = options.days !== undefined ? Number(options.days) : 7;
  const explicitId = options.id ? String(options.id).trim() : '';
  const execFn = options.execFileSyncFn || execFileSync;

  let backend = 'explicit';
  let candidates = [];

  if (explicitId) {
    if (!isValidSessionUuid(explicitId)) {
      return {
        ok: false,
        mode,
        apply,
        error: `Invalid session UUID: ${explicitId} (codex delete --force requires a valid UUID)`,
        candidates: [],
        results: [],
      };
    }
    candidates = [{ id: explicitId, source: 'explicit', originator: 'explicit', projectName: '', title: '', sizeBytes: 0, updatedAt: 0 }];
  } else {
    const listed = await listCodexSessions(options);
    backend = listed.backend;
    candidates = selectCleanupCandidates(listed.sessions, {
      now: options.now,
      days,
      mode,
      includeArchived: options.includeArchived,
    });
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
    const cliArgs = mode === 'archive' ? ['archive', session.id] : ['delete', '--force', session.id];
    try {
      const stdout = String(
        execFn(codexPath, cliArgs, {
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
