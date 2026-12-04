import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { LanguageServerClient } from './ls_client.mjs';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_SETTINGS = Object.freeze({
  autoCleanupEnabled: false,
  retentionDays: 30,
  checkIntervalHours: 24,
  skipStarred: true,
  skipPinned: true,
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

export class ArchiveManagerCore {
  constructor(options = {}) {
    this.appDataDir = options.appDataDir || resolveAppDataDir();
    this.statePath = options.statePath || join(homedir(), '.gemini', 'config', 'archive-manager', 'state.json');
    this.lsClient = options.lsClient || new LanguageServerClient();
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
          settings: { ...DEFAULT_SETTINGS, ...(raw?.settings || {}) },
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
    return { ...this.state.settings };
  }

  getCleanupLogs() {
    return [...(this.state.cleanupLogs || [])];
  }

  updateSettings(patch = {}) {
    const updated = { ...this.state.settings };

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
        delete this.state.archivedTracker[id];
        success.push(id);
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }

    if (success.length > 0) {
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

        delete this.state.archivedTracker[id];
        this.diskSizeCache.delete(id);
        totalFreedBytes += usageBytes;
        success.push(id);
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }

    if (success.length > 0) {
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
    const preview = await this.getAutoCleanupPreview();
    const now = this.now();

    if (preview.count === 0) {
      this.state.settings.lastAutoCleanupAtMs = now;
      this.saveState();
      return {
        triggered: true,
        cleanedCount: 0,
        freedBytes: 0,
        mode: isManual ? 'manual' : 'scheduled',
      };
    }

    const idsToDelete = preview.items.map((i) => i.id);
    const deleteResult = await this.deleteConversations(idsToDelete);

    const logEntry = {
      timestamp: now,
      mode: isManual ? 'manual' : 'scheduled',
      count: deleteResult.deletedCount,
      freedBytes: deleteResult.freedBytes,
      items: preview.items.map((i) => ({ id: i.id, title: i.title, archivedDays: i.archivedDays })),
    };

    this.state.cleanupLogs.unshift(logEntry);
    this.state.cleanupLogs = this.state.cleanupLogs.slice(0, 50);
    this.state.settings.lastAutoCleanupAtMs = now;
    this.saveState();

    return {
      triggered: true,
      cleanedCount: deleteResult.deletedCount,
      freedBytes: deleteResult.freedBytes,
      mode: logEntry.mode,
      details: deleteResult,
    };
  }

  async checkScheduledCleanup() {
    const settings = this.getSettings();
    if (!settings.autoCleanupEnabled) {
      return { triggered: false, reason: 'disabled' };
    }

    const now = this.now();
    const intervalMs = settings.checkIntervalHours * 3600 * 1000;
    if (now - (settings.lastAutoCleanupAtMs || 0) < intervalMs) {
      return { triggered: false, reason: 'interval_not_reached' };
    }

    return await this.runAutoCleanup(false);
  }
}
