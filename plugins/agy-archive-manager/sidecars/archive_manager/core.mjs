import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { LanguageServerClient } from './ls_client.mjs';
import { createWindowsTrashWorker, moveToUnixTrash, serializeTrashBatch } from './trash.mjs';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_MS = 3600 * 1000;
const DEFAULT_MIN_AGE_HOURS = 6;
const SESSION_EXTENSIONS = ['pb', 'db', 'db-wal', 'db-shm'];
export const PARENT_FILTERS = Object.freeze(['all', 'priority', 'active', 'archived', 'missing', 'unknown']);

export const DEFAULT_SETTINGS = Object.freeze({
  autoCleanupEnabled: false,
  retentionDays: 30,
  checkIntervalHours: 24,
  skipStarred: true,
  skipPinned: true,
  subagentAutoCleanupEnabled: false,
  subagentRetentionHours: 24,
  subagentIncludeSdk: true,
  subagentSkipActiveParents: true,
  lastAutoCleanupAtMs: 0,
});

export function resolveAppDataDir(env = process.env) {
  if (env.ANTIGRAVITY_APP_DATA_DIR) {
    return env.ANTIGRAVITY_APP_DATA_DIR;
  }
  if (env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
    const root = resolve(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') {
        return dirname(dir);
      }
    }
  }
  return join(homedir(), '.gemini', 'antigravity');
}

export function getDirSize(dirPath) {
  let size = 0;
  if (!existsSync(dirPath)) return 0;
  try {
    const stat = statSync(dirPath);
    if (!stat.isDirectory()) return stat.size;
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          size += getDirSize(fullPath);
        } else if (entry.isFile()) {
          size += statSync(fullPath).size;
        }
      } catch {}
    }
  } catch {}
  return size;
}

export function parseAnnotationPbtxt(text = '') {
  const archived = /\barchived\s*:\s*true\b/i.test(text);
  const starred = /\bstarred\s*:\s*true\b/i.test(text);
  const pinned = /\bpinned\s*:\s*true\b/i.test(text);
  const titleMatch = text.match(/\btitle\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const title = titleMatch ? titleMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : '';
  return { archived, starred, pinned, title };
}

function subagentSettings(patch, defaults) {
  return {
    subagentAutoCleanupEnabled: typeof patch.subagentAutoCleanupEnabled === 'boolean'
      ? patch.subagentAutoCleanupEnabled : defaults.subagentAutoCleanupEnabled,
    subagentRetentionHours: Number.isInteger(patch.subagentRetentionHours) && patch.subagentRetentionHours >= 1
      ? Math.min(8760, patch.subagentRetentionHours) : defaults.subagentRetentionHours,
    subagentIncludeSdk: typeof patch.subagentIncludeSdk === 'boolean' ? patch.subagentIncludeSdk : defaults.subagentIncludeSdk,
    subagentSkipActiveParents: typeof patch.subagentSkipActiveParents === 'boolean'
      ? patch.subagentSkipActiveParents : defaults.subagentSkipActiveParents,
  };
}

// Missing paths are allowed. Access errors, links (including junctions) and
// unexpected file types must never be interpreted as evidence of an orphan.
function checkedStat(path, directory = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error('Unsafe session path');
  }
  return stat;
}

const PREVIEW_BYTES = 32 * 1024;
const MAX_PARENT_DEPTH = 16;

function readPrefix(path, size) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(size, PREVIEW_BYTES));
    let length = 0;
    while (length < buf.length) {
      const n = readSync(fd, buf, length, buf.length - length);
      if (!n) break;
      length += n;
    }
    const text = buf.toString('utf8', 0, length);
    // Never treat a truncated JSON record as an identity or a preview.
    return length < size ? text.slice(0, text.lastIndexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function cleanPreview(text, limit = 200) {
  const clean = text.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : clean;
}

function recordText(record) {
  const value = record?.message?.content ?? record?.content ?? record?.text ?? record?.message ?? record?.prompt ?? record?.parts;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => typeof part === 'string' ? part : part?.text).filter(Boolean).join('\n');
  }
  return typeof value?.text === 'string' ? value.text : '';
}

function sessionDetails(lines) {
  let role = '';
  let workspace = '';
  let parentId = '';
  let task = '';
  let instruction = '';
  let fallback = '';
  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    const raw = recordText(record);
    if (!raw) continue;
    const location = raw.match(/\bWorkspace:[ \t]*([^\r\n<>|]+)/i);
    if (location && !workspace) {
      const path = location[1].trim().replace(/^["'`]|["'`]$/g, '').replace(/[\\/]+$/, '');
      workspace = cleanPreview(path.split(/[\\/]/).pop(), 80);
    }

    const marker = raw.search(/\[Message\]/i);
    const message = marker < 0 ? null : raw.slice(marker).match(/^\[Message\]([\s\S]*?)\bcontent\s*=\s*([\s\S]*)/i);
    if (marker >= 0 && !parentId) {
      const header = message ? message[1] : raw.slice(marker).split(/[\r\n<]/, 1)[0];
      const sender = header.match(/\bsender\s*=\s*([^\s]+)/i)?.[1];
      if (sender && UUID_RE.test(sender)) parentId = sender;
    }
    if (!message && (marker >= 0 || /SessionStart hook|\[agy-fast startup snapshot\]/i.test(raw))) continue;
    let text = message ? message[2] : raw;
    if (/^\s*The following is a <SYSTEM_MESSAGE>/i.test(text)) {
      // The wrapper can contain a second opening tag after the explanation.
      const body = text.slice(text.indexOf('>') + 1);
      const tag = body.search(/<SYSTEM_MESSAGE>/i);
      text = tag >= 0 ? body.slice(tag) : body.replace(/^[^\n]*(?:\n|$)/, '');
    }
    text = text.replace(/<\/?SYSTEM_MESSAGE>/gi, ' ').trim();
    if (record?.type === 'SYSTEM_MESSAGE' || message) {
      const name = raw.match(/\bYou are\s+`([^`\r\n]+)`/i)?.[1] ||
        raw.match(/\bRole:[ \t]*([^\r\n<]+)/i)?.[1];
      if (name && !role) role = cleanPreview(name.replace(/`/g, ''), 64);
      if (message) task ||= cleanPreview(text);
      else {
        const body = text.replace(/^(?:You are\s+`[^`\n]+`[.!]?|Role:[^\n]*)(?:\n|$)/i, '');
        instruction ||= cleanPreview(body);
      }
    } else if (/^(MODEL|MODEL_MESSAGE|MODEL_OUTPUT|MODEL_RESPONSE|USER|USER_INPUT|USER_MESSAGE)$/i.test(record?.type || record?.role)) {
      fallback ||= cleanPreview(text);
    }
  }
  return { role, workspace, directParentId: parentId, preview: task || instruction || fallback || '无任务预览' };
}

function measureBrain(dir, usage, entries) {
  const stat = checkedStat(dir, true);
  usage.lastActiveAtMs = Math.max(usage.lastActiveAtMs, stat.mtimeMs);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entries && entries.length < 8 && !/^(\.|\$|desktop\.ini$|thumbs\.db$)/i.test(entry.name)) {
      entries.push(entry.name);
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      measureBrain(path, usage);
    } else {
      const file = checkedStat(path);
      usage.diskBytes += file.size;
      usage.lastActiveAtMs = Math.max(usage.lastActiveAtMs, file.mtimeMs);
    }
  }
}

function summarizeSessions(items) {
  const counts = { system: 0, system_sdk: 0, orphan_brain: 0 };
  const parentStatus = { active: 0, archived: 0, missing: 0, unknown: 0 };
  let totalBytes = 0;
  for (const item of items) {
    counts[item.kind]++;
    parentStatus[item.parentStatus]++;
    totalBytes += item.diskBytes;
  }
  return { count: items.length, counts, totalBytes, summary: { parentStatus }, items };
}

export class ArchiveManagerCore {
  constructor(options = {}) {
    this.appDataDir = options.appDataDir || resolveAppDataDir();
    this.statePath = options.statePath || join(homedir(), '.gemini', 'config', 'archive-manager', 'state.json');
    this.lsClient = options.lsClient || new LanguageServerClient();
    this.moveToTrash = options.moveToTrash;
    this.now = options.now || (() => Date.now());

    this.brainDir = join(this.appDataDir, 'brain');
    this.annotationsDir = join(this.appDataDir, 'annotations');
    this.conversationsDir = join(this.appDataDir, 'conversations');

    this.diskSizeCache = new Map();
    this.state = this.loadState();
  }

  loadState() {
    try {
      if (existsSync(this.statePath)) {
        const raw = JSON.parse(readFileSync(this.statePath, 'utf8'));
        return {
          trackerInitialized: Boolean(raw?.trackerInitialized),
          settings: { ...DEFAULT_SETTINGS, ...raw?.settings, ...subagentSettings(raw?.settings || {}, DEFAULT_SETTINGS) },
          archivedTracker: raw?.archivedTracker && typeof raw.archivedTracker === 'object' ? raw.archivedTracker : {},
          cleanupLogs: Array.isArray(raw?.cleanupLogs) ? raw.cleanupLogs.slice(0, 50) : [],
        };
      }
    } catch (e) {
      console.error('[archive-manager] Failed to read state:', e.message);
    }
    return {
      trackerInitialized: false,
      settings: { ...DEFAULT_SETTINGS },
      archivedTracker: {},
      cleanupLogs: [],
    };
  }

  saveState() {
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      const payload = JSON.stringify(this.state, null, 2);
      const tempPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tempPath, payload, 'utf8');
      try {
        renameSync(tempPath, this.statePath);
      } catch {
        writeFileSync(this.statePath, payload, 'utf8');
        try { rmSync(tempPath, { force: true }); } catch {}
      }
    } catch (e) {
      console.error('[archive-manager] Failed to save state:', e.message);
    }
  }

  getSettings() {
    // The MCP and sidecar processes share the same state file.
    this.state = this.loadState();
    return { ...this.state.settings };
  }

  getCleanupLogs() {
    this.state = this.loadState();
    return [...(this.state.cleanupLogs || [])];
  }

  updateSettings(patch = {}) {
    this.state = this.loadState();
    const updated = { ...this.state.settings, ...subagentSettings(patch, this.state.settings) };

    if (typeof patch.autoCleanupEnabled === 'boolean') {
      updated.autoCleanupEnabled = patch.autoCleanupEnabled;
    }
    if (typeof patch.retentionDays === 'number' && Number.isInteger(patch.retentionDays) && patch.retentionDays >= 1) {
      updated.retentionDays = Math.min(3650, patch.retentionDays);
    }
    if (typeof patch.checkIntervalHours === 'number' && Number.isInteger(patch.checkIntervalHours) && patch.checkIntervalHours >= 1) {
      updated.checkIntervalHours = Math.min(720, patch.checkIntervalHours);
    }
    if (typeof patch.skipStarred === 'boolean') {
      updated.skipStarred = patch.skipStarred;
    }
    if (typeof patch.skipPinned === 'boolean') {
      updated.skipPinned = patch.skipPinned;
    }

    this.state.settings = updated;
    this.saveState();
    return this.getSettings();
  }

  calculateConversationDiskUsage(convId) {
    if (!UUID_RE.test(convId)) return 0;
    const cached = this.diskSizeCache.get(convId);
    const now = this.now();
    if (cached && now - cached.cachedAt < 30_000) {
      return cached.size;
    }

    let total = 0;
    const paths = [
      join(this.brainDir, convId),
      join(this.annotationsDir, `${convId}.pbtxt`),
      join(this.conversationsDir, `${convId}.pb`),
      join(this.conversationsDir, `${convId}.db`),
      join(this.conversationsDir, `${convId}.db-wal`),
      join(this.conversationsDir, `${convId}.db-shm`),
    ];

    for (const p of paths) {
      if (existsSync(p)) {
        try {
          const stat = statSync(p);
          if (stat.isDirectory()) {
            total += getDirSize(p);
          } else if (stat.isFile()) {
            total += stat.size;
          }
        } catch {}
      }
    }

    this.diskSizeCache.set(convId, { size: total, cachedAt: now });
    return total;
  }

  getPreviewSummary(convId, summaryFallback = '') {
    if (!UUID_RE.test(convId)) return summaryFallback || '无对话预览';
    const transcriptPath = join(this.brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(transcriptPath)) {
      return summaryFallback || '无对话预览';
    }

    try {
      // Read up to first 64KB to avoid loading huge transcripts
      const buf = readFileSync(transcriptPath);
      const slice = buf.length > 65536 ? buf.subarray(0, 65536).toString('utf8') : buf.toString('utf8');
      const lines = slice.split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        try {
          const item = JSON.parse(line);
          const text = item?.message?.content || item?.content || item?.prompt || item?.text || '';
          if (typeof text === 'string' && text.trim()) {
            const clean = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            if (clean.length > 0) {
              return clean.slice(0, 180) + (clean.length > 180 ? '...' : '');
            }
          }
        } catch {}
      }
    } catch {}
    return summaryFallback || '无对话预览';
  }

  scanFallbackArchivedFromDisk() {
    const items = [];
    if (!existsSync(this.annotationsDir)) return items;
    try {
      for (const f of readdirSync(this.annotationsDir)) {
        if (!f.endsWith('.pbtxt')) continue;
        const id = f.slice(0, -6);
        if (!UUID_RE.test(id)) continue;
        const fullPath = join(this.annotationsDir, f);
        try {
          const content = readFileSync(fullPath, 'utf8');
          const parsed = parseAnnotationPbtxt(content);
          if (!parsed.archived) continue;
          const mtime = statSync(fullPath).mtime.toISOString();
          items.push({
            id,
            annotations: {
              archived: true,
              starred: parsed.starred,
              pinned: parsed.pinned,
              title: parsed.title,
            },
            state: {
              summary: '',
              updateTime: mtime,
              runState: 'RUN_STATE_IDLE',
            },
          });
        } catch {}
      }
    } catch {}
    return items;
  }

  async listArchivedConversations() {
    let allConvs = [];
    try {
      allConvs = await this.lsClient.listAllConversations(true);
    } catch (err) {
      console.warn('[archive-manager] listAllConversations fallback to annotations directory:', err.message);
      allConvs = this.scanFallbackArchivedFromDisk();
    }

    const archived = allConvs.filter((c) => c?.annotations?.archived === true && UUID_RE.test(c?.id || ''));
    this.state = this.loadState();
    const now = this.now();
    let stateChanged = false;

    const activeArchivedIds = new Set(archived.map((c) => c.id));
    for (const trackedId of Object.keys(this.state.archivedTracker)) {
      if (!activeArchivedIds.has(trackedId)) {
        delete this.state.archivedTracker[trackedId];
        stateChanged = true;
      }
    }

    const result = [];
    for (const conv of archived) {
      const id = conv.id;
      let tracker = this.state.archivedTracker[id];

      if (!tracker) {
        let timestamp = now;
        let source = 'observed';

        if (!this.state.trackerInitialized) {
          const annotationFile = join(this.annotationsDir, `${id}.pbtxt`);
          if (existsSync(annotationFile)) {
            try {
              timestamp = statSync(annotationFile).mtimeMs;
              source = 'annotation_mtime';
            } catch {}
          } else if (conv.state?.updateTime) {
            const parsed = Date.parse(conv.state.updateTime);
            if (!Number.isNaN(parsed) && parsed > 0) {
              timestamp = parsed;
              source = 'update_time';
            }
          }
        }

        tracker = { firstArchivedAtMs: timestamp, source };
        this.state.archivedTracker[id] = tracker;
        stateChanged = true;
      }

      const archivedMs = tracker.firstArchivedAtMs || now;
      const elapsedDays = Math.max(0, Math.floor((now - archivedMs) / (24 * 3600 * 1000)));
      const diskBytes = this.calculateConversationDiskUsage(id);
      const title = conv.annotations?.title || conv.state?.summary || `对话 ${id.slice(0, 8)}`;
      const preview = this.getPreviewSummary(id, conv.state?.summary);

      result.push({
        id,
        title,
        preview,
        archivedDays: elapsedDays,
        firstArchivedAtMs: archivedMs,
        archivedSource: tracker.source,
        diskBytes,
        starred: Boolean(conv.annotations?.starred),
        pinned: Boolean(conv.annotations?.pinned),
        runState: conv.state?.runState || 'RUN_STATE_IDLE',
        updateTime: conv.state?.updateTime || '',
      });
    }

    if (!this.state.trackerInitialized) {
      this.state.trackerInitialized = true;
      stateChanged = true;
    }

    if (stateChanged) {
      this.saveState();
    }

    result.sort((a, b) => b.archivedDays - a.archivedDays);
    return result;
  }

  async unarchiveConversations(ids) {
    const list = Array.isArray(ids) ? [...new Set(ids)].filter((id) => UUID_RE.test(id)) : [];
    const success = [];
    const failed = [];

    for (const id of list) {
      try {
        await this.lsClient.setArchived(id, false);
        success.push(id);
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }

    if (success.length > 0) {
      this.state = this.loadState();
      for (const id of success) delete this.state.archivedTracker[id];
      this.saveState();
    }

    return {
      ok: failed.length === 0,
      unarchivedCount: success.length,
      success,
      failed,
    };
  }

  async deleteConversations(ids) {
    const rawList = Array.isArray(ids) ? [...new Set(ids)] : [];
    const list = rawList.filter((id) => typeof id === 'string' && UUID_RE.test(id));
    const invalidIds = rawList.filter((id) => typeof id !== 'string' || !UUID_RE.test(id));
    const success = [];
    const failed = invalidIds.map((id) => ({ id: String(id), error: 'Invalid conversation UUID' }));
    let totalFreedBytes = 0;

    for (const id of list) {
      try {
        const usageBytes = this.calculateConversationDiskUsage(id);

        try {
          await this.lsClient.deleteConversation(id);
        } catch (rpcErr) {
          console.warn(`[archive-manager] LS DeleteConversation RPC failed for ${id}:`, rpcErr.message);
        }

        const targets = [
          join(this.brainDir, id),
          join(this.annotationsDir, `${id}.pbtxt`),
          join(this.conversationsDir, `${id}.pb`),
          join(this.conversationsDir, `${id}.db`),
          join(this.conversationsDir, `${id}.db-wal`),
          join(this.conversationsDir, `${id}.db-shm`),
        ];

        for (const target of targets) {
          if (existsSync(target)) {
            rmSync(target, { recursive: true, force: true });
          }
        }

        this.diskSizeCache.delete(id);
        totalFreedBytes += usageBytes;
        success.push(id);
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }

    if (success.length > 0) {
      this.state = this.loadState();
      for (const id of success) delete this.state.archivedTracker[id];
      this.saveState();
    }

    return {
      ok: failed.length === 0,
      deletedCount: success.length,
      freedBytes: totalFreedBytes,
      success,
      failed,
    };
  }

  async getSessionIndex() {
    try {
      const conversations = await this.lsClient.listAllConversations(true, true);
      if (!Array.isArray(conversations)) return null;
      const index = new Map();
      for (const conv of conversations) {
        if (typeof conv?.id !== 'string' || !UUID_RE.test(conv.id)) return null;
        const key = conv.id.toLowerCase();
        const previous = index.get(key);
        const running = [conv.state?.runState, conv.runState].some((state) => /^(RUN_STATE_)?RUNNING$/i.test(state));
        // A listed conversation is a main session unless explicitly marked.
        const subagent = conv.isSubagent === true || conv.state?.isSubagent === true;
        index.set(key, {
          running: running || Boolean(previous?.running),
          main: !subagent || Boolean(previous?.main),
          archived: (conv.annotations?.archived ?? conv.archived) === true && previous?.archived !== false,
          title: conv.annotations?.title || conv.title || previous?.title || conv.state?.summary || '',
          updated: Math.max(previous?.updated || 0, Date.parse(conv.state?.updateTime) || 0),
        });
      }
      return index;
    } catch {
      return null;
    }
  }

  getParentInfo(parentId, index, scan, node) {
    const key = parentId.toLowerCase();
    if (scan.parents.has(key)) return scan.parents.get(key);
    const listed = index?.get(key);
    const path = join(this.annotationsDir, scan.annotations.get(key) || key + '.pbtxt');
    const stat = checkedStat(path);
    let title = '';
    let archived;
    if (stat) {
      const text = readPrefix(path, stat.size);
      title = parseAnnotationPbtxt(text).title;
      // Never interpret an archive flag inside the title or a comment.
      const fields = text.replace(/"(?:[^"\\]|\\.)*"|#[^\r\n]*/g, '');
      const flag = fields.match(/\barchived\s*:\s*(true|false)\b/i);
      if (flag) archived = flag[1].toLowerCase() === 'true';
    }
    // Conflicting explicit states favor the active project. Only a complete
    // index can establish that a parent is missing from all three sources.
    let parentStatus = 'active';
    const isArchived = listed ? listed.archived && archived !== false : archived === true;
    if (isArchived) {
      parentStatus = 'archived';
    } else if (!listed && !stat && !node?.main && !scan.byId.has(key)) {
      parentStatus = index ? 'missing' : 'unknown';
    }
    const parentTitle = cleanPreview(String(title || listed?.title || node?.title || ''), 100);
    const info = { parentTitle, parentStatus };
    scan.parents.set(key, info);
    return info;
  }

  getSessionFiles() {
    checkedStat(this.appDataDir, true);
    const brains = new Map();
    if (checkedStat(this.brainDir, true)) {
      for (const id of readdirSync(this.brainDir)) {
        if (UUID_RE.test(id)) brains.set(id.toLowerCase(), id);
      }
    }
    const byId = new Map();
    const annotations = new Map();
    if (checkedStat(this.annotationsDir, true)) {
      for (const name of readdirSync(this.annotationsDir)) {
        if (name.toLowerCase().endsWith('.pbtxt')) annotations.set(name.slice(0, -6).toLowerCase(), name);
      }
    }
    if (checkedStat(this.conversationsDir, true)) {
      for (const name of readdirSync(this.conversationsDir)) {
        const key = name.split('.')[0].toLowerCase();
        if (!byId.has(key)) byId.set(key, []);
        byId.get(key).push(name);
      }
    }
    return { byId, annotations, brains, nodes: new Map(), parents: new Map() };
  }

  readSessionNode(key, index, scan) {
    if (!UUID_RE.test(key)) throw new Error('Invalid conversation UUID');
    if (index?.get(key)?.main || scan.annotations.has(key)) return { main: true };
    if (scan.nodes.has(key)) return scan.nodes.get(key);
    const id = scan.brains.get(key);
    if (!id) return null;
    const brain = join(this.brainDir, id);
    if (!checkedStat(brain, true)) throw new Error('会话目录已变化');
    const generated = join(brain, '.system_generated');
    const logs = join(generated, 'logs');
    const transcript = join(logs, 'transcript.jsonl');
    checkedStat(generated, true);
    checkedStat(logs, true);
    const transcriptStat = checkedStat(transcript);
    let node;
    if (transcriptStat) {
      const lines = readPrefix(transcript, transcriptStat.size).split(/\r?\n/, 6);
      const first = JSON.parse(lines[0].trim());
      if (first?.source === 'USER_EXPLICIT') {
        node = { main: true, title: cleanPreview(recordText(first), 64) };
      } else if (first?.type === 'SYSTEM_MESSAGE' && ['SYSTEM', 'SYSTEM_SDK'].includes(first.source)) {
        node = { kind: first.source.toLowerCase(), ...sessionDetails(lines) };
      } else {
        throw new Error('无法确认会话身份');
      }
    } else if (checkedStat(join(this.conversationsDir, id + '.db')) ||
               checkedStat(join(this.conversationsDir, id + '.pb'))) {
      // A listed subagent without a transcript has no usable sender.
      node = index?.get(key)?.main === false ? { directParentId: '' } : { main: true };
    } else {
      node = { kind: 'orphan_brain', directParentId: '' };
    }
    scan.nodes.set(key, node);
    return node;
  }

  getRecycledParents() {
    // If only an intermediate was recycled, its children can still reach the
    // root via the audit log. Never reuse a previous title or archive status.
    const moved = new Map();
    for (const log of this.getCleanupLogs()) {
      if (log?.scope !== 'subagent' || !Array.isArray(log.items)) continue;
      for (const item of log.items) {
        if (!item?.trashed || typeof item.id !== 'string' || !UUID_RE.test(item.id)) continue;
        const key = item.id.toLowerCase();
        const parent = item.directParentId;
        if (!moved.has(key) && typeof parent === 'string' && (!parent || UUID_RE.test(parent))) {
          moved.set(key, parent);
        }
      }
    }
    return moved;
  }

  resolveSessionRoot(id, directParentId, index, scan, moved) {
    const visited = new Set([id.toLowerCase()]);
    const unknown = { parentId: '', parentTitle: '', parentStatus: 'unknown', depth: 0 };
    let parentId = directParentId;
    let depth = 0;
    while (parentId) {
      const key = parentId.toLowerCase();
      if (visited.has(key) || depth >= MAX_PARENT_DEPTH) {
        return { ...unknown, lineageError: '主对话归属链循环或超出深度限制' };
      }
      visited.add(key);
      depth++;
      const node = this.readSessionNode(key, index, scan);
      if (node?.invalid) return { ...unknown, lineageError: '无法核实上级会话身份' };
      if (!node && !scan.byId.has(key) && moved?.has(key)) {
        parentId = moved.get(key);
      } else if (node?.main || (!node && !index?.has(key))) {
        return { parentId: key, depth, ...this.getParentInfo(key, index, scan, node) };
      } else {
        parentId = node?.directParentId;
      }
    }
    return unknown;
  }

  inspectSubagent(id, index, minAgeHours, scan = this.getSessionFiles(), moved) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
    const key = id.toLowerCase();
    const listed = index?.get(key);
    const node = this.readSessionNode(key, index, scan);
    if (!node?.kind || checkedStat(join(this.annotationsDir, id + '.pbtxt'))) return null;
    const { kind, role, workspace = '', directParentId } = node;
    const brain = join(this.brainDir, id);
    const usage = { diskBytes: 0, lastActiveAtMs: listed?.updated || 0 };
    const entries = [];
    measureBrain(brain, usage, kind === 'orphan_brain' ? entries : null);
    for (const name of scan.byId.get(key) || []) {
      const stat = checkedStat(join(this.conversationsDir, name));
      usage.lastActiveAtMs = Math.max(usage.lastActiveAtMs, stat.mtimeMs);
      if (SESSION_EXTENSIONS.includes(name.slice(id.length + 1))) usage.diskBytes += stat.size;
    }

    const root = this.resolveSessionRoot(id, directParentId, index, scan, moved);
    const ageHours = Math.max(0, (this.now() - usage.lastActiveAtMs) / HOUR_MS);
    let protectedReason = '';
    if (!index) protectedReason = '无法核实主对话列表';
    else if (listed?.running) protectedReason = '正在运行';
    else if (root.lineageError) protectedReason = root.lineageError;
    else if (ageHours < minAgeHours) protectedReason = '最近 ' + minAgeHours + ' 小时内有修改';
    const item = { id, kind, ...usage, ageHours, protected: Boolean(protectedReason), protectedReason };
    const labels = { system: '普通子代理', system_sdk: 'SDK 子代理', orphan_brain: '孤儿目录' };
    const preview = node.preview || (entries.length ? '包含目录/文件：' + entries.join(', ').slice(0, 192) : '无可见目录或文件');
    const title = role || root.parentTitle || workspace || labels[kind] + ' ' + id.slice(0, 8);
    return { ...item, ...root, directParentId, title, preview, workspace, entries };
  }

  async listSubagentSessions(options = {}) {
    const { minAgeHours = DEFAULT_MIN_AGE_HOURS, includeSdk = true, parentStatus = 'all', skipActiveParents = false } = options;
    if (!Number.isFinite(minAgeHours) || minAgeHours < 0) throw new Error('Invalid minAgeHours');
    if (!PARENT_FILTERS.includes(parentStatus) || typeof skipActiveParents !== 'boolean') throw new Error('Invalid parent filter');
    const items = [];
    if (!checkedStat(this.brainDir, true)) return summarizeSessions(items);
    const index = await this.getSessionIndex();
    const scan = this.getSessionFiles();
    const moved = this.getRecycledParents();
    // Build the complete graph before applying any display or cleanup filter.
    for (const key of scan.brains.keys()) {
      try { this.readSessionNode(key, index, scan); } catch { scan.nodes.set(key, { invalid: true }); }
    }
    for (const [key, node] of scan.nodes) {
      if (!node.kind) continue;
      const id = scan.brains.get(key);
      try {
        const item = this.inspectSubagent(id, index, minAgeHours, scan, moved);
        if (!item || (!includeSdk && item.kind === 'system_sdk')) continue;
        if (skipActiveParents && item.parentStatus === 'active') continue;
        if (parentStatus === 'priority') {
          if (!['archived', 'missing'].includes(item.parentStatus)) continue;
        } else if (parentStatus !== 'all' && item.parentStatus !== parentStatus) continue;
        items.push(item);
      } catch {
        // Unreadable or ambiguous data cannot establish a safe identity.
      }
    }
    items.sort((a, b) => a.lastActiveAtMs - b.lastActiveAtMs);
    return summarizeSessions(items);
  }

  async previewSubagentCleanup(options = {}) {
    const { skipActiveParents = this.getSettings().subagentSkipActiveParents } = options;
    if (typeof skipActiveParents !== 'boolean') throw new Error('Invalid skipActiveParents');
    const { items } = await this.listSubagentSessions({ ...options, skipActiveParents: false });
    const selected = options.ids === undefined ? null : new Set(Array.isArray(options.ids) ? options.ids : []);
    const candidates = [];
    const skipped = [];
    for (const item of items) {
      if (selected ? !selected.has(item.id) : item.kind === 'orphan_brain') continue;
      let reason = item.protectedReason;
      if (!reason && skipActiveParents && item.parentStatus === 'active') reason = '所属主对话进行中';
      if (reason) skipped.push({ id: item.id, parentStatus: item.parentStatus, reason });
      else candidates.push(item);
    }
    return { dryRun: true, mode: 'recycle_bin', skipActiveParents, skipped, ...summarizeSessions(candidates) };
  }

  async deleteSubagentSessions(ids, options = {}) {
    let worker;
    const moveToTrash = async (paths) => {
      const batch = serializeTrashBatch(this.appDataDir, paths);
      if (this.moveToTrash) return await this.moveToTrash(paths);
      if (process.platform !== 'win32') return moveToUnixTrash(paths);
      worker ||= createWindowsTrashWorker();
      await worker.move(batch);
    };
    try {
      return await this.#recycleSubagentSessions(ids, options, moveToTrash);
    } finally {
      worker?.close();
    }
  }

  async #recycleSubagentSessions(ids, options, moveToTrash) {
    const { minAgeHours = DEFAULT_MIN_AGE_HOURS, includeSdk = true, scheduled = false } = options;
    if (!Number.isFinite(minAgeHours) || minAgeHours < 0) throw new Error('Invalid minAgeHours');
    const list = Array.isArray(ids) ? [...new Set(ids)] : [];
    const success = [];
    const failed = [];
    const items = [];
    const indexWarnings = [];
    const moved = this.getRecycledParents();
    let trashedBytes = 0;

    for (const id of list) {
      try {
        if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('Invalid conversation UUID');
        const index = await this.getSessionIndex();
        if (!index) throw new Error('无法核实主对话列表');
        if (index.get(id.toLowerCase())?.main) throw new Error('主对话受保护');
        const item = this.inspectSubagent(id, index, minAgeHours, this.getSessionFiles(), moved);
        if (!item) throw new Error('无法确认子代理身份');
        if (item.protected) throw new Error(item.protectedReason);
        if (options.expectedKinds && options.expectedKinds[id] !== item.kind) {
          throw new Error('分类已变化，请重新预览');
        }
        if (options.expectedParentStatuses && options.expectedParentStatuses[id] !== item.parentStatus) {
          throw new Error('主对话状态已变化，请重新预览');
        }
        if (options.expectedParentIds && options.expectedParentIds[id] !== item.parentId) {
          throw new Error('所属主对话已变化，请重新预览');
        }
        if (!includeSdk && item.kind === 'system_sdk') {
          throw new Error('不符合清理规则');
        }
        if (scheduled) {
          const settings = this.getSettings();
          if (settings.subagentSkipActiveParents && item.parentStatus === 'active') throw new Error('所属主对话进行中');
          if (!settings.subagentAutoCleanupEnabled || item.kind === 'orphan_brain' ||
              (item.kind === 'system_sdk' && !settings.subagentIncludeSdk) ||
              item.ageHours < Math.max(DEFAULT_MIN_AGE_HOURS, settings.subagentRetentionHours)) {
            throw new Error('不符合定期清理规则');
          }
        }

        // DeleteConversation may permanently remove files. Never call it
        // until the whole local session has left the original paths.
        const brain = resolve(this.brainDir, id);
        const files = SESSION_EXTENSIONS.map((ext) => resolve(this.conversationsDir, id + '.' + ext));
        const paths = [...files.filter((path) => checkedStat(path)), brain];
        try {
          await moveToTrash(paths);
          if (paths.some((path) => lstatSync(path, { throwIfNoEntry: false }))) {
            throw new Error('原路径仍有文件，请检查回收站');
          }
        } catch (err) {
          const missing = paths.filter((path) => !existsSync(path));
          const error = '移入回收站失败：' + err.message + (missing.length ? '。部分文件可能已移入，请核对回收站。' : '');
          failed.push({ id, error, missing });
          continue;
        }
        this.diskSizeCache.delete(id);
        trashedBytes += item.diskBytes;
        moved.set(id.toLowerCase(), item.directParentId);
        items.push({
          id, kind: item.kind, directParentId: item.directParentId, parentId: item.parentId,
          parentStatus: item.parentStatus, diskBytes: item.diskBytes, trashed: true,
        });
        success.push(id);
        try {
          const latest = await this.getSessionIndex();
          const listed = latest?.get(id.toLowerCase());
          checkedStat(this.appDataDir, true);
          checkedStat(this.brainDir, true);
          checkedStat(this.conversationsDir, true);
          checkedStat(this.annotationsDir, true);
          if (!latest || listed?.main || listed?.running || checkedStat(join(this.annotationsDir, id + '.pbtxt')) ||
              checkedStat(brain, true) || files.some((path) => checkedStat(path))) {
            throw new Error('无法确认会话状态或文件已重新生成，已跳过索引清理');
          }
          await this.lsClient.deleteConversation(id);
        } catch (err) {
          if (!/^not_found$/i.test(err.code) && !/^(conversation )?not[ _]found\b/i.test(err.message)) {
            indexWarnings.push({ id, error: err.message });
          }
        }
      } catch (err) {
        failed.push({ id: typeof id === 'string' ? id : '', error: err.message });
      }
    }

    // Keep the previous result fields for callers that count removed sessions.
    // Moving to trash does not necessarily increase free disk space.
    const result = {
      ok: failed.length === 0, mode: 'recycle_bin', trigger: scheduled ? 'scheduled' : 'manual',
      trashed: success, trashedCount: success.length, trashedBytes,
      deleted: success, deletedCount: success.length, freedBytes: trashedBytes, success, failed, indexWarnings,
      message: '已移入回收站 ' + success.length + ' 项，可从系统回收站还原。' +
        (failed.length ? failed.length + ' 项未完成。' : '') +
        (indexWarnings.length ? indexWarnings.length + ' 项索引未清理。' : ''),
    };
    if (list.length) {
      this.state = this.loadState();
      this.state.cleanupLogs.unshift({
        timestamp: this.now(), scope: 'subagent', count: success.length, items, ...result,
      });
      this.state.cleanupLogs = this.state.cleanupLogs.slice(0, 50);
      this.saveState();
    }
    return result;
  }

  async getAutoCleanupPreview() {
    const archived = await this.listArchivedConversations();
    const settings = this.getSettings();

    const candidates = archived.filter((item) => {
      if (item.runState === 'RUN_STATE_RUNNING') return false;
      if (item.archivedDays < settings.retentionDays) return false;
      if (settings.skipStarred && item.starred) return false;
      if (settings.skipPinned && item.pinned) return false;
      return true;
    });

    const totalBytes = candidates.reduce((acc, c) => acc + c.diskBytes, 0);

    return {
      retentionDays: settings.retentionDays,
      skipStarred: settings.skipStarred,
      skipPinned: settings.skipPinned,
      count: candidates.length,
      totalBytes,
      items: candidates,
    };
  }

  async runAutoCleanup(isManual = false) {
    const settings = this.getSettings();
    const mode = isManual ? 'manual' : 'scheduled';
    const now = this.now();
    const result = { triggered: true, cleanedCount: 0, freedBytes: 0, mode };
    // The existing manual archive command remains archive-only.
    if (isManual || settings.autoCleanupEnabled) {
      const preview = await this.getAutoCleanupPreview();
      if (preview.count) {
        const details = await this.deleteConversations(preview.items.map((i) => i.id));
        result.details = details;
        result.cleanedCount = details.deletedCount;
        result.freedBytes = details.freedBytes;
        this.state = this.loadState();
        this.state.cleanupLogs.unshift({
          timestamp: now, mode, count: details.deletedCount, freedBytes: details.freedBytes,
          items: preview.items.map((i) => ({ id: i.id, title: i.title, archivedDays: i.archivedDays })),
        });
        this.state.cleanupLogs = this.state.cleanupLogs.slice(0, 50);
        this.saveState();
      }
    }

    if (!isManual && settings.subagentAutoCleanupEnabled) {
      const options = {
        minAgeHours: Math.max(DEFAULT_MIN_AGE_HOURS, settings.subagentRetentionHours),
        includeSdk: settings.subagentIncludeSdk,
        skipActiveParents: settings.subagentSkipActiveParents,
        scheduled: true,
      };
      const preview = await this.previewSubagentCleanup(options);
      options.expectedParentIds = Object.fromEntries(preview.items.map((item) => [item.id, item.parentId]));
      const details = await this.deleteSubagentSessions(preview.items.map((i) => i.id), options);
      result.subagents = { ...details, skipped: preview.skipped };
      result.cleanedCount += details.deletedCount;
      result.trashedBytes = details.trashedBytes;
    }
    this.state = this.loadState();
    this.state.settings.lastAutoCleanupAtMs = now;
    this.saveState();
    return result;
  }

  async checkScheduledCleanup() {
    if (this.cleanupRunning) return { triggered: false, reason: 'already_running' };
    const settings = this.getSettings();
    if (!settings.autoCleanupEnabled && !settings.subagentAutoCleanupEnabled) {
      return { triggered: false, reason: 'disabled' };
    }

    const now = this.now();
    const intervalMs = settings.checkIntervalHours * 3600 * 1000;
    if (now - (settings.lastAutoCleanupAtMs || 0) < intervalMs) {
      return { triggered: false, reason: 'interval_not_reached' };
    }

    this.cleanupRunning = true;
    try {
      return await this.runAutoCleanup(false);
    } finally {
      this.cleanupRunning = false;
    }
  }
}
