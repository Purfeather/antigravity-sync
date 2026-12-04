// Aux Pane Sidecar UI server for Claude Studio (agy-claude-studio).
// Uses sidecar_sdk and cleans up cleanly via host /healthz watchdog when Antigravity exits.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, opendirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const cdp = require('../../src/cdp.js');
const lifecycle = require('../../src/lifecycle.js');
const notifyCore = require('../../src/notify-core.js');
const aiTranslateCore = require('../../src/ai-translate-core.js');
const scriptsCore = require('../../src/scripts-core.js');
const periodicSync = require('../../src/periodic-sync.js');
const i18nSync = require('../../src/i18n-sync.js');
const { updateConfigSetting, injectOnce } = require('../../src/inject.js');
const { removeFromAllWindows } = require('../../src/remove.js');

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT_DIR = resolve(__dirname, '..', '..');
const HTML_PATH = join(__dirname, 'index.html');
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Referrer-Policy': 'no-referrer' };
const LATEST_RELEASE_API_URL = 'https://api.github.com/repos/eosglyph/agy-claude-studio/releases/latest';
const RELEASES_LIST_API_URL = 'https://api.github.com/repos/eosglyph/agy-claude-studio/releases?per_page=10';
const LATEST_RELEASE_WEB_URL = 'https://github.com/eosglyph/agy-claude-studio/releases/latest';
const RELEASES_LIST_WEB_URL = 'https://github.com/eosglyph/agy-claude-studio/releases';
const LATEST_PACKAGE_RAW_URL = 'https://raw.githubusercontent.com/eosglyph/agy-claude-studio/main/package.json';

const LAUNCHER_CACHE_TTL_MS = 30000;
let launcherDiagCache = { at: 0, value: null };

async function getLauncherDiagnosticsCached() {
  const now = Date.now();
  if (launcherDiagCache.value && now - launcherDiagCache.at < LAUNCHER_CACHE_TTL_MS) {
    return launcherDiagCache.value;
  }
  let res = null;
  try {
    res = await lifecycle.ensureDesktopRemoteDebuggingLaunchers({ enabled: true });
  } catch (err) {
    res = { checked: true, configured: false, updated: false, reason: err?.message || 'error' };
  }
  const normalized = {
    checked: Boolean(res?.checked),
    configured: Boolean(res?.configured),
    updated: Boolean(res?.updated),
    updatedCount: Array.isArray(res?.updatedPaths) ? res.updatedPaths.length : 0,
    configuredCount: Array.isArray(res?.configuredPaths) ? res.configuredPaths.length : 0,
    reason: String(res?.reason || ''),
  };
  launcherDiagCache = { at: now, value: normalized };
  return normalized;
}

function detectUsageMonitorInstalled(pluginDirs) {
  const roots = Array.isArray(pluginDirs) && pluginDirs.length > 0
    ? pluginDirs
    : [
        resolve(__dirname, '..', '..', '..'),
        join(homedir(), '.gemini', 'config', 'plugins'),
        join(homedir(), '.gemini', 'antigravity', 'plugins'),
      ];
  const seen = new Set();
  for (const rawRoot of roots) {
    if (!rawRoot) continue;
    const root = resolve(String(rawRoot));
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (!existsSync(root)) continue;
      for (const directName of ['usage-monitor', 'antigravity-usage-monitor']) {
        const directManifest = join(root, directName, 'plugin.json');
        if (existsSync(directManifest)) return true;
      }
      const entries = readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const manifestPath = join(root, entry.name, 'plugin.json');
        if (!existsSync(manifestPath)) continue;
        try {
          const parsed = cdp.parseJsonText(readFileSync(manifestPath, 'utf8'));
          const name = String(parsed?.name || '').toLowerCase();
          if (name === 'usage-monitor' || name === 'antigravity-usage-monitor' || /usage-monitor/.test(name)) {
            return true;
          }
        } catch {}
      }
    } catch {}
  }
  return false;
}

const REMOTE_LOCALE_MANIFEST_TTL_MS = 10 * 60 * 1000;
const REMOTE_LOCALE_RETRY_MS = 30_000;

function createRemoteLocaleManifestCache(fetchManifest, now = Date.now) {
  let value = null;
  let lastSuccessAt = -Infinity;
  let lastAttemptAt = -Infinity;
  let inFlight = null;

  function recordSuccess(manifest) {
    const locales = manifest?.locales;
    if (!locales || typeof locales !== 'object' || Array.isArray(locales) || Object.keys(locales).length === 0) return;
    value = manifest;
    lastSuccessAt = now();
  }

  function read() {
    const time = now();
    const stale = time - lastSuccessAt >= REMOTE_LOCALE_MANIFEST_TTL_MS;
    if (stale && !inFlight && time - lastAttemptAt >= REMOTE_LOCALE_RETRY_MS) {
      const previous = value;
      lastAttemptAt = time;
      inFlight = Promise.resolve().then(fetchManifest).then((manifest) => {
        // A manual sync may have supplied newer data while this request was pending.
        if (value === previous) recordSuccess(manifest);
      }).catch(() => {}).finally(() => { inFlight = null; });
    }
    return { value, stale };
  }
  return { read, recordSuccess };
}

const remoteLocaleManifestCache = createRemoteLocaleManifestCache(() => i18nSync.fetchRemoteLocaleManifest({
  userAgent: `agy-claude-studio/${cdp.PLUGIN_VERSION}`,
  timeoutMs: 5000,
}));

async function getStudioStatus() {
  const config = cdp.readConfig();
  const ports = cdp.readActivePorts();
  const watcherLock = lifecycle.readWatcherLockInfo(cdp.PID_FILE, cdp.LOCK_FILE);
  const watcherAlive = Boolean(watcherLock && watcherLock.alive);
  const watcherPid = watcherAlive ? watcherLock.pid : null;
  const usageMonitorInstalled = detectUsageMonitorInstalled();

  let activePort = null;
  let pages = [];
  let windowCount = 0;
  for (const port of ports) {
    try {
      const list = await cdp.listPages(port);
      activePort = port;
      pages = list.map((p) => ({
        id: p.id,
        title: p.title || p.url || 'Antigravity',
      }));
      windowCount = list.filter((p) => cdp.isAntigravityPageTarget(p)).length || pages.length;
      if (pages.length > 0) break;
    } catch {}
  }

  const launcher = !activePort
    ? await getLauncherDiagnosticsCached()
    : { checked: false, configured: true, updated: false, updatedCount: 0, configuredCount: 0, reason: '' };
  const hostInfo = !activePort ? lifecycle.resolveDesktopHostExecutable() : { found: false };
  const canRelaunch = Boolean(hostInfo.found || process.platform === 'win32' || process.platform === 'darwin');

  const remoteManifest = remoteLocaleManifestCache.read();
  const compatInfo = cdp.readI18nCompatData();
  const updateState = await inspectGitRepoStateAsyncCached(PLUGIN_ROOT_DIR);
  const hasPluginManifest = existsSync(join(PLUGIN_ROOT_DIR, 'plugin.json'));
  const updateMode = updateState.isGitRepo
    ? updateState.gitClean
      ? 'git'
      : 'dirty_git'
    : hasPluginManifest
    ? 'archive'
    : 'manual';

  return {
    ok: true,
    version: cdp.PLUGIN_VERSION,
    config,
    defaults: cdp.DEFAULT_CONFIG,
    watcher: {
      alive: watcherAlive,
      pid: watcherAlive ? watcherPid : null,
    },
    integrations: {
      usageMonitorInstalled,
    },
    i18nCompat: {
      version: compatInfo.version,
      updatedAt: compatInfo.updatedAt,
      hasRemote: compatInfo.hasRemote,
      pluginCount: compatInfo.plugins.length,
      selectorCount: compatInfo.selectors.length,
    },
    i18nPack: {
      ...i18nSync.getLocalePackStatus(config.language, cdp.PLUGIN_DATA_DIR || cdp.STATE_DIR, {
        remoteManifest: remoteManifest.value,
      }),
      stale: remoteManifest.stale,
    },
    notify: notifyCore.getNotifyStatusSummary(resolveNotifyDir()),
    update: {
      isGitRepo: updateState.isGitRepo,
      gitClean: updateState.gitClean,
      updateMode,
      canAutoUpdate: updateMode === 'git' || updateMode === 'archive',
      releaseUrl: LATEST_RELEASE_WEB_URL,
    },
    launcher,
    cdp: {
      port: activePort,
      candidatePorts: ports,
      pageCount: pages.length,
      windowCount,
      needsCdpRestart: !activePort,
      canRelaunch,
      pages,
    },
  };
}

async function relaunchDesktopHost() {
  await lifecycle.ensureDesktopRemoteDebuggingLaunchers({ enabled: true }).catch(() => null);
  launcherDiagCache = { at: 0, value: null };
  return lifecycle.triggerDesktopHostRelaunch({
    stalePortFiles: cdp.resolvePortCandidates(),
    tempDir: cdp.STATE_DIR,
  });
}

async function applyConfigUpdate(data) {
  const updates = data && typeof data.updates === 'object' && data.updates !== null
    ? data.updates
    : data && typeof data.key === 'string'
    ? { [data.key]: data.value }
    : {};

  const applied = [];
  const rejected = [];
  for (const [k, v] of Object.entries(updates)) {
    if (updateConfigSetting(k, v)) {
      applied.push(k);
    } else {
      rejected.push(k);
    }
  }

  const watcherLock = lifecycle.readWatcherLockInfo(cdp.PID_FILE, cdp.LOCK_FILE);
  const watcherAlive = Boolean(watcherLock && watcherLock.alive);
  const watcherPid = watcherAlive ? watcherLock.pid : null;
  if (applied.includes('receivePrerelease')) {
    updateCheckCache = { at: 0, channel: '', value: null };
  }
  if (applied.length > 0 && !watcherAlive) {
    try {
      await injectOnce({ log: () => {} });
    } catch {}
  }

  return {
    ok: rejected.length === 0,
    applied,
    rejected,
    config: cdp.readConfig(),
  };
}

async function openUsageMonitorPaneInHost() {
  const ports = cdp.readActivePorts();
  let lastResult = { ok: false, status: 'cdp_unavailable' };
  for (const port of ports) {
    let pages = [];
    try {
      pages = await cdp.listPages(port);
    } catch {
      continue;
    }
    for (const p of pages) {
      if (!p?.webSocketDebuggerUrl) continue;
      let sess = null;
      try {
        sess = await cdp.CdpSession.connect(p.webSocketDebuggerUrl);
        const res = await sess.evaluate(
          '(() => { const api = window.__agClaudeStudio || window.__agClaudeStyle; return (api && typeof api.openUsageMonitorPane === "function") ? api.openUsageMonitorPane({ forceSwitch: true }) : { ok: false, status: "not_injected" }; })()',
          false
        );
        if (res && res.ok) return res;
        if (res) lastResult = res;
      } catch {
        // try next target
      } finally {
        sess?.close();
      }
    }
  }
  return lastResult;
}

async function showScriptOutputInHostChat(data) {
  const payload = {
    name: String(data?.name || 'Script Output').slice(0, 120),
    ok: Boolean(data?.ok),
    exitCode: Number.isFinite(Number(data?.exitCode)) ? Number(data.exitCode) : 0,
    durationMs: Math.max(0, Number(data?.durationMs || 0) || 0),
    combined: String(data?.combined || '').slice(0, 48000),
  };
  const ports = cdp.readActivePorts();
  let lastResult = { ok: false, status: 'cdp_unavailable' };
  for (const port of ports) {
    let pages = [];
    try {
      pages = await cdp.listPages(port);
    } catch {
      continue;
    }
    for (const p of pages) {
      if (!p?.webSocketDebuggerUrl || !cdp.isAntigravityPageTarget(p)) continue;
      let sess = null;
      try {
        sess = await cdp.CdpSession.connect(p.webSocketDebuggerUrl);
        const expr = `(() => { const api = window.__agClaudeStudio || window.__agClaudeStyle; return (api && typeof api.showScriptOutputInChat === "function") ? api.showScriptOutputInChat(${JSON.stringify(payload)}) : { ok: false, status: "not_injected" }; })()`;
        const res = await sess.evaluate(expr, false);
        if (res && res.ok) return res;
        if (res) lastResult = res;
      } catch {
        // try next window
      } finally {
        sess?.close();
      }
    }
  }
  return lastResult;
}

async function collectSortedCdpCandidates(cdpClient = cdp, preferredConversationId = '') {
  const reqId = String(preferredConversationId || '').trim();
  const ports = cdpClient.readActivePorts();
  const all = [];
  for (const port of ports) {
    let pages = [];
    try {
      pages = await cdpClient.listPages(port);
    } catch {
      continue;
    }
    for (const p of pages) {
      if (!p?.webSocketDebuggerUrl || !cdpClient.isAntigravityPageTarget(p)) continue;
      const urlMatch = reqId && String(p.url || '').includes(reqId) ? 1 : 0;
      all.push({ port, page: p, urlMatch });
    }
  }
  all.sort((a, b) => b.urlMatch - a.urlMatch);
  return all;
}

const SIDE_QUESTIONS_CACHE_TTL_MS = 4500;
const sideQuestionsCache = new Map();
const sideQuestionsInFlight = new Map();
let sideQuestionsCacheGen = 0;

function clearSideQuestionsCache() {
  sideQuestionsCacheGen += 1;
  sideQuestionsCache.clear();
  sideQuestionsInFlight.clear();
}

async function queryHostSideQuestionsUncached(reqId, cdpClient) {
  const candidates = await collectSortedCdpCandidates(cdpClient, reqId);
  let fallback = { ok: false, conversationId: reqId, items: [] };
  for (const { page: p } of candidates) {
    let sess = null;
    try {
      sess = await cdpClient.CdpSession.connect(p.webSocketDebuggerUrl);
      const expr = `(() => { const api = window.__agClaudeStudio || window.__agClaudeStyle; return (api && typeof api.getSideQuestionsState === "function") ? api.getSideQuestionsState(${JSON.stringify(reqId)}) : null; })()`;
      const res = await sess.evaluate(expr, false);
      if (res && res.ok && res.owned !== false) {
        if (!reqId) {
          if (Array.isArray(res.items) && res.items.length > 0) return res;
          if (!fallback.ok && res.conversationId) fallback = res;
        } else if (res.conversationId === reqId) {
          return res;
        }
      }
    } catch {
      // try next target
    } finally {
      sess?.close();
    }
  }
  return fallback;
}

async function queryHostSideQuestions(
  preferredConversationId = '',
  { cdpClient = cdp, cacheTtlMs = SIDE_QUESTIONS_CACHE_TTL_MS, forceRefresh = false } = {}
) {
  const reqId = String(preferredConversationId || '').trim();
  const useCache = cdpClient === cdp && Number(cacheTtlMs) > 0;
  if (!useCache) {
    return queryHostSideQuestionsUncached(reqId, cdpClient);
  }
  const now = Date.now();
  if (!forceRefresh) {
    const cached = sideQuestionsCache.get(reqId);
    if (cached && now < cached.expiresAt) {
      return cached.value;
    }
    const pending = sideQuestionsInFlight.get(reqId);
    if (pending) return pending;
  }
  const gen = sideQuestionsCacheGen;
  const job = queryHostSideQuestionsUncached(reqId, cdpClient)
    .then((res) => {
      if (gen === sideQuestionsCacheGen) {
        if (sideQuestionsCache.size >= 24) sideQuestionsCache.clear();
        sideQuestionsCache.set(reqId, { value: res, expiresAt: Date.now() + Number(cacheTtlMs) });
      }
      return res;
    })
    .finally(() => {
      if (sideQuestionsInFlight.get(reqId) === job) {
        sideQuestionsInFlight.delete(reqId);
      }
    });
  sideQuestionsInFlight.set(reqId, job);
  return job;
}

function shouldContinueSideQuestionSearch(res) {
  if (!res || res.ok) return false;
  const tag = String(res.reason || res.action || res.status || '').trim();
  return !tag || tag === 'conversation_not_found' || tag === 'not_injected' || tag === 'composer_not_found';
}

async function openSideQuestionInHost(data = {}, { cdpClient = cdp } = {}) {
  clearSideQuestionsCache();
  const hasExplicitIndex = data?.index !== undefined && data?.index !== null && data?.index !== '';
  const payload = {
    conversationId: String(data?.conversationId || '').trim(),
    cascadeId: String(data?.cascadeId || '').trim(),
    tabId: String(data?.tabId || '').trim(),
    index: hasExplicitIndex ? data.index : null,
    forceNew: Boolean(data?.forceNew),
  };
  const candidates = await collectSortedCdpCandidates(cdpClient, payload.conversationId);
  let lastResult = { ok: false, status: 'cdp_unavailable' };
  for (const { page: p } of candidates) {
    let sess = null;
    try {
      sess = await cdpClient.CdpSession.connect(p.webSocketDebuggerUrl);
      const expr = `(() => { const api = window.__agClaudeStudio || window.__agClaudeStyle; return (api && typeof api.openSideQuestion === "function") ? api.openSideQuestion(${JSON.stringify(payload)}) : { ok: false, status: "not_injected" }; })()`;
      const res = await sess.evaluate(expr, false);
      if (res && res.ok) return res;
      if (res) {
        lastResult = res;
        if (!shouldContinueSideQuestionSearch(res)) return res;
      }
    } catch {
      // try next window
    } finally {
      sess?.close();
    }
  }
  return lastResult;
}

function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '').split('+')[0];
  if (!clean) return null;
  const dashIdx = clean.indexOf('-');
  const coreStr = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
  const preStr = dashIdx >= 0 ? clean.slice(dashIdx + 1) : '';
  const parts = coreStr.split('.').map((n) => parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  while (parts.length < 3) parts.push(0);
  const prerelease = preStr ? preStr.split('.').filter(Boolean) : [];
  return { core: parts.slice(0, 3), prerelease };
}

function isPrereleaseTag(raw) {
  const parsed = parseSemver(raw);
  return Boolean(parsed && parsed.prerelease.length > 0);
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] > pb.core[i]) return 1;
    if (pa.core[i] < pb.core[i]) return -1;
  }
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const na = parseInt(ai, 10);
      const nb = parseInt(bi, 10);
      if (na !== nb) return na > nb ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

function inspectGitRepoState(pluginDir = PLUGIN_ROOT_DIR, execFn = execFileSync) {
  const isGitRepo = Boolean(pluginDir && existsSync(join(pluginDir, '.git')));
  if (!isGitRepo) return { isGitRepo: false, gitClean: false, branch: '' };
  try {
    const statusOut = String(execFn('git', ['status', '--porcelain'], { cwd: pluginDir, env: buildSafeChildEnv(), encoding: 'utf8', timeout: 5000 })).trim();
    let branch = '';
    try {
      branch = String(execFn('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: pluginDir, env: buildSafeChildEnv(), encoding: 'utf8', timeout: 5000 })).trim();
    } catch {}
    return { isGitRepo: true, gitClean: statusOut.length === 0, branch };
  } catch {
    return { isGitRepo: true, gitClean: false, branch: '' };
  }
}

const GIT_STATE_CACHE_TTL_MS = 30000;
const gitStateAsyncCache = new Map(); // resolvedDir -> { at, value, promise }

function execGitAsync(args, cwd, timeoutMs = 5000) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile('git', args, { cwd, env: buildSafeChildEnv(), encoding: 'utf8', timeout: timeoutMs }, (err, stdout) => {
      if (err) return rejectPromise(err);
      resolvePromise(String(stdout || '').trim());
    });
  });
}

async function inspectGitRepoStateAsyncCached(pluginDir = PLUGIN_ROOT_DIR) {
  const isGitRepo = Boolean(pluginDir && existsSync(join(pluginDir, '.git')));
  if (!isGitRepo) return { isGitRepo: false, gitClean: false, branch: '' };
  const key = resolve(pluginDir);
  const now = Date.now();
  const cached = gitStateAsyncCache.get(key);
  if (cached?.value && now - cached.at < GIT_STATE_CACHE_TTL_MS) {
    return cached.value;
  }
  if (cached?.promise) {
    return cached.promise;
  }
  const run = (async () => {
    try {
      const [statusOut, branch] = await Promise.all([
        execGitAsync(['status', '--porcelain'], pluginDir, 5000),
        execGitAsync(['rev-parse', '--abbrev-ref', 'HEAD'], pluginDir, 5000).catch(() => ''),
      ]);
      const value = { isGitRepo: true, gitClean: statusOut.length === 0, branch };
      gitStateAsyncCache.set(key, { at: Date.now(), value, promise: null });
      return value;
    } catch {
      const value = { isGitRepo: true, gitClean: false, branch: '' };
      gitStateAsyncCache.set(key, { at: Date.now(), value, promise: null });
      return value;
    }
  })();
  gitStateAsyncCache.set(key, { at: cached?.at || 0, value: cached?.value || null, promise: run });
  return run;
}

const UPDATE_CHECK_CACHE_TTL_MS = 10 * 60 * 1000;
let updateCheckCache = { at: 0, channel: '', value: null };

function isValidStudioPluginDir(pluginDir) {
  if (!pluginDir) return false;
  const manifestPath = join(pluginDir, 'plugin.json');
  if (!existsSync(manifestPath)) return false;
  try {
    const manifest = cdp.parseJsonText(readFileSync(manifestPath, 'utf8'));
    const name = String(manifest?.name || '').trim().toLowerCase();
    return name === 'agy-claude-studio' || name.startsWith('agy-claude-');
  } catch {
    return false;
  }
}

async function checkStudioUpdate({
  fetchFn = typeof fetch === 'function' ? fetch : null,
  pluginDir = PLUGIN_ROOT_DIR,
  currentVersion = cdp.PLUGIN_VERSION,
  execFn = execFileSync,
  timeoutMs = 8000,
  forceRefresh = false,
  includePrerelease = undefined,
} = {}) {
  const wantBeta =
    typeof includePrerelease === 'boolean'
      ? includePrerelease
      : Boolean(cdp.readConfig().receivePrerelease);
  const channel = wantBeta ? 'beta' : 'stable';

  const isDefaultCall =
    pluginDir === PLUGIN_ROOT_DIR &&
    currentVersion === cdp.PLUGIN_VERSION &&
    execFn === execFileSync &&
    (fetchFn === fetch || fetchFn === null);

  if (
    isDefaultCall &&
    !forceRefresh &&
    updateCheckCache.value &&
    updateCheckCache.channel === channel &&
    Date.now() - updateCheckCache.at < UPDATE_CHECK_CACHE_TTL_MS
  ) {
    return updateCheckCache.value;
  }

  const gitState = inspectGitRepoState(pluginDir, execFn);
  const canArchiveUpdate = !gitState.isGitRepo && isValidStudioPluginDir(pluginDir);
  const updateMode = gitState.isGitRepo
    ? gitState.gitClean
      ? 'git'
      : 'dirty_git'
    : canArchiveUpdate
    ? 'archive'
    : 'manual';
  const canAutoUpdate = updateMode === 'git' || updateMode === 'archive';
  const extraState = { ...gitState, updateMode, canAutoUpdate, channel, receivePrerelease: wantBeta };

  if (!fetchFn) {
    return { ok: false, error: 'fetch unavailable', currentVersion, ...extraState, releaseUrl: LATEST_RELEASE_WEB_URL };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const ua = `agy-claude-studio/${currentVersion}`;

  const buildOkResult = ({ latestTag, releaseName, publishedAt, releaseUrl, source, isPrerelease = false }) => {
    const cleanTag = String(latestTag || '').trim();
    const latestVersion = cleanTag.replace(/^v/i, '');
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, currentVersion) > 0);
    const result = {
      ok: true,
      source,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      latestTag: cleanTag || `v${currentVersion}`,
      hasUpdate,
      isPrerelease: Boolean(isPrerelease || isPrereleaseTag(cleanTag)),
      releaseName: String(releaseName || cleanTag || ''),
      publishedAt: String(publishedAt || ''),
      releaseUrl: String(releaseUrl || LATEST_RELEASE_WEB_URL),
      ...extraState,
    };
    if (isDefaultCall) {
      updateCheckCache = { at: Date.now(), channel, value: result };
    }
    return result;
  };

  let primaryErr = '';
  try {
    if (wantBeta) {
      // 0a. Beta channel primary: GitHub Releases list API (includes pre-releases, skips drafts)
      try {
        const listRes = await fetchFn(RELEASES_LIST_API_URL, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': ua },
          signal: controller.signal,
        });
        if (listRes.ok) {
          const list = await listRes.json();
          if (Array.isArray(list)) {
            let best = null;
            for (const item of list) {
              if (!item || item.draft) continue;
              const tag = String(item.tag_name || '').trim();
              if (!parseSemver(tag)) continue;
              if (!best || compareSemver(tag, best.tag_name) > 0) {
                best = item;
              }
            }
            if (best?.tag_name) {
              return buildOkResult({
                latestTag: best.tag_name,
                releaseName: best.name || best.tag_name,
                publishedAt: best.published_at || '',
                releaseUrl: best.html_url || RELEASES_LIST_WEB_URL,
                source: 'github-releases-api',
                isPrerelease: Boolean(best.prerelease || isPrereleaseTag(best.tag_name)),
              });
            }
          }
        } else {
          primaryErr = `HTTP ${listRes.status}`;
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        primaryErr = err?.message || 'network error';
      }

      // 0b. Beta channel fallback: public Releases HTML page (no REST API 60/hr limit)
      try {
        const htmlRes = await fetchFn(RELEASES_LIST_WEB_URL, {
          headers: { 'User-Agent': ua },
          signal: controller.signal,
        });
        if (htmlRes.ok) {
          const html = await htmlRes.text();
          const re = /\/eosglyph\/agy-claude-studio\/releases\/tag\/(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gi;
          let bestTag = '';
          let match = null;
          while ((match = re.exec(html)) !== null) {
            const candidate = match[1];
            if (!bestTag || compareSemver(candidate, bestTag) > 0) {
              bestTag = candidate;
            }
          }
          if (bestTag) {
            return buildOkResult({
              latestTag: bestTag,
              releaseName: bestTag,
              publishedAt: '',
              releaseUrl: `https://github.com/eosglyph/agy-claude-studio/releases/tag/${encodeURIComponent(bestTag)}`,
              source: 'releases-html',
              isPrerelease: isPrereleaseTag(bestTag),
            });
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }

    // 1. Primary (Stable): GitHub Releases latest API (rich metadata; may hit 403/429 rate limits on shared IPs)
    try {
      const res = await fetchFn(LATEST_RELEASE_API_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': ua },
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        const latestTag = String(data?.tag_name || '').trim();
        if (latestTag) {
          return buildOkResult({
            latestTag,
            releaseName: data?.name || latestTag,
            publishedAt: data?.published_at || '',
            releaseUrl: data?.html_url || LATEST_RELEASE_WEB_URL,
            source: 'github-api',
          });
        }
      } else {
        primaryErr = `HTTP ${res.status}`;
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      primaryErr = err?.message || 'network error';
    }

    // 2. Fallback A: GitHub Releases web redirect (no 60/hr REST API rate limit)
    try {
      const webRes = await fetchFn(LATEST_RELEASE_WEB_URL, {
        redirect: 'manual',
        headers: { 'User-Agent': ua },
        signal: controller.signal,
      });
      const loc = String(webRes?.headers?.get?.('location') || webRes?.url || '').trim();
      const tagMatch = loc.match(/\/releases\/tag\/(v?\d+\.\d+\.\d+[^/?#]*)/i);
      if (tagMatch) {
        return buildOkResult({
          latestTag: tagMatch[1],
          releaseName: tagMatch[1],
          publishedAt: '',
          releaseUrl: loc.startsWith('http') ? loc : `https://github.com${loc}`,
          source: 'release-redirect',
        });
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }

    // 3. Fallback B: Raw package.json on main (no REST API rate limit)
    try {
      const rawRes = await fetchFn(LATEST_PACKAGE_RAW_URL, {
        headers: { Accept: 'application/json', 'User-Agent': ua },
        signal: controller.signal,
      });
      if (rawRes.ok) {
        const pkg = await rawRes.json();
        const ver = String(pkg?.version || '').trim().replace(/^v/i, '');
        if (ver) {
          return buildOkResult({
            latestTag: `v${ver}`,
            releaseName: `v${ver}`,
            publishedAt: '',
            releaseUrl: LATEST_RELEASE_WEB_URL,
            source: 'raw-package',
          });
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }

    return {
      ok: false,
      error: primaryErr || 'update check failed',
      currentVersion,
      ...extraState,
      releaseUrl: LATEST_RELEASE_WEB_URL,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'timeout' : err?.message || 'network error',
      currentVersion,
      ...extraState,
      releaseUrl: LATEST_RELEASE_WEB_URL,
    };
  } finally {
    clearTimeout(timer);
  }
}

function findExtractedStudioRoot(extractDir) {
  if (isValidStudioPluginDir(extractDir)) return extractDir;
  try {
    const entries = readdirSync(extractDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const cand = join(extractDir, ent.name);
      if (isValidStudioPluginDir(cand)) return cand;
    }
  } catch {}
  return null;
}

const ARCHIVE_SKIP_TOP_NAMES = new Set(['.git', '.github', '.gitignore', 'node_modules', 'dist', 'release', 'releases']);
const UPDATE_DATA_NAMES = new Set([
  'plugin_data', 'config.json', 'notify.json', 'notify-state.json', 'scripts.json',
  'periodic-override.json', 'i18n-compat-remote.json', 'i18n-packs', '.watch.pid', '.watch.lock.json',
]);

function containsUpdatePath(parent, file) {
  const rel = relative(parent, file);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function getUpdatePathGuard(pluginDir, pluginDataDir) {
  const installRoot = realpathSync.native(pluginDir);
  const candidates = [pluginDataDir, cdp.STATE_DIR, cdp.CONFIG_FILE, resolveNotifyDir(), resolveScriptsDir()];
  const protectedPaths = new Set();
  for (const candidate of candidates.filter(Boolean)) {
    const raw = resolve(candidate);
    const rel = relative(resolve(pluginDir), raw);
    if (rel && containsUpdatePath(resolve(pluginDir), raw)) protectedPaths.add(resolve(installRoot, rel));
    try {
      const actual = realpathSync.native(raw);
      if (relative(installRoot, actual) && containsUpdatePath(installRoot, actual)) protectedPaths.add(actual);
    } catch {}
  }
  const isProtected = (target, replacingDirectory = false) => {
    const first = relative(installRoot, target).split(sep)[0].toLowerCase();
    return UPDATE_DATA_NAMES.has(first) || [...protectedPaths].some((data) => (
      containsUpdatePath(data, target) || (replacingDirectory && containsUpdatePath(target, data))
    ));
  };
  return { installRoot, isProtected };
}

function getArchiveCopyPlan(sourceRoot, installRoot, isProtected) {
  const files = [];
  const visit = (source, destination, top = false) => {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (top && ARCHIVE_SKIP_TOP_NAMES.has(entry.name.toLowerCase())) continue;
      const src = join(source, entry.name);
      const dst = join(destination, entry.name);
      if (isProtected(dst, !entry.isDirectory())) continue;
      if (!(entry.isFile() || entry.isDirectory())) throw new Error('Release archive contains an unsupported file type');
      const sourceStat = lstatSync(src);
      if (entry.isFile() && sourceStat.nlink !== 1) throw new Error('Release archive contains a hard link');
      const targetStat = lstatSync(dst, { throwIfNoEntry: false });
      if (targetStat && (entry.isDirectory() ? !targetStat.isDirectory() : !targetStat.isFile() || targetStat.nlink !== 1)) {
        throw new Error(`Unsafe update destination: ${relative(installRoot, dst)}`);
      }
      if (entry.isDirectory()) visit(src, dst);
      else files.push({ src, dst, exists: Boolean(targetStat) });
    }
  };
  visit(sourceRoot, installRoot, true);
  return files;
}

function applyArchiveCopyPlan(files, backupDir) {
  mkdirSync(backupDir);
  for (const [index, file] of files.entries()) {
    if (file.exists) copyFileSync(file.dst, join(backupDir, String(index)));
  }
  let lastAttempt = -1;
  try {
    for (const [index, file] of files.entries()) {
      mkdirSync(dirname(file.dst), { recursive: true });
      lastAttempt = index;
      copyFileSync(file.src, file.dst);
    }
  } catch (error) {
    let rollbackFailed = false;
    for (let index = lastAttempt; index >= 0; index -= 1) {
      const file = files[index];
      try {
        if (file.exists) copyFileSync(join(backupDir, String(index)), file.dst);
        else if (existsSync(file.dst)) unlinkSync(file.dst);
      } catch {
        rollbackFailed = true;
      }
    }
    if (rollbackFailed) throw new Error('Archive update failed and could not restore every file', { cause: error });
    throw error;
  }
}

function buildSafeChildEnv(baseEnv = process.env) {
  return Object.fromEntries(Object.entries(baseEnv).filter(([key]) => !/^ANTIGRAVITY_SIDECAR_/i.test(key)));
}

/**
 * Run the newly installed src/inject.js in a fresh Node subprocess so
 * post-upgrade reinjection never uses stale in-memory require() caches.
 */
function runSubprocessReinject(
  pluginDir = PLUGIN_ROOT_DIR,
  { timeoutMs = 20000, nodeExecPath = process.execPath } = {}
) {
  const rootDir = resolve(String(pluginDir || PLUGIN_ROOT_DIR));
  const injectScript = join(rootDir, 'src', 'inject.js');
  if (!existsSync(injectScript)) {
    return Promise.reject(new Error(`Missing inject script: ${injectScript}`));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      nodeExecPath,
      [injectScript],
      {
        cwd: rootDir,
        env: buildSafeChildEnv(),
        timeout: timeoutMs,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const out = String(stdout || '');
        const errOut = String(stderr || '');
        if (err) {
          const detail = [err.message, errOut.trim(), out.trim()].filter(Boolean).join(' | ');
          const wrapped = new Error(detail || 'Subprocess reinject failed');
          wrapped.code = err.code;
          wrapped.signal = err.signal;
          wrapped.stdout = out;
          wrapped.stderr = errOut;
          rejectPromise(wrapped);
          return;
        }
        resolvePromise({
          ok: true,
          scriptPath: injectScript,
          stdout: out,
          stderr: errOut,
        });
      }
    );
  });
}

const RELEASE_TAG = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const UPDATE_NOT_APPLIED = Object.freeze({
  ok: false, filesUpdated: false, reinjectOk: null, reinjectError: '', needsRestart: false,
});

const NON_BACKEND_EXEMPT_EXACT = new Set([
  'src/ui-runtime.js',
  'src/style.css',
  'src/usage-core.js',
  'src/effort-core.js',
  'src/i18n-core.js',
  'src/ripple-core.js',
  'src/mascot-core.js',
  'sidecars/studio/index.html',
]);

function requiresBackendRestart(file) {
  const norm = String(file || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return false;
  const lower = norm.toLowerCase();
  if (NON_BACKEND_EXEMPT_EXACT.has(lower)) return false;
  if (/^(?:locales|skills|docs|\.github)\//i.test(norm)) return false;
  if (/^(?:readme|changelog|license)(?:\.[^/]+)?$/i.test(norm)) return false;
  if (/\.(?:md|txt|css|html|svg|png|jpg|jpeg|webp|ico|woff2?|ttf)$/i.test(lower)) return false;
  return true;
}

function isManifestRuntimeChanged(relPath, srcPath, dstPath) {
  const norm = String(relPath || '').trim().replace(/\\/g, '/').toLowerCase();
  if (norm !== 'plugin.json' && norm !== 'package.json') return true;
  try {
    const nextJson = cdp.parseJsonText(readFileSync(srcPath, 'utf8'));
    const prevJson = cdp.parseJsonText(readFileSync(dstPath, 'utf8'));
    if (!nextJson || typeof nextJson !== 'object' || !prevJson || typeof prevJson !== 'object') return true;
    if (norm === 'plugin.json') {
      const stripVersion = (obj) => {
        const copy = { ...obj };
        delete copy.version;
        return JSON.stringify(copy);
      };
      return stripVersion(nextJson) !== stripVersion(prevJson);
    }
    const runtimeKeys = ['main', 'bin', 'type', 'exports', 'imports', 'scripts', 'dependencies', 'optionalDependencies', 'peerDependencies', 'engines'];
    for (const k of runtimeKeys) {
      if (JSON.stringify(nextJson[k] ?? null) !== JSON.stringify(prevJson[k] ?? null)) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

async function activateUpdate(reinjectFn, filesUpdated, backendChanged) {
  try {
    const result = await reinjectFn();
    if (result?.ok === false || (typeof result?.code === 'number' && result.code !== 0)) {
      throw new Error(result.error || result.stderr || `Reinjection failed (code ${result.code ?? 'unknown'})`);
    }
    return {
      filesUpdated,
      reinjectOk: true,
      reinjectError: backendChanged ? 'Restart Antigravity to load the updated plugin backend.' : '',
      needsRestart: backendChanged,
    };
  } catch (err) {
    return { filesUpdated, reinjectOk: false, reinjectError: err?.message || String(err), needsRestart: true };
  }
}

async function performArchiveSelfUpdate({
  pluginDir,
  pluginDataDir,
  targetTag = '',
  fetchFn = typeof fetch === 'function' ? fetch : null,
  execFn = execFileSync,
  reinjectFn = () => runSubprocessReinject(pluginDir),
  timeoutMs = 30000,
} = {}) {
  if (!isValidStudioPluginDir(pluginDir)) {
    return { ...UPDATE_NOT_APPLIED, reason: 'not_git_repo', releaseUrl: LATEST_RELEASE_WEB_URL };
  }
  if (!fetchFn) {
    return { ...UPDATE_NOT_APPLIED, reason: 'fetch_unavailable', releaseUrl: LATEST_RELEASE_WEB_URL };
  }

  let cleanTag = String(targetTag || '').trim();
  if (!cleanTag) {
    const chk = await checkStudioUpdate({ fetchFn, pluginDir, execFn, forceRefresh: true });
    if (!chk.ok || !chk.latestTag) {
      return {
        ...UPDATE_NOT_APPLIED,
        reason: 'update_check_failed',
        error: chk?.error || 'Could not resolve latest release tag',
        releaseUrl: LATEST_RELEASE_WEB_URL,
      };
    }
    cleanTag = chk.latestTag;
  }
  if (!RELEASE_TAG.test(cleanTag)) {
    return { ...UPDATE_NOT_APPLIED, reason: 'invalid_tag', error: `Invalid release tag: ${cleanTag}`, releaseUrl: LATEST_RELEASE_WEB_URL };
  }

  const normalizedTag = cleanTag.startsWith('v') ? cleanTag : `v${cleanTag}`;
  const tarUrl = `https://github.com/eosglyph/agy-claude-studio/archive/refs/tags/${encodeURIComponent(normalizedTag)}.tar.gz`;
  const tmpRoot = mkdtempSync(join(tmpdir(), 'agy-cs-upd-'));
  const archivePath = join(tmpRoot, 'release.tar.gz');
  const extractDir = join(tmpRoot, 'extracted');

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let buf = null;
    try {
      const res = await fetchFn(tarUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': `agy-claude-studio/${cdp.PLUGIN_VERSION}` },
        signal: ctrl.signal,
      });
      if (!res.ok) {
        return {
          ...UPDATE_NOT_APPLIED,
          reason: 'archive_download_failed',
          error: `HTTP ${res.status}`,
          releaseUrl: LATEST_RELEASE_WEB_URL,
        };
      }
      buf = Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }

    if (!buf || buf.length < 100) {
      return {
        ...UPDATE_NOT_APPLIED,
        reason: 'archive_download_failed',
        error: 'Downloaded archive is empty',
        releaseUrl: LATEST_RELEASE_WEB_URL,
      };
    }

    writeFileSync(archivePath, buf);
    mkdirSync(extractDir, { recursive: true });
    execFn('tar', ['-xzf', archivePath, '-C', extractDir], { env: buildSafeChildEnv(), encoding: 'utf8', timeout: timeoutMs });

    const sourceRoot = findExtractedStudioRoot(extractDir);
    if (!sourceRoot) {
      return {
        ...UPDATE_NOT_APPLIED,
        reason: 'archive_invalid',
        error: 'Release archive missing valid plugin.json',
        releaseUrl: LATEST_RELEASE_WEB_URL,
      };
    }

    const { installRoot, isProtected } = getUpdatePathGuard(pluginDir, pluginDataDir);
    const files = getArchiveCopyPlan(sourceRoot, installRoot, isProtected);
    const backendChanged = files.some(({ src, dst, exists }) => {
      const rel = relative(installRoot, dst);
      if (!requiresBackendRestart(rel)) return false;
      if (!exists) return true;
      if (readFileSync(src).equals(readFileSync(dst))) return false;
      return isManifestRuntimeChanged(rel, src, dst);
    });
    applyArchiveCopyPlan(files, join(tmpRoot, 'backup'));

    try {
      lifecycle.cleanupLegacyFlatRootFiles(installRoot);
    } catch {}

    let nextVersion = normalizedTag.replace(/^v/i, '');
    try {
      const pkg = cdp.parseJsonText(readFileSync(join(pluginDir, 'package.json'), 'utf8'));
      if (pkg?.version) nextVersion = String(pkg.version);
    } catch {}

    updateCheckCache = { at: 0, value: null };

    return {
      ok: true,
      ...(await activateUpdate(reinjectFn, true, backendChanged)),
      mode: 'archive',
      updated: true,
      version: nextVersion,
      tag: normalizedTag,
    };
  } catch (err) {
    return {
      ...UPDATE_NOT_APPLIED,
      reason: 'archive_update_failed',
      error: err?.message || String(err),
      releaseUrl: LATEST_RELEASE_WEB_URL,
    };
  } finally {
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }
}

async function performStudioSelfUpdate({
  pluginDir = PLUGIN_ROOT_DIR,
  pluginDataDir = cdp.PLUGIN_DATA_DIR,
  execFn = execFileSync,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  targetTag = '',
  allowArchive = true,
  reinjectFn = () => runSubprocessReinject(pluginDir),
} = {}) {
  const gitState = inspectGitRepoState(pluginDir, execFn);
  if (!gitState.isGitRepo) {
    if (allowArchive && isValidStudioPluginDir(pluginDir)) {
      return performArchiveSelfUpdate({
        pluginDir,
        pluginDataDir,
        targetTag,
        fetchFn,
        execFn,
        reinjectFn,
      });
    }
    return {
      ...UPDATE_NOT_APPLIED,
      reason: 'not_git_repo',
      releaseUrl: LATEST_RELEASE_WEB_URL,
    };
  }
  if (!gitState.gitClean) {
    return {
      ...UPDATE_NOT_APPLIED,
      reason: 'dirty_worktree',
      branch: gitState.branch,
      releaseUrl: LATEST_RELEASE_WEB_URL,
    };
  }
  try {
    const options = { cwd: pluginDir, env: buildSafeChildEnv(), encoding: 'utf8', timeout: 25000 };
    const requested = String(targetTag || '').trim();
    if (requested && !RELEASE_TAG.test(requested)) {
      return { ...UPDATE_NOT_APPLIED, reason: 'invalid_tag', error: `Invalid release tag: ${requested}` };
    }
    const tag = requested && (requested.startsWith('v') ? requested : `v${requested}`);
    const ref = tag ? `refs/tags/${tag}` : '@{upstream}';
    if (tag) execFn('git', ['fetch', 'origin', `${ref}:${ref}`], options);
    else execFn('git', ['fetch', '--tags', 'origin'], options);
    const target = String(execFn('git', ['rev-parse', '--verify', `${ref}^{commit}`], options)).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(target)) throw new Error(`Invalid commit for ${ref}`);
    if (tag) {
      try {
        execFn('git', ['merge-base', '--is-ancestor', 'HEAD', target], options);
      } catch (err) {
        if (err.status !== 1) throw err;
        return { ...UPDATE_NOT_APPLIED, reason: 'not_fast_forward', error: `Cannot fast-forward HEAD to ${tag}` };
      }
    }
    const { installRoot, isProtected } = getUpdatePathGuard(pluginDir, pluginDataDir);
    const diff = execFn('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD', target, '--'], options);
    const changes = String(diff).split('\0').filter(Boolean);
    if (changes.some((file) => isProtected(resolve(installRoot, file), true))) {
      return { ...UPDATE_NOT_APPLIED, reason: 'protected_data_path', releaseUrl: LATEST_RELEASE_WEB_URL };
    }
    const pullOut = String(execFn('git', ['merge', '--ff-only', '--no-overwrite-ignore', target], options)).trim();
    const updated = !/already up[ -]to[ -]date/i.test(pullOut);
    let nextVersion = cdp.PLUGIN_VERSION;
    try {
      const pkg = cdp.parseJsonText(readFileSync(join(pluginDir, 'package.json'), 'utf8'));
      if (pkg?.version) nextVersion = String(pkg.version);
    } catch {}
    updateCheckCache = { at: 0, value: null };
    return {
      ok: true,
      ...(await activateUpdate(reinjectFn, updated, updated && changes.some(requiresBackendRestart))),
      mode: 'git',
      tag,
      updated,
      output: pullOut,
      version: nextVersion,
      branch: gitState.branch,
    };
  } catch (err) {
    return {
      ...UPDATE_NOT_APPLIED,
      reason: 'git_pull_failed',
      error: err?.message || String(err),
      releaseUrl: LATEST_RELEASE_WEB_URL,
    };
  }
}

async function syncPeriodicElementsApi({
  fetchFn = typeof fetch === 'function' ? fetch : null,
  pluginDataDir = cdp.PLUGIN_DATA_DIR || cdp.STATE_DIR,
  reinjectFn = () => injectOnce({ log: () => {} }),
} = {}) {
  try {
    const syncRes = await periodicSync.syncAndSavePeriodicElements({
      pluginDataDir,
      fetchFn,
      timeoutMs: 25000,
    });
    try {
      await reinjectFn();
    } catch {}
    return {
      ok: true,
      syncedAt: syncRes.syncedAt,
      totalElements: syncRes.totalElements,
      symbols: syncRes.symbols,
      newSymbols: syncRes.newSymbols,
      updatedSymbols: syncRes.updatedSymbols,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'periodic_sync_failed',
    };
  }
}

async function syncI18nCompatWhitelist({
  fetchFn = typeof fetch === 'function' ? fetch : null,
  pluginDataDir = cdp.PLUGIN_DATA_DIR,
  reinjectFn = () => injectOnce({ log: () => {} }),
} = {}) {
  try {
    const syncRes = await cdp.syncRemoteI18nCompat({ fetchFn, pluginDataDir });
    try {
      await reinjectFn();
    } catch {}
    return {
      ok: true,
      ...syncRes,
    };
  } catch (err) {
    if (err?.status === 404) {
      const local = cdp.readI18nCompatData(pluginDataDir);
      return {
        ok: true,
        fallbackToBundled: true,
        status: 404,
        version: local.version,
        updatedAt: local.updatedAt,
        pluginCount: local.plugins.length,
        selectorCount: local.selectors.length,
      };
    }
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'timeout' : err?.message || 'sync failed',
    };
  }
}

async function syncI18nPackApi({
  lang,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  pluginDataDir = cdp.PLUGIN_DATA_DIR || cdp.STATE_DIR,
  reinjectFn = () => injectOnce({ log: () => {} }),
} = {}) {
  const cfg = cdp.readConfig();
  const targetLang = lang || cfg.language || 'zh-CN';
  const norm = i18nSync.normalizePackLang(targetLang);
  if (!norm) {
    return {
      ok: true,
      skippedNative: true,
      lang: 'en',
    };
  }
  try {
    const syncRes = await i18nSync.syncLocalePack({
      lang: norm,
      pluginDataDir,
      fetchFn,
      userAgent: `agy-claude-studio/${cdp.PLUGIN_VERSION}`,
    });
    remoteLocaleManifestCache.recordSuccess(syncRes.remoteManifest);
    try {
      await reinjectFn();
    } catch {}
    return {
      ok: true,
      ...syncRes,
    };
  } catch (err) {
    if (err?.status === 404) {
      const local = i18nSync.getLocalePackStatus(norm, pluginDataDir);
      return {
        ok: true,
        fallbackToBundled: true,
        status: 404,
        ...local,
      };
    }
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'timeout' : err?.message || 'i18n_pack_sync_failed',
    };
  }
}

async function resetI18nPackApi({
  lang,
  pluginDataDir = cdp.PLUGIN_DATA_DIR || cdp.STATE_DIR,
  reinjectFn = () => injectOnce({ log: () => {} }),
} = {}) {
  const cfg = cdp.readConfig();
  const targetLang = lang || cfg.language || 'zh-CN';
  const norm = i18nSync.normalizePackLang(targetLang);
  const res = i18nSync.resetLocalePack({ lang: targetLang, pluginDataDir });
  let switchedToLang = null;
  if (norm && !i18nSync.isBundledLang(norm) && cfg.language === norm) {
    if (updateConfigSetting('language', 'zh-CN')) {
      switchedToLang = 'zh-CN';
    }
  }
  try {
    await reinjectFn();
  } catch {}
  const nextCfg = cdp.readConfig();
  return {
    ok: Boolean(res.ok),
    removed: res.removed || [],
    switchedToLang,
    status: i18nSync.getLocalePackStatus(nextCfg.language, pluginDataDir),
  };
}

function resolveNotifyDir() {
  return notifyCore.resolveNotifyDataDir(process.env, cdp.PLUGIN_DATA_DIR || null);
}

function resolveAiTranslateDir() {
  return aiTranslateCore.resolveAiTranslateDataDir(process.env, cdp.PLUGIN_DATA_DIR || null);
}

function resolveScriptsDir() {
  return scriptsCore.resolveScriptsDataDir(process.env, cdp.PLUGIN_DATA_DIR || null);
}

function ensureDefaultStarterScripts(dataDir, pluginRootDir = PLUGIN_ROOT_DIR) {
  const filePath = scriptsCore.getScriptsFilePath(dataDir);
  if (existsSync(filePath)) return;
  const changelogScript = join(pluginRootDir, 'scripts', 'fetch-agy-changelog.mjs');
  if (!existsSync(changelogScript)) return;
  try {
    scriptsCore.writeScriptsConfig(dataDir, [
      {
        id: 'agy_changelog_ver',
        name: 'Antigravity 更新日志 (ver)',
        command: 'node',
        scriptPath: changelogScript,
        args: [],
        cwd: pluginRootDir,
        timeoutSec: 45,
      },
    ]);
  } catch {}
}

function getScriptsApi({ dataDir = resolveScriptsDir(), pluginRootDir = PLUGIN_ROOT_DIR, seedDefaults = true } = {}) {
  if (seedDefaults) ensureDefaultStarterScripts(dataDir, pluginRootDir);
  const scripts = scriptsCore.readScriptsConfig(dataDir);
  return { ok: true, scripts };
}

function upsertScriptApi(data, { dataDir = resolveScriptsDir() } = {}) {
  const payload = data && typeof data === 'object' && data.script ? data.script : data;
  return scriptsCore.upsertCustomScript(dataDir, payload);
}

function deleteScriptApi(data, { dataDir = resolveScriptsDir() } = {}) {
  const id = data && typeof data === 'object' ? data.id : data;
  return scriptsCore.deleteCustomScript(dataDir, id);
}

async function runScriptApi(data, { dataDir = resolveScriptsDir() } = {}) {
  const id = data && typeof data === 'object' ? data.id : data;
  return scriptsCore.runCustomScript(dataDir, id);
}

async function callConversationService(method, body, { env = process.env, fetchFn = typeof fetch === 'function' ? fetch : null, timeoutMs = 4000 } = {}) {
  const addr = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!addr || !csrf || typeof fetchFn !== 'function') {
    return { ok: false, reason: 'no_ls_env' };
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(`http://${addr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(body || {}),
      signal: ctrl?.signal,
    });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const json = await res.json();
    return { ok: true, data: json };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : err?.message || 'fetch_failed' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function getLiveTasksCdpFallback() {
  const ports = cdp.readActivePorts();
  for (const port of ports) {
    let pages = [];
    try {
      pages = await cdp.listPages(port);
    } catch {
      continue;
    }
    for (const p of pages) {
      if (!p?.webSocketDebuggerUrl || !cdp.isAntigravityPageTarget(p)) continue;
      let sess = null;
      try {
        sess = await cdp.CdpSession.connect(p.webSocketDebuggerUrl);
        const snap = await sess.evaluate(
          `(() => {
            const title = (document.title || '').replace(/\\s*-\\s*Antigravity$/i, '').trim() || 'Antigravity';
            const stopBtn = document.querySelector('.surface-composer-card button[aria-label*="取消"], .surface-composer-card button[aria-label*="Cancel"], .surface-composer-card button[aria-label*="Stop"]');
            const isRunning = Boolean(stopBtn && stopBtn.offsetParent !== null);
            const rows = Array.from(document.querySelectorAll('[data-testid="conversation-row-sidebar"]')).slice(0, 5).map((r, i) => {
              const txt = (r.textContent || '').trim().split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);
              const spinning = Boolean(r.querySelector('.animate-spin, [data-running="true"], svg.animate-spin'));
              return {
                id: 'dom_' + i,
                title: txt[0] || 'Conversation',
                runState: spinning ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE',
                updateTime: null,
                subagentCount: 0,
              };
            });
            const running = rows.filter(r => r.runState === 'RUN_STATE_RUNNING');
            if (isRunning && !running.length) {
              running.push({ id: 'active_window', title, runState: 'RUN_STATE_RUNNING', updateTime: new Date().toISOString(), subagentCount: 0 });
            }
            const recent = rows.filter(r => r.runState !== 'RUN_STATE_RUNNING').slice(0, 3);
            return { ok: true, available: true, source: 'cdp', running, recent, checkedAt: new Date().toISOString() };
          })()`,
          false
        );
        if (snap && snap.ok) return snap;
      } catch {
        // try next target
      } finally {
        sess?.close();
      }
    }
  }
  return { ok: true, available: false, source: 'none', running: [], recent: [], checkedAt: new Date().toISOString() };
}

async function callLanguageServer(method, body, { env = process.env, fetchFn = typeof fetch === 'function' ? fetch : null, timeoutMs = 4000 } = {}) {
  const addr = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!addr || !csrf || typeof fetchFn !== 'function') {
    return { ok: false, reason: 'no_ls_env' };
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(`http://${addr}/exa.language_server_pb.LanguageServerService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(body || {}),
      signal: ctrl?.signal,
    });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const json = await res.json();
    return { ok: true, data: json };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : err?.message || 'fetch_failed' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function extractShortBaseName(rawUri) {
  if (!rawUri || typeof rawUri !== 'string') return '';
  let clean = rawUri.trim();
  try {
    clean = decodeURIComponent(clean);
  } catch {}
  clean = clean.replace(/^file:\/+/i, '').replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function parseJsonSafe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const BOOKKEEPING_TOOLS = new Set(['update_steps', 'update_focus']);
const IGNORED_ACTIVITY_STEP_TYPES = new Set([
  'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE',
  'CORTEX_STEP_TYPE_CHECKPOINT',
  'CORTEX_STEP_TYPE_CONVERSATION_HISTORY',
  'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
  'CORTEX_STEP_TYPE_KNOWLEDGE_ARTIFACTS',
  'CORTEX_STEP_TYPE_USER_INPUT',
]);

function extractLiveTextSnippet(rawText, { preferTail = false, maxLen = 72 } = {}) {
  if (!rawText || typeof rawText !== 'string') return '';
  const cleanLine = (line) =>
    String(line || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^[#>*\-\d.\s]+/, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const lines = rawText
    .split(/\r?\n/)
    .map(cleanLine)
    .filter((l) => l.length > 0);
  if (!lines.length) return '';
  const picked = preferTail ? lines[lines.length - 1] : lines[0];
  return picked.slice(0, maxLen);
}

function extractSingleStepActivity(step) {
  if (!step || typeof step !== 'object') return null;
  const type = String(step.type || '').toUpperCase();
  const status = String(step.status || '').toUpperCase();
  const waiting = status === 'CORTEX_STEP_STATUS_WAITING';
  const toolCall = step.metadata?.toolCall || step.generic?.toolCall || null;
  const toolName = String(toolCall?.name || '').trim().toLowerCase();
  const toolArgs = parseJsonSafe(toolCall?.argumentsJson) || {};
  const toolSummary = String(
    step.metadata?.toolSummary || step.runCommand?.toolSummary || toolArgs.toolSummary || ''
  ).trim();
  const startedAt = step.metadata?.createdAt || null;
  const isIgnored = IGNORED_ACTIVITY_STEP_TYPES.has(type) || BOOKKEEPING_TOOLS.has(toolName);

  let kind = 'running';
  let detail = toolSummary;
  let isToolStep = false;

  if (waiting) {
    kind = 'waiting';
  } else if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
    const pr = step.plannerResponse || {};
    const respText = String(pr.modifiedResponse || pr.response || '').trim();
    const thinkText = String(pr.thinking || '').trim();
    const hasResp = Boolean(respText);
    const hasThink = Boolean(thinkText);
    if (hasResp) {
      kind = 'responding';
      detail = extractLiveTextSnippet(respText, { preferTail: false });
    } else if (hasThink) {
      kind = 'thinking';
      detail = extractLiveTextSnippet(thinkText, { preferTail: true });
    } else if (status === 'CORTEX_STEP_STATUS_PENDING') {
      kind = 'waiting_ttft';
    } else {
      // Model is actively generating hidden/encrypted thinking or tool-call JSON
      kind = 'thinking';
    }
  } else if (type === 'CORTEX_STEP_TYPE_VIEW_FILE' || toolName === 'read_file' || toolName === 'view_file') {
    kind = 'reading_file';
    isToolStep = true;
    const file = extractShortBaseName(
      step.viewFile?.absolutePathUri || toolArgs.Path || toolArgs.AbsolutePath || ''
    );
    const startLine = Number(toolArgs.StartLine || (step.viewFile?.startLine != null ? Number(step.viewFile.startLine) + 1 : 0));
    const endLine = Number(toolArgs.EndLine || (step.viewFile?.endLine != null ? Number(step.viewFile.endLine) + 1 : 0));
    if (file) {
      detail = startLine > 0 && endLine >= startLine ? `${file}:${startLine}-${endLine}` : file;
    }
  } else if (
    type === 'CORTEX_STEP_TYPE_CODE_ACTION' ||
    toolName === 'edit_file' ||
    toolName === 'write_file' ||
    toolName === 'write_to_file' ||
    toolName === 'replace_file_content' ||
    toolName === 'multi_replace_file_content'
  ) {
    kind = 'editing_file';
    isToolStep = true;
    const file = extractShortBaseName(
      step.codeAction?.actionSpec?.editFile?.path?.absoluteUri ||
        step.codeAction?.actionSpec?.createFile?.path?.absoluteUri ||
        toolArgs.Path ||
        toolArgs.TargetFile ||
        ''
    );
    if (file) detail = file;
  } else if (type === 'CORTEX_STEP_TYPE_COMMAND_STATUS' || toolName === 'command_status') {
    kind = 'waiting_command';
    isToolStep = true;
    if (!detail) {
      const cmdLine = String(step.commandStatus?.commandLine || step.runCommand?.commandLine || toolArgs.CommandId || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cmdLine) detail = cmdLine.slice(0, 44);
    }
  } else if (type === 'CORTEX_STEP_TYPE_RUN_COMMAND' || toolName === 'run_command') {
    kind = 'running_command';
    isToolStep = true;
    if (!detail) {
      const cmdLine = String(step.runCommand?.commandLine || toolArgs.CommandLine || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cmdLine) detail = cmdLine.slice(0, 44);
    }
  } else if (
    type === 'CORTEX_STEP_TYPE_GREP_SEARCH' ||
    type === 'CORTEX_STEP_TYPE_FIND' ||
    type === 'CORTEX_STEP_TYPE_LIST_DIRECTORY' ||
    toolName === 'grep_search' ||
    toolName === 'find_by_name' ||
    toolName === 'list_dir'
  ) {
    kind = 'searching';
    isToolStep = true;
    if (!detail) {
      detail = String(toolArgs.Query || toolArgs.Pattern || extractShortBaseName(toolArgs.SearchPath || toolArgs.DirectoryPath || '') || '').slice(0, 40);
    }
  } else if (type === 'CORTEX_STEP_TYPE_SEARCH_WEB' || toolName === 'search_web' || toolName === 'read_url_content') {
    kind = 'web_search';
    isToolStep = true;
    if (!detail) detail = String(toolArgs.query || toolArgs.Url || '').slice(0, 40);
  } else if (
    type === 'CORTEX_STEP_TYPE_BROWSER_SUBAGENT' ||
    toolName === 'invoke_subagent' ||
    toolName === 'swarm' ||
    toolName === 'browser_subagent'
  ) {
    kind = 'subagent';
    isToolStep = true;
    if (!detail) detail = String(toolArgs.Role || toolArgs.name || toolArgs.TaskName || '').slice(0, 40);
  } else if (type === 'CORTEX_STEP_TYPE_MCP_TOOL' || toolName === 'call_mcp_tool') {
    kind = 'mcp_tool';
    isToolStep = true;
    if (!detail) detail = String(toolArgs.ToolName || toolArgs.ServerName || '').slice(0, 40);
  } else if (toolName === 'ask_question') {
    kind = 'waiting';
    isToolStep = true;
  } else if (toolName) {
    kind = 'tool';
    isToolStep = true;
    if (!detail) detail = toolName;
  }

  return {
    kind,
    detail: String(detail || '').slice(0, 72),
    toolName,
    status,
    waiting,
    startedAt,
    isToolStep,
    isBookkeeping: BOOKKEEPING_TOOLS.has(toolName),
    isIgnored,
  };
}

function classifyLiveStepActivity(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const ACTIVE_STATUSES = new Set([
    'CORTEX_STEP_STATUS_RUNNING',
    'CORTEX_STEP_STATUS_GENERATING',
    'CORTEX_STEP_STATUS_WAITING',
    'CORTEX_STEP_STATUS_PENDING',
  ]);

  const parsed = steps.map((s) => (s ? extractSingleStepActivity(s) : null));
  let targetIdx = -1;
  // 1. Prefer an active meaningful step (skipping bookkeeping / ephemeral / system steps)
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const info = parsed[i];
    if (info && !info.isIgnored && ACTIVE_STATUSES.has(info.status)) {
      targetIdx = i;
      break;
    }
  }
  const findLatestTurnFocus = (beforeIdx) => {
    for (let i = Math.min(beforeIdx, steps.length) - 1; i >= 0; i -= 1) {
      const st = steps[i];
      if (!st) continue;
      const tp = String(st.type || '').toUpperCase();
      if (tp === 'CORTEX_STEP_TYPE_USER_INPUT') break;
      const tc = st.metadata?.toolCall || st.generic?.toolCall || null;
      if (String(tc?.name || '').toLowerCase() === 'update_focus') {
        const args = parseJsonSafe(tc?.argumentsJson) || {};
        const f = String(args.focus || '').trim();
        if (f) return f.slice(0, 72);
      }
    }
    return '';
  };

  const hasCompletedToolInTurn = (beforeIdx) => {
    for (let i = beforeIdx - 1; i >= 0; i -= 1) {
      const tp = String(steps[i]?.type || '').toUpperCase();
      if (tp === 'CORTEX_STEP_TYPE_USER_INPUT') return false;
      const info = parsed[i];
      if (!info || info.isIgnored) continue;
      if (info.isToolStep) return true;
      if (tp === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') return false;
    }
    return false;
  };

  // 2. Otherwise the turn is still running between steps:
  // right after USER_INPUT -> waiting_ttft; after completed tools -> thinking (with active focus if any).
  if (targetIdx < 0) {
    const lastStep = [...steps].reverse().find(Boolean) || null;
    const lastTs = lastStep?.metadata?.completedAt || lastStep?.metadata?.createdAt || null;
    const postTool = hasCompletedToolInTurn(steps.length);
    return {
      kind: postTool ? 'thinking' : 'waiting_ttft',
      detail: postTool ? findLatestTurnFocus(steps.length) : '',
      toolName: '',
      status: 'CORTEX_STEP_STATUS_RUNNING',
      waiting: false,
      startedAt: lastTs,
      batch: null,
    };
  }

  const targetInfo = parsed[targetIdx];
  if (!targetInfo) return null;

  // Enrich active thinking (when hidden thoughts/tool-call JSON produce no visible thinking snippet)
  // with the current turn's live update_focus label instead of leaving stale tool paths.
  if (targetInfo.kind === 'thinking' && !targetInfo.detail) {
    const focusText = findLatestTurnFocus(targetIdx);
    if (focusText) {
      return {
        kind: 'thinking',
        detail: focusText,
        toolName: targetInfo.toolName,
        status: targetInfo.status,
        waiting: false,
        startedAt: targetInfo.startedAt,
        batch: null,
      };
    }
  }

  // Detect parallel tool call batch within the current turn (after the latest PLANNER_RESPONSE)
  let batch = null;
  let combinedDetail = targetInfo.detail;
  if (targetInfo.isToolStep) {
    let lastPlannerIdx = -1;
    let plannedToolCount = 0;
    for (let i = targetIdx - 1; i >= 0; i -= 1) {
      const st = steps[i];
      if (!st) continue;
      const tp = String(st.type || '').toUpperCase();
      if (tp === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
        lastPlannerIdx = i;
        const pTools = Array.isArray(st.plannerResponse?.toolCalls) ? st.plannerResponse.toolCalls : [];
        const nonBook = pTools.filter((tc) => !BOOKKEEPING_TOOLS.has(String(tc?.name || '').toLowerCase()));
        plannedToolCount = nonBook.length;
        break;
      }
      if (tp === 'CORTEX_STEP_TYPE_USER_INPUT') break;
    }

    const turnItems = [];
    for (let i = lastPlannerIdx + 1; i < steps.length; i += 1) {
      const info = extractSingleStepActivity(steps[i]);
      if (info && info.isToolStep && !info.isBookkeeping) {
        turnItems.push(info);
      }
    }

    const sameKindItems = turnItems.filter((it) => it.kind === targetInfo.kind);
    const batchItems = sameKindItems.length >= 2 ? sameKindItems : turnItems;
    const total = Math.max(batchItems.length, sameKindItems.length >= 2 ? sameKindItems.length : plannedToolCount);
    if (total >= 2) {
      const done = batchItems.filter((it) => it.status === 'CORTEX_STEP_STATUS_DONE').length;
      batch = { done: Math.min(done, total), total };
      const uniqDetails = [];
      for (const it of batchItems) {
        if (it.detail && !uniqDetails.includes(it.detail)) uniqDetails.push(it.detail);
      }
      if (uniqDetails.length > 0) {
        combinedDetail = uniqDetails.slice(0, 2).join(', ');
      }
    }
  }

  return {
    kind: targetInfo.kind,
    detail: String(combinedDetail || '').slice(0, 72),
    toolName: targetInfo.toolName,
    status: targetInfo.status,
    waiting: targetInfo.waiting,
    startedAt: targetInfo.startedAt,
    batch,
  };
}

function normalizeChildSubagent(conv, trajSummary) {
  const meta = trajSummary?.trajectoryMetadata || {};
  const spec = meta.subagentSpec || {};
  const scriptName = String(meta.agentScript?.name || '').trim();
  const typeName = String(spec.typeName || '').toLowerCase();
  const rawRole = String(spec.role || '').trim();
  const isSwarm = typeName === 'worker' || /^swarm\s+worker/i.test(rawRole) || /^@/.test(String(conv?.annotations?.title || ''));

  let title = '';
  if (isSwarm) {
    const swarmName = scriptName || rawRole.replace(/^Swarm Worker\s*\((.+)\)$/i, '$1').trim() || String(conv?.annotations?.title || '').trim();
    title = swarmName ? (swarmName.startsWith('@') ? swarmName : `@${swarmName}`) : 'Swarm Worker';
  } else {
    title =
      rawRole ||
      String(conv?.annotations?.title || '').trim() ||
      String(trajSummary?.summary || '').trim() ||
      scriptName ||
      'Subagent';
  }

  const runState = String(conv?.state?.runState || '').toUpperCase();
  const sumStatus = String(trajSummary?.status || '').toUpperCase();
  const term = String(trajSummary?.latestExecutorTerminationReason || '').toUpperCase();

  let state = 'done';
  if (runState === 'RUN_STATE_RUNNING' || sumStatus.includes('RUNNING')) {
    state = 'running';
  } else if (runState === 'RUN_STATE_CANCELLING' || sumStatus.includes('CANCELLING')) {
    state = 'cancelling';
  } else if (term.includes('CANCELED') || term.includes('TERMINAL_CUSTOM_HOOK') || sumStatus.includes('CANCELLED')) {
    state = 'stopped';
  } else if (term.includes('ERROR') || sumStatus.includes('ERROR')) {
    state = 'error';
  }

  return {
    id: String(conv?.id || ''),
    title,
    kind: isSwarm ? 'swarm' : 'subagent',
    state,
    runState: runState || 'RUN_STATE_IDLE',
    stepCount: Number(trajSummary?.stepCount || 0),
    createdAt: String(conv?.metadata?.createTime || meta.createdAt || trajSummary?.createdTime || ''),
  };
}

function isSummaryStatusRunning(status) {
  if (status === 2) return true;
  const s = String(status || '').toUpperCase();
  return s.includes('RUNNING') || s.includes('CANCELLING');
}

function normalizeSummaryRunState(status) {
  const s = String(status || '').toUpperCase();
  if (s.includes('CANCELLING')) return 'RUN_STATE_CANCELLING';
  if (status === 2 || s.includes('RUNNING')) return 'RUN_STATE_RUNNING';
  return 'RUN_STATE_IDLE';
}

function parseTimestampMs(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof raw === 'object' && raw.seconds != null) {
    const sec = Number(raw.seconds);
    return Number.isFinite(sec) ? sec * 1000 : 0;
  }
  return 0;
}

function mergeSideQuestionItems(cdpItems, activeConvoId, summaries) {
  const byKey = new Map();
  const list = [];
  const parentSummary = activeConvoId && summaries && typeof summaries === 'object' ? summaries[activeConvoId] : null;
  const sqTitles =
    parentSummary?.annotations?.sideQuestionTitles && typeof parentSummary.annotations.sideQuestionTitles === 'object'
      ? parentSummary.annotations.sideQuestionTitles
      : {};
  const persistedIds = Array.isArray(parentSummary?.annotations?.sideQuestionCascadeIds)
    ? parentSummary.annotations.sideQuestionCascadeIds
    : [];

  const upsert = (raw) => {
    const cascadeId = String(raw?.cascadeId || '').trim();
    const tabId =
      String(raw?.tabId || '').trim() ||
      (cascadeId ? `side_question__${cascadeId}` : 'side_question__draft');
    const sqSum = cascadeId && summaries ? summaries[cascadeId] : null;
    const question =
      String(raw?.question || '').trim() ||
      (cascadeId ? String(sqTitles[cascadeId] || '').trim() : '') ||
      String(sqSum?.annotations?.title || sqSum?.summary || '').trim();
    const key = cascadeId ? `c:${cascadeId}` : `t:${tabId}:${question.slice(0, 48)}`;
    const isOpenTab = Boolean(raw?.isOpenTab);
    const isRunning = Boolean(raw?.isRunning) || isSummaryStatusRunning(sqSum?.status);
    const stepCount = Math.max(Number(raw?.stepCount || 0) || 0, Number(sqSum?.stepCount || 0) || 0);
    const startTimestamp = Math.max(
      Number(raw?.startTimestamp || 0) || 0,
      parseTimestampMs(sqSum?.lastModifiedTime),
      parseTimestampMs(sqSum?.createdTime)
    );

    const existing = byKey.get(key);
    if (existing) {
      if (!existing.question && question) existing.question = question;
      if (!existing.tabId && tabId) existing.tabId = tabId;
      if (isOpenTab) {
        existing.isOpenTab = true;
        existing.minimized = false;
      }
      if (isRunning) existing.isRunning = true;
      if (stepCount > existing.stepCount) existing.stepCount = stepCount;
      if (startTimestamp > existing.startTimestamp) existing.startTimestamp = startTimestamp;
      if (existing.index === null && Number.isInteger(raw?.index)) existing.index = raw.index;
      return;
    }

    const entry = {
      id: cascadeId || tabId || `sq_${list.length}`,
      cascadeId,
      tabId,
      question,
      mode: String(raw?.mode || 'btw'),
      minimized: isOpenTab ? false : raw?.minimized !== false,
      isOpenTab,
      isRunning,
      stepCount,
      index: Number.isInteger(raw?.index) ? raw.index : null,
      startTimestamp,
    };
    byKey.set(key, entry);
    list.push(entry);
  };

  if (Array.isArray(cdpItems)) {
    for (const item of cdpItems) upsert(item);
  }
  for (const sqId of persistedIds) {
    const cleanId = String(sqId || '').trim();
    if (!cleanId) continue;
    upsert({
      cascadeId: cleanId,
      tabId: `side_question__${cleanId}`,
      question: String(sqTitles[cleanId] || '').trim(),
      minimized: true,
    });
  }
  for (const [sqId, title] of Object.entries(sqTitles)) {
    const cleanId = String(sqId || '').trim();
    if (!cleanId) continue;
    upsert({
      cascadeId: cleanId,
      tabId: `side_question__${cleanId}`,
      question: String(title || '').trim(),
      minimized: true,
    });
  }

  list.sort((a, b) => {
    if (Boolean(b.isRunning) !== Boolean(a.isRunning)) return b.isRunning ? 1 : -1;
    if (Boolean(b.isOpenTab) !== Boolean(a.isOpenTab)) return b.isOpenTab ? 1 : -1;
    return (b.startTimestamp || 0) - (a.startTimestamp || 0);
  });
  return list;
}

async function getLiveTasksApi({
  env = process.env,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  allowCdpFallback = true,
  conversationId = '',
  unbound = false,
} = {}) {
  const reqConvoId = String(conversationId || '').trim();
  const isUnbound = Boolean(unbound);
  const sideQPromise =
    allowCdpFallback && !isUnbound
      ? queryHostSideQuestions(reqConvoId).catch(() => ({ ok: false, conversationId: reqConvoId, items: [] }))
      : Promise.resolve({ ok: false, conversationId: '', items: [] });
  const sumPromise = callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 2500 }).catch(() => ({
    ok: false,
  }));

  const listRes = await callConversationService(
    'ListConversations',
    { pageSize: 30, includeArchived: false },
    { env, fetchFn }
  );
  if (!listRes.ok) {
    if (allowCdpFallback) {
      const [fallback, sideQ, sumRes] = await Promise.all([getLiveTasksCdpFallback(), sideQPromise, sumPromise]);
      const summaries =
        sumRes?.ok && sumRes.data?.trajectorySummaries && typeof sumRes.data.trajectorySummaries === 'object'
          ? sumRes.data.trajectorySummaries
          : {};
      const sideQMatchesReq = !isUnbound && (!reqConvoId || !sideQ?.conversationId || sideQ.conversationId === reqConvoId);
      const activeConvoId = isUnbound ? '' : reqConvoId || sideQ?.conversationId || '';
      return {
        ...fallback,
        sideQuestionConvoId: activeConvoId,
        sideQuestions: isUnbound ? [] : mergeSideQuestionItems(sideQMatchesReq ? sideQ?.items : [], activeConvoId, summaries),
      };
    }
    return {
      ok: true,
      available: false,
      source: 'none',
      reason: listRes.reason || 'unavailable',
      running: [],
      recent: [],
      sideQuestionConvoId: reqConvoId || '',
      sideQuestions: [],
      checkedAt: new Date().toISOString(),
    };
  }

  const convos = Array.isArray(listRes.data?.conversations) ? listRes.data.conversations : [];
  const normalizeConvo = (c) => ({
    id: String(c?.id || ''),
    title: String(c?.annotations?.title || c?.state?.summary || 'Untitled Conversation').trim(),
    runState: String(c?.state?.runState || 'RUN_STATE_IDLE'),
    updateTime: c?.state?.updateTime || c?.metadata?.createTime || null,
    createTime: c?.metadata?.createTime || null,
    pinned: Boolean(c?.annotations?.pinned),
    isSideQuestion: false,
    parentConversationId: '',
    parentTitle: '',
    subagentCount: 0,
    activeSubagentCount: 0,
    subagents: [],
    stepCount: 0,
    activity: null,
  });

  const normalized = convos.map(normalizeConvo);
  const running = normalized.filter(
    (c) => c.runState === 'RUN_STATE_RUNNING' || c.runState === 'RUN_STATE_CANCELLING'
  );
  const idleNormalized = normalized.filter(
    (c) => c.runState !== 'RUN_STATE_RUNNING' && c.runState !== 'RUN_STATE_CANCELLING'
  );

  const [sumRes, sideQ] = await Promise.all([sumPromise, sideQPromise]);
  const summaries =
    sumRes?.ok && sumRes.data?.trajectorySummaries && typeof sumRes.data.trajectorySummaries === 'object'
      ? sumRes.data.trajectorySummaries
      : {};

  // Ensure the active conversation is prioritized in recent (and recovered from summaries if outside ListConversations pageSize)
  let recent = idleNormalized.slice(0, 3);
  if (!isUnbound && reqConvoId && !running.some((c) => c.id === reqConvoId)) {
    let activeIdle = idleNormalized.find((c) => c.id === reqConvoId) || null;
    if (!activeIdle) {
      const reqSum = summaries[reqConvoId];
      if (reqSum && typeof reqSum === 'object') {
        const sumItem = {
          id: reqConvoId,
          title: String(reqSum?.annotations?.title || reqSum?.summary || 'Untitled Conversation').trim(),
          runState: normalizeSummaryRunState(reqSum.status),
          updateTime: reqSum?.lastModifiedTime || reqSum?.createdTime || null,
          createTime: reqSum?.createdTime || null,
          pinned: false,
          isSideQuestion: false,
          parentConversationId: '',
          parentTitle: '',
          subagentCount: 0,
          activeSubagentCount: 0,
          subagents: [],
          stepCount: Number(reqSum?.stepCount || 0),
          activity: null,
        };
        if (isSummaryStatusRunning(reqSum.status)) {
          running.unshift(sumItem);
        } else {
          activeIdle = sumItem;
        }
      }
    }
    if (activeIdle) {
      recent = [activeIdle, ...idleNormalized.filter((c) => c.id !== reqConvoId)].slice(0, 3);
    }
  }

  // Discover any active/running side-question (ephemeral /btw) sessions so they are counted in Live Tasks too
  const runningIds = new Set(running.map((c) => c.id));
  const seenRunningSq = new Set();
  for (const [parentId, parentSum] of Object.entries(summaries)) {
    const sqIds = Array.isArray(parentSum?.annotations?.sideQuestionCascadeIds)
      ? parentSum.annotations.sideQuestionCascadeIds
      : [];
    const sqTitles =
      parentSum?.annotations?.sideQuestionTitles && typeof parentSum.annotations.sideQuestionTitles === 'object'
        ? parentSum.annotations.sideQuestionTitles
        : {};
    const allSqIds = new Set([...sqIds, ...Object.keys(sqTitles)]);
    const parentTitle = String(parentSum?.annotations?.title || parentSum?.summary || '').trim();
    for (const rawSqId of allSqIds) {
      const sqId = String(rawSqId || '').trim();
      if (!sqId || runningIds.has(sqId) || seenRunningSq.has(sqId)) continue;
      const sqSum = summaries[sqId];
      if (!sqSum || !isSummaryStatusRunning(sqSum.status)) continue;
      seenRunningSq.add(sqId);
      runningIds.add(sqId);
      running.push({
        id: sqId,
        title: String(sqTitles[sqId] || sqSum?.annotations?.title || sqSum?.summary || 'Side Question').trim(),
        runState: normalizeSummaryRunState(sqSum.status),
        updateTime: sqSum?.lastModifiedTime || sqSum?.createdTime || null,
        createTime: sqSum?.createdTime || null,
        pinned: false,
        isSideQuestion: true,
        parentConversationId: parentId,
        parentTitle,
        tabId: `side_question__${sqId}`,
        subagentCount: 0,
        activeSubagentCount: 0,
        subagents: [],
        stepCount: Number(sqSum?.stepCount || 0),
        activity: null,
      });
    }
  }

  if (!isUnbound && reqConvoId && running.length > 1) {
    const priorityOf = (c) => (c.id === reqConvoId ? 0 : c.parentConversationId === reqConvoId ? 1 : 2);
    running.sort((a, b) => priorityOf(a) - priorityOf(b));
  }

  const targetsToEnrich = running.length > 0 ? running.slice(0, 6) : recent.slice(0, 1);
  if (targetsToEnrich.length > 0) {
    await Promise.all(
      targetsToEnrich.map(async (item) => {
        const isRunningItem = item.runState === 'RUN_STATE_RUNNING' || item.runState === 'RUN_STATE_CANCELLING';
        const subPromise = item.isSideQuestion
          ? Promise.resolve({ ok: false })
          : callConversationService(
              'ListConversations',
              { pageSize: 30, parentConversationId: item.id, includeArchived: false },
              { env, fetchFn, timeoutMs: 2500 }
            );
        const stepCount = Number(summaries?.[item.id]?.stepCount || item.stepCount || 0);
        item.stepCount = stepCount;
        const stepPromise =
          isRunningItem && stepCount > 0
            ? callLanguageServer(
                'GetCascadeTrajectorySteps',
                { cascadeId: item.id, stepOffset: Math.max(0, stepCount - 16) },
                { env, fetchFn, timeoutMs: 2500 }
              )
            : Promise.resolve({ ok: false });

        const [subRes, stepsRes] = await Promise.all([subPromise, stepPromise]);
        if (subRes.ok && Array.isArray(subRes.data?.conversations)) {
          const subs = subRes.data.conversations;
          const mapped = subs
            .map((s) => normalizeChildSubagent(s, summaries?.[s?.id]))
            .sort((a, b) => (Date.parse(a.createdAt || 0) || 0) - (Date.parse(b.createdAt || 0) || 0));
          item.subagents = mapped;
          item.subagentCount = mapped.length;
          item.activeSubagentCount = mapped.filter(
            (s) => s.state === 'running' || s.state === 'cancelling'
          ).length;
        }
        if (stepsRes.ok && Array.isArray(stepsRes.data?.steps)) {
          item.activity = classifyLiveStepActivity(stepsRes.data.steps);
        }
      })
    );
  }

  const sideQMatchesReq = !isUnbound && (!reqConvoId || !sideQ?.conversationId || sideQ.conversationId === reqConvoId);
  const activeConvoId = isUnbound
    ? ''
    : reqConvoId || sideQ?.conversationId || running.find((r) => !r.isSideQuestion)?.id || recent[0]?.id || '';
  const mergedSideQuestions = isUnbound
    ? []
    : mergeSideQuestionItems(sideQMatchesReq ? sideQ?.items : [], activeConvoId, summaries);

  return {
    ok: true,
    available: true,
    source: 'conversation_service',
    running,
    recent,
    sideQuestionConvoId: activeConvoId,
    sideQuestions: mergedSideQuestions,
    totalCount: normalized.length,
    checkedAt: new Date().toISOString(),
  };
}

// ── Conversation Inspector (Environment / Context / Connectors / Outputs) ──
const INSPECTOR_CONTEXT_CACHE_MAX = 16;
const inspectorContextCache = new Map();

function decodeFileUriToPath(rawUri) {
  if (!rawUri || typeof rawUri !== 'string') return '';
  let s = rawUri.trim();
  if (!s) return '';
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:\/\//i, '');
    try {
      s = decodeURIComponent(s);
    } catch {}
    if (/^\/[a-zA-Z]:/.test(s)) {
      s = s.slice(1);
    }
  }
  s = s.replace(/[\\/]+$/, '');
  if (process.platform === 'win32' && /^[a-zA-Z]:/.test(s)) {
    s = s[0].toUpperCase() + s.slice(1).replace(/\//g, '\\');
  }
  return s;
}

function readGitBranchFast(workspaceDir, fallbackBranch = '') {
  return inspectWorkspaceGitMeta(workspaceDir, { branchName: fallbackBranch }).branch;
}

function normalizeGitRemoteToWebUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s || /[\x00-\x1f\x7f\s"'`<>]/.test(s)) {
    return { url: '', host: '', isGitHub: false };
  }
  let candidate = '';
  const scpMatch = s.match(/^(?:git@|[^@:/\s]+@)([a-zA-Z0-9.-]+):([^/\s].*)$/);
  if (scpMatch) {
    const host = scpMatch[1].toLowerCase();
    const repoPath = scpMatch[2].replace(/\.git$/i, '').replace(/^\/+/, '');
    if (host && repoPath) candidate = `https://${host}/${repoPath}`;
  } else if (/^ssh:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      const host = parsed.hostname.toLowerCase();
      const repoPath = parsed.pathname.replace(/\.git$/i, '').replace(/^\/+/, '');
      if (host && repoPath) candidate = `https://${host}/${repoPath}`;
    } catch {
      return { url: '', host: '', isGitHub: false };
    }
  } else if (/^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { url: '', host: '', isGitHub: false };
      }
      const host = parsed.hostname.toLowerCase();
      const repoPath = parsed.pathname.replace(/\.git$/i, '').replace(/\/+$/, '');
      if (!host || !repoPath || repoPath === '/') return { url: '', host: '', isGitHub: false };
      candidate = `${parsed.protocol}//${parsed.host}${repoPath}`;
    } catch {
      return { url: '', host: '', isGitHub: false };
    }
  } else {
    return { url: '', host: '', isGitHub: false };
  }

  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { url: '', host: '', isGitHub: false };
    const host = u.hostname.toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost') return { url: '', host: '', isGitHub: false };
    const cleanUrl = `${u.protocol}//${u.host}${u.pathname}`.replace(/\/+$/, '');
    return { url: cleanUrl, host, isGitHub: host === 'github.com' };
  } catch {
    return { url: '', host: '', isGitHub: false };
  }
}

function readGitConfigOriginUrl(gitDir, commonDir) {
  const candidates = [];
  if (commonDir) candidates.push(join(commonDir, 'config'));
  if (gitDir && gitDir !== commonDir) candidates.push(join(gitDir, 'config'));
  for (const cfgPath of candidates) {
    try {
      if (!existsSync(cfgPath)) continue;
      const content = readFileSync(cfgPath, 'utf8');
      const lines = content.split(/\r?\n/);
      let inOrigin = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        if (line.startsWith('[')) {
          inOrigin = /^\[remote\s+"origin"\]$/i.test(line);
          continue;
        }
        if (inOrigin) {
          const m = line.match(/^url\s*=\s*(.+)$/i);
          if (m && m[1]) return m[1].trim();
        }
      }
    } catch {}
  }
  return '';
}

function parseGitHeadBranch(gitDir) {
  try {
    const headPath = join(gitDir, 'HEAD');
    if (!existsSync(headPath)) return '';
    const head = readFileSync(headPath, 'utf8').trim();
    const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    if (refMatch) return refMatch[1].trim();
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7);
  } catch {}
  return '';
}

function readGitDirActivityMs(gitDir) {
  let latest = 0;
  for (const rel of ['index', 'HEAD', join('logs', 'HEAD')]) {
    try {
      const p = join(gitDir, rel);
      if (!existsSync(p)) continue;
      const mtime = Number(statSync(p).mtimeMs || 0);
      if (mtime > latest) latest = mtime;
    } catch {}
  }
  return latest;
}

function isPathSameOrInside(rootCanonical, candidateCanonical, win = process.platform === 'win32') {
  if (!rootCanonical || !candidateCanonical) return false;
  const a = win ? rootCanonical.toLowerCase() : rootCanonical;
  const b = win ? candidateCanonical.toLowerCase() : candidateCanonical;
  const rel = relative(a, b);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function getWorktreeBranchTieRank(branch) {
  const b = String(branch || '').trim().toLowerCase();
  if (!b) return -1;
  if (b === 'main' || b === 'master') return 0;
  if (b === 'dev' || b === 'develop') return 1;
  return 2;
}

const MAX_WORKTREE_SCAN_ENTRIES = 64;
const MAX_GIT_POINTER_BYTES = 4096;
const WORKSPACE_GIT_META_CACHE_TTL_MS = 4000;
const workspaceGitMetaDisplayCache = new Map();

function readSmallTextFile(filePath, maxBytes = MAX_GIT_POINTER_BYTES) {
  const st = statSync(filePath);
  if (!st.isFile() || st.size > maxBytes) return '';
  return readFileSync(filePath, 'utf8').trim();
}

function discoverContainerWorktrees(workspaceDir) {
  const found = new Map();
  let commonDir = '';
  let rootReal = '';
  const win = process.platform === 'win32';
  try {
    rootReal = realpathSync.native(resolve(workspaceDir));
  } catch {
    return { worktrees: [], commonDir: '' };
  }

  const registerWorktree = (rawWtPath, rawGitDir, rawCommonDir = '') => {
    if (!rawWtPath || !rawGitDir) return;
    let wtReal = '';
    try {
      wtReal = realpathSync.native(resolve(rawWtPath));
      if (!statSync(wtReal).isDirectory()) return;
    } catch {
      return;
    }
    if (!isPathSameOrInside(rootReal, wtReal, win)) return;
    if (!existsSync(rawGitDir)) return;

    const branch = parseGitHeadBranch(rawGitDir);
    if (!branch) return;

    let resolvedCommon = rawCommonDir;
    if (!resolvedCommon && existsSync(join(rawGitDir, 'commondir'))) {
      try {
        const relCommon = readSmallTextFile(join(rawGitDir, 'commondir'));
        if (relCommon) resolvedCommon = resolve(rawGitDir, relCommon);
      } catch {}
    }
    if (!commonDir && resolvedCommon && existsSync(resolvedCommon)) {
      commonDir = resolvedCommon;
    }

    const key = win ? wtReal.toLowerCase() : wtReal;
    const mtimeMs = readGitDirActivityMs(rawGitDir);
    const relPath = relative(rootReal, wtReal).split(sep).join('/');
    const prev = found.get(key);
    if (!prev || mtimeMs > prev.mtimeMs) {
      found.set(key, {
        name: basename(wtReal),
        branch,
        path: wtReal,
        relPath,
        mtimeMs,
        active: false,
        inferredRecent: false,
      });
    }
  };

  // Source 1: .repo/.git/worktrees/*
  const repoGitDir = join(rootReal, '.repo', '.git');
  const repoWorktreesDir = join(repoGitDir, 'worktrees');
  if (existsSync(repoWorktreesDir)) {
    if (!commonDir && existsSync(repoGitDir)) commonDir = repoGitDir;
    let dir = null;
    try {
      dir = opendirSync(repoWorktreesDir);
      let scanned = 0;
      let ent = null;
      while ((ent = dir.readSync()) !== null) {
        if (++scanned > MAX_WORKTREE_SCAN_ENTRIES) break;
        if (!ent.isDirectory()) continue;
        const wtGitDir = join(repoWorktreesDir, ent.name);
        const gitdirFile = join(wtGitDir, 'gitdir');
        if (!existsSync(gitdirFile)) continue;
        try {
          const ptr = readSmallTextFile(gitdirFile);
          if (!ptr) continue;
          const resolvedGitFile = resolve(wtGitDir, ptr);
          const wtPath = basename(resolvedGitFile).toLowerCase() === '.git' ? dirname(resolvedGitFile) : resolvedGitFile;
          registerWorktree(wtPath, wtGitDir, repoGitDir);
        } catch {}
      }
    } catch {} finally {
      try { dir?.closeSync(); } catch {}
    }
  }

  // Source 2: worktree/*/.git and worktrees/*/.git
  for (const containerName of ['worktree', 'worktrees']) {
    const containerDir = join(rootReal, containerName);
    if (!existsSync(containerDir)) continue;
    let dir = null;
    try {
      dir = opendirSync(containerDir);
      let scanned = 0;
      let ent = null;
      while ((ent = dir.readSync()) !== null) {
        if (++scanned > MAX_WORKTREE_SCAN_ENTRIES) break;
        if (!ent.isDirectory()) continue;
        const wtPath = join(containerDir, ent.name);
        const dotGit = join(wtPath, '.git');
        if (!existsSync(dotGit)) continue;
        try {
          const ptr = readSmallTextFile(dotGit);
          const m = ptr.match(/^gitdir:\s*(.+)$/i);
          if (!m) continue;
          const wtGitDir = resolve(wtPath, m[1].trim());
          if (!/[\\/]worktrees[\\/]/i.test(wtGitDir) && !existsSync(join(wtGitDir, 'commondir'))) continue;
          registerWorktree(wtPath, wtGitDir);
        } catch {}
      }
    } catch {} finally {
      try { dir?.closeSync(); } catch {}
    }
  }

  const list = Array.from(found.values()).sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    const rankDiff = getWorktreeBranchTieRank(b.branch) - getWorktreeBranchTieRank(a.branch);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });

  return { worktrees: list, commonDir };
}

function selectActiveContainerWorktree(worktrees, wsMeta = null) {
  if (!Array.isArray(worktrees) || worktrees.length === 0) return null;
  const promote = (hit, inferredRecent) => {
    hit.active = true;
    hit.inferredRecent = inferredRecent;
    const idx = worktrees.indexOf(hit);
    if (idx > 0) {
      worktrees.splice(idx, 1);
      worktrees.unshift(hit);
    }
    return hit;
  };
  const win = process.platform === 'win32';
  const explicitCwdRaw = String(wsMeta?.cwd || wsMeta?.worktreePath || '').trim();
  if (explicitCwdRaw) {
    try {
      const cwdReal = realpathSync.native(resolve(explicitCwdRaw));
      const cwdNorm = win ? cwdReal.toLowerCase() : cwdReal;
      const matches = worktrees.filter((wt) => {
        const wtNorm = win ? wt.path.toLowerCase() : wt.path;
        if (cwdNorm === wtNorm) return true;
        const prefix = wtNorm.endsWith(sep) ? wtNorm : `${wtNorm}${sep}`;
        return cwdNorm.startsWith(prefix);
      });
      if (matches.length > 0) {
        matches.sort((a, b) => b.path.length - a.path.length);
        return promote(matches[0], false);
      }
    } catch {}
  }

  const fallbackBranch = String(wsMeta?.branchName || '').trim();
  if (fallbackBranch) {
    const branchMatches = worktrees.filter((wt) => wt.branch === fallbackBranch);
    if (branchMatches.length === 1) return promote(branchMatches[0], false);
  }

  return promote(worktrees[0], true);
}

function inspectWorkspaceGitMeta(workspaceDir, wsMeta = null) {
  const fallbackBranch = String(wsMeta?.branchName || '').trim();
  const metaOriginUrl = String(wsMeta?.repository?.gitOriginUrl || '').trim();
  let branch = fallbackBranch;
  let isWorktree = false;
  let inferredRecent = false;
  let worktreePath = '';
  let worktreeName = '';
  let worktrees = [];
  let rawOriginUrl = metaOriginUrl;

  if (workspaceDir && existsSync(workspaceDir)) {
    try {
      let gitDir = join(workspaceDir, '.git');
      let commonDir = '';
      if (existsSync(gitDir)) {
        const st = statSync(gitDir);
        if (st.isFile()) {
          const ptr = readSmallTextFile(gitDir);
          const m = ptr.match(/^gitdir:\s*(.+)$/i);
          if (m) {
            gitDir = resolve(workspaceDir, m[1].trim());
            if (/[\\/]worktrees[\\/]/i.test(gitDir) || existsSync(join(gitDir, 'commondir'))) {
              isWorktree = true;
              try {
                worktreePath = realpathSync.native(resolve(workspaceDir));
              } catch {
                worktreePath = resolve(workspaceDir);
              }
              worktreeName = basename(worktreePath);
            }
          }
        }
        if (isWorktree && existsSync(join(gitDir, 'commondir'))) {
          try {
            const relCommon = readSmallTextFile(join(gitDir, 'commondir'));
            if (relCommon) commonDir = resolve(gitDir, relCommon);
          } catch {}
        }
        if (!commonDir) commonDir = gitDir;

        const parsedBranch = parseGitHeadBranch(gitDir);
        if (parsedBranch) branch = parsedBranch;
        if (!rawOriginUrl) {
          rawOriginUrl = readGitConfigOriginUrl(gitDir, commonDir);
        }
      } else {
        const discovered = discoverContainerWorktrees(workspaceDir);
        if (discovered.worktrees.length > 0) {
          const activeWt = selectActiveContainerWorktree(discovered.worktrees, wsMeta);
          branch = activeWt.branch;
          isWorktree = true;
          inferredRecent = Boolean(activeWt.inferredRecent);
          worktreePath = activeWt.path;
          worktreeName = activeWt.name;
          worktrees = discovered.worktrees;
          if (!rawOriginUrl && discovered.commonDir) {
            rawOriginUrl = readGitConfigOriginUrl(discovered.commonDir, discovered.commonDir);
          }
        }
      }
    } catch {}
  }

  const normalized = normalizeGitRemoteToWebUrl(rawOriginUrl);
  return {
    branch,
    isWorktree,
    inferredRecent,
    worktreePath,
    worktreeName,
    worktrees,
    repoWebUrl: normalized.url,
    repoHost: normalized.host,
    isGitHub: normalized.isGitHub,
  };
}

function getCachedWorkspaceGitMeta(workspaceDir, wsMeta = null) {
  const key = `${String(workspaceDir || '')}\0${String(wsMeta?.cwd || wsMeta?.worktreePath || '')}\0${String(wsMeta?.branchName || '')}\0${String(wsMeta?.repository?.gitOriginUrl || '')}`;
  const now = Date.now();
  const hit = workspaceGitMetaDisplayCache.get(key);
  if (hit && now - hit.at < WORKSPACE_GIT_META_CACHE_TTL_MS) {
    return hit.value;
  }
  const value = inspectWorkspaceGitMeta(workspaceDir, wsMeta);
  workspaceGitMetaDisplayCache.set(key, { at: now, value });
  if (workspaceGitMetaDisplayCache.size > 64) {
    const oldest = workspaceGitMetaDisplayCache.keys().next().value;
    if (oldest !== undefined) workspaceGitMetaDisplayCache.delete(oldest);
  }
  return value;
}

function resolveAppDataDir(customDir) {
  if (customDir) return resolve(String(customDir));
  return join(homedir(), '.gemini', 'antigravity');
}

function resolveUserConfigDir(customDir) {
  if (customDir) return resolve(String(customDir));
  return join(homedir(), '.gemini', 'config');
}

function formatConnectorDisplayName(rawId, installedPluginMap) {
  const clean = String(rawId || '').trim();
  if (!clean) return '';
  const low = clean.toLowerCase();
  for (const [slug, display] of installedPluginMap.entries()) {
    if (low === slug || low.startsWith(`${slug}_`) || low.startsWith(`${slug}-`)) {
      return display || slug;
    }
  }
  return clean;
}

function scanMcpAndConnectors(appDataDir, configDir) {
  const installedPlugins = new Map();
  const pluginsRoot = join(configDir, 'plugins');
  try {
    if (existsSync(pluginsRoot)) {
      for (const ent of readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const manifestPath = join(pluginsRoot, ent.name, 'plugin.json');
        let display = ent.name;
        let slug = ent.name.toLowerCase();
        if (existsSync(manifestPath)) {
          try {
            const p = cdp.parseJsonText(readFileSync(manifestPath, 'utf8'));
            if (p?.name) slug = String(p.name).toLowerCase();
            if (p?.displayName) display = String(p.displayName);
          } catch {}
        }
        installedPlugins.set(slug, display);
        installedPlugins.set(ent.name.toLowerCase(), display);
      }
    }
  } catch {}

  const connectors = [];
  const mcpTools = [];
  const mcpRoot = join(appDataDir, 'mcp');
  try {
    if (existsSync(mcpRoot)) {
      for (const ent of readdirSync(mcpRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const serverDir = join(mcpRoot, ent.name);
        let tools = [];
        try {
          tools = readdirSync(serverDir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => f.slice(0, -5))
            .sort();
        } catch {}
        const low = ent.name.toLowerCase();
        let matchesInstalledPlugin = false;
        for (const slug of installedPlugins.keys()) {
          if (low === slug || low.startsWith(`${slug}_`) || low.startsWith(`${slug}-`)) {
            matchesInstalledPlugin = true;
            break;
          }
        }
        // Skip stale leftover plugin host directories that have 0 tools and are no longer installed
        if (tools.length === 0 && !matchesInstalledPlugin) continue;
        const displayName = formatConnectorDisplayName(ent.name, installedPlugins);
        connectors.push({
          id: ent.name,
          name: displayName,
          toolCount: tools.length,
          tools,
        });
        for (const tName of tools) {
          mcpTools.push({ name: tName, server: displayName });
        }
      }
    }
  } catch {}

  connectors.sort((a, b) => b.toolCount - a.toolCount || a.name.localeCompare(b.name));
  return { connectors, mcpTools };
}

function scanSkillsAndRules(configDir, workspacePath = '') {
  const skills = [];
  const rules = [];
  const seenSkill = new Set();

  const scanSkillRoot = (rootDir, scope) => {
    try {
      if (!existsSync(rootDir)) return;
      for (const ent of readdirSync(rootDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (!existsSync(join(rootDir, ent.name, 'SKILL.md'))) continue;
        const key = `${scope}:${ent.name}`;
        if (seenSkill.has(key)) continue;
        seenSkill.add(key);
        skills.push({ name: ent.name, scope });
      }
    } catch {}
  };

  scanSkillRoot(join(configDir, 'skills'), 'user');
  const pluginsRoot = join(configDir, 'plugins');
  try {
    if (existsSync(pluginsRoot)) {
      for (const ent of readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        scanSkillRoot(join(pluginsRoot, ent.name, 'skills'), ent.name);
      }
    }
  } catch {}

  const addRuleFile = (filePath, scope) => {
    try {
      if (!existsSync(filePath)) return;
      const st = statSync(filePath);
      if (!st.isFile()) return;
      rules.push({ name: basename(filePath), path: filePath, scope });
    } catch {}
  };

  const userRulesDir = join(configDir, 'rules');
  try {
    if (existsSync(userRulesDir)) {
      for (const f of readdirSync(userRulesDir)) {
        if (/\.md$/i.test(f)) addRuleFile(join(userRulesDir, f), 'global');
      }
    }
  } catch {}

  if (workspacePath && existsSync(workspacePath)) {
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) {
      addRuleFile(join(workspacePath, rel), 'workspace');
    }
    for (const sub of [join('.gemini', 'rules'), join('.agent', 'rules')]) {
      const dir = join(workspacePath, sub);
      try {
        if (existsSync(dir)) {
          for (const f of readdirSync(dir)) {
            if (/\.md$/i.test(f)) addRuleFile(join(dir, f), 'workspace');
          }
        }
      } catch {}
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, rules };
}

const OUTPUTS_SKIP_NAMES = new Set(['scratch', 'browser_sandbox', 'browser_evidence']);

function scanConversationOutputs(appDataDir, conversationId) {
  if (!conversationId) return [];
  const brainDir = join(appDataDir, 'brain', String(conversationId));
  if (!existsSync(brainDir)) return [];
  const outputs = [];
  try {
    const entries = readdirSync(brainDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (ent.name.startsWith('.') || OUTPUTS_SKIP_NAMES.has(ent.name)) continue;
      const fullPath = join(brainDir, ent.name);
      try {
        const st = statSync(fullPath);
        outputs.push({
          name: ent.name,
          path: fullPath,
          ext: extname(ent.name).toLowerCase(),
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      } catch {}
    }
  } catch {}
  outputs.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  return outputs.slice(0, 20);
}

function classifyBreakdownGroupKey(grp) {
  const type = String(grp?.type || '').toUpperCase();
  const name = String(grp?.name || '').toLowerCase();
  if (type === 'TOKEN_TYPE_CHAT_MESSAGES' || type === '7' || /chat|message/.test(name)) return 'messages';
  if (type === 'TOKEN_TYPE_MCP_TOOLS' || type === '4' || /mcp/.test(name)) return 'mcpTools';
  if (type === 'TOKEN_TYPE_TOOLS' || type === '2' || name === 'tools') return 'systemTools';
  if (type === 'TOKEN_TYPE_SYSTEM_PROMPT' || type === '1' || /system\s*prompt/.test(name)) return 'systemPrompt';
  if (type === 'TOKEN_TYPE_SKILLS' || type === '6' || /skill/.test(name)) return 'skills';
  if (type === 'TOKEN_TYPE_RULES' || type === '5' || /rule|memory/.test(name)) return 'rules';
  if (type === 'TOKEN_TYPE_SUBAGENTS' || /subagent/.test(name)) return 'subagents';
  if (type === 'TOKEN_TYPE_PLUGINS' || type === '9' || /plugin/.test(name)) return 'plugins';
  return 'other';
}

const CONTEXT_SEGMENT_ORDER = [
  'messages',
  'mcpTools',
  'systemTools',
  'systemPrompt',
  'skills',
  'rules',
  'subagents',
  'plugins',
  'other',
];

function extractContextBreakdownFromGm(gmList) {
  if (!Array.isArray(gmList) || gmList.length === 0) return null;
  let latestCw = null;
  let latestVal = null;
  for (let i = gmList.length - 1; i >= 0; i -= 1) {
    const entry = gmList[i];
    const val = entry?.chatModel || entry?.metadata?.value || entry;
    if (!val || typeof val !== 'object') continue;
    const cw = val.chatStartMetadata?.contextWindowMetadata;
    if (cw && (Number(cw.maxContextTokens || 0) > 0 || Number(cw.estimatedTokensUsed || 0) > 0 || cw.tokenBreakdown?.groups?.length)) {
      latestCw = cw;
      latestVal = val;
      break;
    }
    if (!latestVal && val.usage) {
      latestVal = val;
    }
  }

  if (!latestCw && !latestVal) return null;

  const usage = latestVal?.usage || {};
  const usagePrompt =
    Number(usage.inputTokens || 0) + Number(usage.cacheReadTokens || 0) + Number(usage.cacheWriteTokens || 0);
  const usageOut = Number(usage.outputTokens || 0);
  const usageThink = Number(usage.thinkingOutputTokens || 0);
  const usageResp = Number(usage.responseOutputTokens || Math.max(0, usageOut - usageThink) || 0);
  const usageAfterCall = usagePrompt > 0 ? usagePrompt + usageResp : 0;
  const maxTokens = Number(latestCw?.maxContextTokens || 0) || 256000;
  const rawGroups = Array.isArray(latestCw?.tokenBreakdown?.groups) ? latestCw.tokenBreakdown.groups : [];

  const buckets = new Map();
  let groupSum = 0;
  for (const grp of rawGroups) {
    const tokens = Math.max(0, Number(grp?.numTokens || 0));
    if (tokens <= 0) continue;
    const key = classifyBreakdownGroupKey(grp);
    const cur = buckets.get(key) || { key, tokens: 0, childCount: 0 };
    cur.tokens += tokens;
    cur.childCount += Array.isArray(grp?.children) ? grp.children.length : 0;
    buckets.set(key, cur);
    groupSum += tokens;
  }

  const estimatedUsed = Number(latestCw?.estimatedTokensUsed || 0);
  // Align total used tokens with usage-core.js billed context metric:
  // max(pre-request estimatedTokensUsed, actual prompt + responseOutputTokens)
  const usedTokens = Math.max(estimatedUsed, groupSum, usageAfterCall);

  if (usedTokens > 0) {
    if (buckets.size === 0) {
      buckets.set('messages', { key: 'messages', tokens: usedTokens, childCount: 0 });
    } else if (usedTokens > groupSum) {
      const delta = usedTokens - groupSum;
      const msgCur = buckets.get('messages') || { key: 'messages', tokens: 0, childCount: 0 };
      msgCur.tokens += delta;
      buckets.set('messages', msgCur);
    }
  }

  const segments = [];
  for (const key of CONTEXT_SEGMENT_ORDER) {
    const item = buckets.get(key);
    if (!item || item.tokens <= 0) continue;
    segments.push({
      key: item.key,
      tokens: item.tokens,
      pct: maxTokens > 0 ? (item.tokens / maxTokens) * 100 : 0,
      childCount: item.childCount,
    });
  }

  const freeTokens = Math.max(0, maxTokens - usedTokens);
  const usedPct = maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : 0;
  const freePct = maxTokens > 0 ? Math.max(0, Math.min(100, (freeTokens / maxTokens) * 100)) : 100;

  return {
    available: usedTokens > 0 || maxTokens > 0,
    modelName: String(latestVal?.modelDisplayName || latestVal?.responseModel || '').trim(),
    usedTokens,
    maxTokens,
    freeTokens,
    usedPct,
    freePct,
    segments,
  };
}

async function getConversationInspectorApi({
  conversationId = '',
  env = process.env,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  appDataDir = resolveAppDataDir(),
  configDir = resolveUserConfigDir(),
  allowCdpActiveLookup = fetchFn === fetch,
} = {}) {
  let targetId = String(conversationId || '').trim();
  let summary = null;
  let lsAvailable = false;

  const hostActivePromise =
    !targetId && allowCdpActiveLookup
      ? queryHostSideQuestions('').catch(() => null)
      : Promise.resolve(null);

  const [sumRes, hostActive] = await Promise.all([
    callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 3000 }),
    hostActivePromise,
  ]);
  const summaries =
    sumRes.ok && sumRes.data?.trajectorySummaries && typeof sumRes.data.trajectorySummaries === 'object'
      ? sumRes.data.trajectorySummaries
      : null;

  if (summaries) {
    lsAvailable = true;
    if (!targetId && hostActive?.conversationId && summaries[hostActive.conversationId]) {
      targetId = hostActive.conversationId;
      summary = summaries[targetId];
    } else if (targetId && summaries[targetId]) {
      summary = summaries[targetId];
    } else if (!targetId) {
      // Pick active running conversation first, else most recently modified root conversation
      const entries = Object.entries(summaries).filter(([, s]) => !s?.trajectoryMetadata?.parentConversationId);
      const running = entries.filter(([, s]) => String(s?.status || '').includes('RUNNING'));
      const pool = running.length > 0 ? running : entries;
      pool.sort((a, b) => {
        const ta = Date.parse(a[1]?.lastModifiedTime || a[1]?.createdTime || 0) || 0;
        const tb = Date.parse(b[1]?.lastModifiedTime || b[1]?.createdTime || 0) || 0;
        return tb - ta;
      });
      if (pool.length > 0) {
        targetId = pool[0][0];
        summary = pool[0][1];
      }
    }
  }

  // Environment
  const ws = Array.isArray(summary?.workspaces) && summary.workspaces[0]
    ? summary.workspaces[0]
    : Array.isArray(summary?.trajectoryMetadata?.workspaces) && summary.trajectoryMetadata.workspaces[0]
    ? summary.trajectoryMetadata.workspaces[0]
    : null;
  const fullPath = decodeFileUriToPath(ws?.workspaceFolderAbsoluteUri || '');
  const workspaceName = fullPath ? basename(fullPath) : '';
  const parentPath = fullPath ? dirname(fullPath) : '';
  const gitMeta = getCachedWorkspaceGitMeta(fullPath, ws);

  const environment = {
    host: 'local',
    workspaceName,
    parentPath,
    fullPath,
    branch: gitMeta.branch,
    isWorktree: gitMeta.isWorktree,
    inferredRecent: Boolean(gitMeta.inferredRecent),
    worktreePath: gitMeta.worktreePath || '',
    worktreeName: gitMeta.worktreeName || '',
    worktrees: Array.isArray(gitMeta.worktrees) ? gitMeta.worktrees : [],
    repoWebUrl: gitMeta.repoWebUrl,
    repoHost: gitMeta.repoHost,
    isGitHub: gitMeta.isGitHub,
    platform: process.platform,
  };

  // Context (cached by conversationId + stepCount + lastModifiedTime)
  let context = null;
  if (lsAvailable && targetId) {
    const stepCount = Number(summary?.stepCount || 0);
    const lastMod = String(summary?.lastModifiedTime || '');
    const cached = inspectorContextCache.get(targetId);
    if (cached && cached.stepCount === stepCount && cached.lastModifiedTime === lastMod && cached.context) {
      context = cached.context;
    } else {
      const reqBody = { cascadeId: targetId };
      const usedOffset = cached && cached.gmCount > 3 ? cached.gmCount - 3 : 0;
      if (usedOffset > 0) {
        reqBody.generatorMetadataOffset = usedOffset;
      }
      let gmRes = await callLanguageServer('GetCascadeTrajectoryGeneratorMetadata', reqBody, {
        env,
        fetchFn,
        timeoutMs: 4000,
      });
      let gmList = gmRes.ok && Array.isArray(gmRes.data?.generatorMetadata) ? gmRes.data.generatorMetadata : [];
      if (usedOffset > 0 && gmList.length === 0) {
        gmRes = await callLanguageServer(
          'GetCascadeTrajectoryGeneratorMetadata',
          { cascadeId: targetId },
          { env, fetchFn, timeoutMs: 4000 }
        );
        gmList = gmRes.ok && Array.isArray(gmRes.data?.generatorMetadata) ? gmRes.data.generatorMetadata : [];
      }
      context = extractContextBreakdownFromGm(gmList);
      const nextGmCount = usedOffset > 0 && gmList.length > 0 ? usedOffset + gmList.length : gmList.length;
      if (inspectorContextCache.size >= INSPECTOR_CONTEXT_CACHE_MAX) {
        const oldestKey = inspectorContextCache.keys().next().value;
        if (oldestKey) inspectorContextCache.delete(oldestKey);
      }
      inspectorContextCache.set(targetId, {
        stepCount,
        lastModifiedTime: lastMod,
        gmCount: nextGmCount,
        context,
      });
    }
  }

  const { connectors, mcpTools } = scanMcpAndConnectors(appDataDir, configDir);
  const { skills, rules } = scanSkillsAndRules(configDir, fullPath);
  const outputs = scanConversationOutputs(appDataDir, targetId);

  return {
    ok: true,
    available: lsAvailable || connectors.length > 0 || outputs.length > 0,
    conversationId: targetId,
    title: String(summary?.annotations?.title || summary?.summary || '').trim(),
    stepCount: Number(summary?.stepCount || 0),
    environment,
    context: context || {
      available: false,
      modelName: '',
      usedTokens: 0,
      maxTokens: 0,
      freeTokens: 0,
      usedPct: 0,
      freePct: 100,
      segments: [],
    },
    mcpTools,
    skills,
    rules,
    connectors,
    outputs,
    checkedAt: new Date().toISOString(),
  };
}

const OPEN_DOCUMENT_EXTS = new Set(['.md', '.markdown', '.txt', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.html', '.htm', '.csv', '.json']);

async function openInspectorFileApi(data, { appDataDir = resolveAppDataDir(), spawnFn = spawn } = {}) {
  const filePath = typeof data?.path === 'string' ? data.path : '';
  const conversationId = String(data?.conversationId || '').trim();
  const win = process.platform === 'win32';
  const isLocalPath = (value) => isAbsolute(value) && !/[\x00-\x1f"\x7f]/.test(value) &&
    (!win || (/^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':')));
  if (!isLocalPath(filePath) || !/^[a-zA-Z0-9_-]{4,128}$/.test(conversationId)) {
    return { ok: false, error: 'invalid_request' };
  }
  const isBelow = (dir, target) => {
    const rel = relative(dir, target);
    return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  const brainDir = resolve(appDataDir, 'brain', conversationId);
  const target = resolve(filePath);
  if (!isBelow(brainDir, target)) return { ok: false, error: 'path_not_allowed' };

  let canonical;
  try {
    const root = realpathSync.native(appDataDir);
    if (!isLocalPath(root)) return { ok: false, error: 'path_not_allowed' };
    // Reject links before resolving through them, including Windows directory junctions.
    let current = root;
    for (const part of relative(appDataDir, target).split(sep)) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) return { ok: false, error: 'path_not_allowed' };
    }
    const base = realpathSync.native(brainDir);
    canonical = realpathSync.native(target);
    if (!isLocalPath(canonical) || !isBelow(root, base) || !isBelow(base, canonical)) {
      return { ok: false, error: 'path_not_allowed' };
    }
    if (!statSync(canonical).isFile()) return { ok: false, error: 'not_a_file' };
    if (!OPEN_DOCUMENT_EXTS.has(extname(canonical).toLowerCase())) return { ok: false, error: 'blocked_extension' };
  } catch (err) {
    return { ok: false, error: err.code === 'ENOENT' ? 'file_not_found' : 'stat_failed' };
  }

  return new Promise((done) => {
    const launcher = win ? 'explorer.exe' : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    let child;
    let timer;
    try {
      child = spawnFn(launcher, [canonical], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => {
        clearTimeout(timer);
        done({ ok: false, error: 'launcher_failed' });
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) done({ ok: true, status: 'launcher_exited' });
        else if (win && code === 1) done({ ok: true, status: 'request_submitted' });
        else done({ ok: false, error: 'launcher_failed' });
      });
      timer = setTimeout(() => {
        child.unref();
        done({ ok: true, status: 'request_submitted' });
      }, 1000);
      timer.unref();
    } catch {
      done({ ok: false, error: 'launcher_failed' });
    }
  });
}

function spawnDetachedSafe(cmd, args, options, spawnFn = spawn) {
  return new Promise((done) => {
    let child;
    let timer;
    try {
      child = spawnFn(cmd, args, { detached: true, stdio: 'ignore', shell: false, ...options, env: buildSafeChildEnv(options?.env || process.env) });
      child.once('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, error: err?.code || 'launcher_failed' });
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) done({ ok: true, status: 'launcher_exited' });
        else if (process.platform === 'win32' && code === 1 && /explorer\.exe$/i.test(cmd)) {
          done({ ok: true, status: 'request_submitted' });
        } else {
          done({ ok: false, error: 'launcher_failed' });
        }
      });
      timer = setTimeout(() => {
        try {
          child.unref();
        } catch {}
        done({ ok: true, status: 'request_submitted' });
      }, 650);
      timer.unref?.();
    } catch {
      done({ ok: false, error: 'launcher_failed' });
    }
  });
}

async function collectKnownWorkspaceAllowlist({ env = process.env, fetchFn = typeof fetch === 'function' ? fetch : null } = {}) {
  const dirs = new Set();
  const urls = new Set();
  const scannedRoots = new Set();
  const addDir = (p, wsMeta = null) => {
    if (wsMeta?.repository?.gitOriginUrl) {
      const norm = normalizeGitRemoteToWebUrl(wsMeta.repository.gitOriginUrl);
      if (norm.url) urls.add(norm.url.toLowerCase());
    }
    const clean = decodeFileUriToPath(p);
    if (!clean) return;
    try {
      const real = realpathSync.native(clean);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (scannedRoots.has(key)) return;
      scannedRoots.add(key);
      dirs.add(key);
      const gitMeta = inspectWorkspaceGitMeta(real, wsMeta);
      if (Array.isArray(gitMeta.worktrees)) {
        for (const wt of gitMeta.worktrees) {
          if (!wt?.path) continue;
          try {
            const wtReal = realpathSync.native(wt.path);
            if (isPathSameOrInside(real, wtReal, process.platform === 'win32')) {
              dirs.add(process.platform === 'win32' ? wtReal.toLowerCase() : wtReal);
            }
          } catch {}
        }
      }
      if (gitMeta.repoWebUrl) urls.add(gitMeta.repoWebUrl.toLowerCase());
    } catch {}
  };
  try {
    const sumRes = await callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 3000 });
    const summaries =
      sumRes.ok && sumRes.data?.trajectorySummaries && typeof sumRes.data.trajectorySummaries === 'object'
        ? sumRes.data.trajectorySummaries
        : null;
    if (summaries) {
      for (const s of Object.values(summaries)) {
        const wsList = [
          ...(Array.isArray(s?.workspaces) ? s.workspaces : []),
          ...(Array.isArray(s?.trajectoryMetadata?.workspaces) ? s.trajectoryMetadata.workspaces : []),
        ];
        for (const ws of wsList) {
          if (ws?.workspaceFolderAbsoluteUri) addDir(ws.workspaceFolderAbsoluteUri, ws);
        }
      }
    }
  } catch {}
  return { dirs, urls };
}

async function performEnvironmentActionApi(
  data,
  {
    env = process.env,
    fetchFn = typeof fetch === 'function' ? fetch : null,
    spawnFn = spawn,
    revealFn = null,
    allowedDirs = null,
    allowedUrls = null,
    platform = process.platform,
  } = {}
) {
  const action = String(data?.action || '').trim().toLowerCase();
  const win = platform === 'win32';
  const isLocalPath = (value) =>
    typeof value === 'string' &&
    isAbsolute(value) &&
    !/[\x00-\x1f"\x7f]/.test(value) &&
    (!win || (/^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':')));

  if (action === 'open-repo') {
    const norm = normalizeGitRemoteToWebUrl(data?.url || '');
    if (!norm.url) return { ok: false, error: 'invalid_url' };
    let urlAllow = null;
    if (Array.isArray(allowedUrls)) {
      urlAllow = new Set(allowedUrls.map((u) => normalizeGitRemoteToWebUrl(u).url.toLowerCase()).filter(Boolean));
    } else {
      const known = await collectKnownWorkspaceAllowlist({ env, fetchFn });
      urlAllow = known.urls;
    }
    if (!urlAllow.has(norm.url.toLowerCase())) {
      return { ok: false, error: 'url_not_allowed' };
    }
    const launcher = win ? 'explorer.exe' : platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    return spawnDetachedSafe(launcher, [norm.url], { windowsHide: false }, spawnFn);
  }

  if (action !== 'reveal' && action !== 'terminal') {
    return { ok: false, error: 'invalid_action' };
  }

  const rawPath = typeof data?.path === 'string' ? data.path.trim() : '';
  if (!isLocalPath(rawPath)) {
    return { ok: false, error: 'invalid_path' };
  }

  let canonical = '';
  try {
    canonical = realpathSync.native(resolve(rawPath));
    if (!isLocalPath(canonical) || !statSync(canonical).isDirectory()) {
      return { ok: false, error: 'not_a_directory' };
    }
  } catch (err) {
    return { ok: false, error: err?.code === 'ENOENT' ? 'dir_not_found' : 'stat_failed' };
  }

  let dirAllow = null;
  if (Array.isArray(allowedDirs)) {
    dirAllow = new Set();
    for (const d of allowedDirs) {
      try {
        const real = realpathSync.native(resolve(String(d)));
        dirAllow.add(win ? real.toLowerCase() : real);
        const gitMeta = inspectWorkspaceGitMeta(real);
        if (Array.isArray(gitMeta.worktrees)) {
          for (const wt of gitMeta.worktrees) {
            if (!wt?.path) continue;
            try {
              const wtReal = realpathSync.native(wt.path);
              if (isPathSameOrInside(real, wtReal, win)) {
                dirAllow.add(win ? wtReal.toLowerCase() : wtReal);
              }
            } catch {}
          }
        }
      } catch {}
    }
  } else {
    const known = await collectKnownWorkspaceAllowlist({ env, fetchFn });
    dirAllow = known.dirs;
  }

  const canonKey = win ? canonical.toLowerCase() : canonical;
  if (!dirAllow.has(canonKey)) {
    return { ok: false, error: 'path_not_allowed' };
  }

  if (action === 'reveal') {
    const targetUri = pathToFileURL(canonical).href;
    if (typeof revealFn === 'function') {
      return revealFn({ mode: 'reveal', target: targetUri, platform });
    }
    if (spawnFn === spawn && typeof cdp.openLocalFileActionAsync === 'function') {
      const res = await cdp.openLocalFileActionAsync({ mode: 'reveal', target: targetUri, platform });
      if (res?.ok) return res;
    }
    const launcher = win ? 'explorer.exe' : platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    const args = win ? [canonical] : platform === 'darwin' ? ['-R', canonical] : [canonical];
    return spawnDetachedSafe(launcher, args, { windowsHide: false }, spawnFn);
  }

  // action === 'terminal'
  if (win) {
    const wtRes = await spawnDetachedSafe('wt.exe', ['-d', canonical], { cwd: canonical, windowsHide: false }, spawnFn);
    if (wtRes.ok) return wtRes;
    const pwshRes = await spawnDetachedSafe('pwsh.exe', ['-NoExit'], { cwd: canonical, windowsHide: false }, spawnFn);
    if (pwshRes.ok) return pwshRes;
    return spawnDetachedSafe('powershell.exe', ['-NoExit'], { cwd: canonical, windowsHide: false }, spawnFn);
  }
  if (platform === 'darwin') {
    return spawnDetachedSafe('/usr/bin/open', ['-a', 'Terminal', canonical], { cwd: canonical }, spawnFn);
  }
  for (const termBin of ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']) {
    const res = await spawnDetachedSafe(termBin, [], { cwd: canonical }, spawnFn);
    if (res.ok) return res;
  }
  return { ok: false, error: 'terminal_not_found' };
}

const PRIVATE_NOTIFY_FIELDS = {
  serverchan: ['sendKey', 'apiUrl'],
  bark: ['deviceKey', 'serverUrl'],
  ntfy: ['token', 'serverUrl', 'topic'],
  feishu: ['webhookUrl'],
  dingtalk: ['webhookUrl'],
  wecom: ['webhookUrl'],
  telegram: ['botToken', 'chatId', 'apiBase'],
  webhook: ['webhookUrl', 'authHeader'],
};

function publicNotifyConfig(config) {
  const channels = {};
  const savedFields = {};
  for (const [name, settings] of Object.entries(config.channels)) {
    channels[name] = { ...settings };
    savedFields[name] = [];
    for (const field of PRIVATE_NOTIFY_FIELDS[name]) {
      const defaultValue = notifyCore.DEFAULT_NOTIFY_CONFIG.channels[name][field];
      if (settings[field] && settings[field] !== defaultValue) savedFields[name].push(field);
      if (settings[field] !== defaultValue) delete channels[name][field];
    }
  }
  return { config: { ...config, channels }, savedFields, configured: notifyCore.isChannelConfigured(config) };
}

// Changing the destination invalidates the credential associated with the old one.
function prepareNotifyUpdate(input, base) {
  const config = notifyCore.sanitizeNotifyConfig(input, base);
  for (const [channel, dest, secret] of [
    ['bark', 'serverUrl', 'deviceKey'], ['ntfy', 'serverUrl', 'token'],
    ['telegram', 'apiBase', 'botToken'], ['webhook', 'webhookUrl', 'authHeader'],
  ]) {
    if (config.channels[channel][dest] !== base.channels[channel][dest] &&
        !Object.hasOwn(input?.channels?.[channel] || {}, secret)) {
      config.channels[channel][secret] = '';
    }
  }
  return config;
}

function getNotifyConfigApi({ dataDir = resolveNotifyDir() } = {}) {
  const config = notifyCore.readNotifyConfig(dataDir);
  return {
    ok: true,
    ...publicNotifyConfig(config),
    channels: notifyCore.CHANNEL_LIST,
  };
}

function saveNotifyConfigApi(data, { dataDir = resolveNotifyDir() } = {}) {
  const payload = data && typeof data === 'object' && data.config ? data.config : data;
  const merged = prepareNotifyUpdate(payload, notifyCore.readNotifyConfig(dataDir, { strict: true }));
  const saved = notifyCore.writeNotifyConfig(dataDir, merged, false);
  return { ok: true, ...publicNotifyConfig(saved.config) };
}

async function testNotifyApi(
  data,
  {
    dataDir = resolveNotifyDir(),
    fetchFn = typeof fetch === 'function' ? fetch : null,
    language = cdp.readConfig().language,
  } = {}
) {
  const baseCfg = notifyCore.readNotifyConfig(dataDir);
  const rawCandidate =
    data && typeof data === 'object' && data.config
      ? data.config
      : data && typeof data === 'object'
      ? data
      : null;
  const effectiveCfg = rawCandidate
    ? prepareNotifyUpdate(rawCandidate, baseCfg)
    : baseCfg;

  if (!notifyCore.isChannelConfigured(effectiveCfg)) {
    return {
      ok: false,
      channel: effectiveCfg.channel,
      status: 0,
      error: 'not_configured',
      configured: false,
    };
  }

  let title = '🔔 [Claude Studio] 测试推送通知';
  let body =
    '通道连接验证成功！后续当 Antigravity 完成耗时任务或执行异常时，将由本地 Stop Hook 自动推送到你的手机（不消耗模型上下文）。';
  if (language === 'en') {
    title = '🔔 [Claude Studio] Test Push Notification';
    body =
      'Connection verified! Mobile notifications will trigger automatically via the local Stop Hook when tasks finish or error (without consuming model context).';
  } else if (language === 'ja') {
    title = '🔔 [Claude Studio] テスト通知';
    body =
      'プッシュ設定のテストに成功しました。タスク完了・エラー時にローカルの Stop Hook 経由で自動通知します（モデルコンテキストを消費しません）。';
  } else if (language === 'zh-TW' || language === 'yue') {
    title = '🔔 [Claude Studio] 測試推播通知';
    body =
      '連線驗證成功！後續當 Antigravity 完成耗時任務或執行異常時，將由本地 Stop Hook 自動推播至手機（不消耗模型上下文）。';
  }

  const msg = {
    title,
    body,
    level: 'info',
    workspace: 'Claude Studio',
    durationSec: 18,
    terminationReason: 'NO_TOOL_CALL',
    conversationId: 'test',
    timestamp: new Date().toISOString(),
  };

  const result = await notifyCore.deliverNotification(effectiveCfg, msg, { fetchFn, timeoutMs: 6000 });
  if (result.ok || result.error === 'timeout' || result.error === 'network error') return result;
  return { ...result, error: result.status >= 400 ? `HTTP ${result.status}` : 'provider_rejected' };
}

function getAiTranslateConfigApi({ dataDir = resolveAiTranslateDir(), env = process.env } = {}) {
  const config = aiTranslateCore.readAiTranslateConfig(dataDir);
  return {
    ok: true,
    config: aiTranslateCore.toPublicAiTranslateConfig(config, env),
    models: aiTranslateCore.AI_TRANSLATE_MODELS,
  };
}

function saveAiTranslateConfigApi(data, { dataDir = resolveAiTranslateDir(), env = process.env } = {}) {
  const input = data && typeof data === 'object' && data.config ? data.config : data;
  const existing = aiTranslateCore.readAiTranslateConfig(dataDir, { strict: true });
  const patch = {};
  if (input && typeof input === 'object') {
    if (input.clearKey === true) {
      patch.apiKey = '';
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      patch.apiKey = input.apiKey.trim();
    } else {
      patch.apiKey = existing.apiKey;
    }
    if (typeof input.model === 'string' && input.model.trim()) patch.model = input.model.trim();
    if (typeof input.fallbackModel === 'string') {
      patch.fallbackModel = input.fallbackModel.trim();
    }
    if (typeof input.longTextModel === 'string' && input.longTextModel.trim()) {
      patch.longTextModel = input.longTextModel.trim();
    }
    if (typeof input.customPrompt === 'string') {
      patch.customPrompt = input.customPrompt;
    }
  }
  const saved = aiTranslateCore.writeAiTranslateConfig(dataDir, patch, true);
  return {
    ok: true,
    config: aiTranslateCore.toPublicAiTranslateConfig(saved.config, env),
    models: aiTranslateCore.AI_TRANSLATE_MODELS,
  };
}

async function testAiTranslateApi(
  data,
  {
    dataDir = resolveAiTranslateDir(),
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    language = cdp.readConfig().language,
    env = process.env,
  } = {}
) {
  const input = data && typeof data === 'object' && data.config ? data.config : data;
  const sampleOriginal =
    'Inspecting legacy companion assets confirms only the icon file is still required by the installer build script.';
  const configOverride = {};
  if (input && typeof input === 'object') {
    if (input.clearKey === true) {
      configOverride.apiKey = '';
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      configOverride.apiKey = input.apiKey.trim();
    }
    if (typeof input.model === 'string' && input.model.trim()) configOverride.model = input.model.trim();
    if (typeof input.fallbackModel === 'string') {
      configOverride.fallbackModel = input.fallbackModel.trim();
    }
    if (typeof input.longTextModel === 'string' && input.longTextModel.trim()) {
      configOverride.longTextModel = input.longTextModel.trim();
    }
    if (typeof input.customPrompt === 'string') {
      configOverride.customPrompt = input.customPrompt;
    }
  }
  const targetLang =
    typeof input?.targetLang === 'string' && input.targetLang.trim()
      ? input.targetLang.trim()
      : language || 'zh-CN';
  const res = await aiTranslateCore.translateText({
    text: sampleOriginal,
    targetLang,
    scene: 'thought',
    pluginDataDir: dataDir,
    configOverride: Object.keys(configOverride).length ? configOverride : undefined,
    fetchImpl,
    env,
  });
  return {
    ok: Boolean(res.ok),
    provider: res.provider || '',
    modelUsed: res.modelUsed || '',
    latencyMs: Number(res.latencyMs || 0),
    sampleOriginal,
    sampleTranslated: res.translatedText || '',
    fallbackReason: res.fallbackReason || '',
    error: res.error || '',
  };
}

async function resetStudioConfig() {
  cdp.ensureMigratedPluginConfig();
  cdp.atomicWriteFileSync(cdp.CONFIG_FILE, JSON.stringify(cdp.DEFAULT_CONFIG, null, 2) + '\n');
  const watcherLock = lifecycle.readWatcherLockInfo(cdp.PID_FILE, cdp.LOCK_FILE);
  if (!watcherLock || !watcherLock.alive) {
    try {
      await injectOnce({ log: () => {} });
    } catch {}
  }
  return { ok: true, config: cdp.readConfig() };
}

function registerStudioApis(app, ResponseClass = globalThis.Response) {
  let updating = false;
  // The host SDK passes only data to callbacks and skips its UI-token check on GET.
  const api = (route, handler) => app.api(route, handler, 'POST');
  api('/api/status', async () => getStudioStatus());
  api('/api/config', async (data) => applyConfigUpdate(data));
  api('/api/reset', async () => resetStudioConfig());
  api('/api/reinject', async () => {
    const res = await injectOnce({ log: () => {} });
    return { ok: true, ...res };
  });
  api('/api/remove', async () => {
    const removed = await removeFromAllWindows({ log: () => {}, warn: () => {} });
    return { ok: true, removed };
  });
  api('/api/open-usage-monitor', async () => openUsageMonitorPaneInHost());
  api('/api/check-update', (data) => checkStudioUpdate({ forceRefresh: data?.force === true }));
  api('/api/self-update', async (data) => {
    if (updating) return { ok: false, reason: 'update_in_progress' };
    updating = true;
    try {
      return await performStudioSelfUpdate({ targetTag: data?.targetTag || '' });
    } finally {
      updating = false;
    }
  });
  api('/api/sync-i18n-compat', async () => syncI18nCompatWhitelist());
  api('/api/i18n-pack/sync', async (data) => syncI18nPackApi({ lang: data?.lang }));
  api('/api/i18n-pack/reset', async (data) => resetI18nPackApi({ lang: data?.lang }));
  api('/api/periodic-sync', async () => syncPeriodicElementsApi());
  api('/api/notify/read', () => getNotifyConfigApi());
  api('/api/notify', async (data) => saveNotifyConfigApi(data));
  api('/api/notify/test', async (data) => testNotifyApi(data));
  api('/api/ai-translate/read', () => getAiTranslateConfigApi());
  api('/api/ai-translate/save', async (data) => saveAiTranslateConfigApi(data));
  api('/api/ai-translate/test', async (data) => testAiTranslateApi(data));
  api('/api/live-tasks', async (data) =>
    getLiveTasksApi({
      conversationId: String(data?.conversationId || '').trim(),
      unbound: Boolean(data?.unbound),
    })
  );
  api('/api/side-question/open', async (data) => openSideQuestionInHost(data));
  api('/api/conversation-inspector', async (data) => {
    return getConversationInspectorApi({ conversationId: String(data?.conversationId || '').trim() });
  });
  api('/api/open-file', async (data) => openInspectorFileApi(data));
  api('/api/env/action', async (data) => performEnvironmentActionApi(data));
  api('/api/scripts/list', () => getScriptsApi());
  api('/api/scripts', async (data) => upsertScriptApi(data));
  api('/api/scripts/delete', async (data) => deleteScriptApi(data));
  api('/api/scripts/run', async (data) => runScriptApi(data));
  api('/api/scripts/show-in-chat', async (data) => showScriptOutputInHostChat(data));
  api('/api/relaunch', async () => {
    const res = await relaunchDesktopHost();
    if (!res?.ok) {
      return new ResponseClass(JSON.stringify(res), {
        status: res?.status || 500,
        contentType: 'application/json',
      });
    }
    return res;
  });
}

async function startStudioSidecar() {
  if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    throw new Error('Missing Antigravity sidecar UI token');
  }
  try {
    lifecycle.cleanupLegacyFlatRootFiles(PLUGIN_ROOT_DIR);
  } catch {}
  const { Response, SidecarApp } = await import('sidecar_sdk');
  const app = new SidecarApp();
  app.page('/', () => new Response(readFileSync(HTML_PATH, 'utf8'), {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    headers: NO_STORE_HEADERS,
  }));
  registerStudioApis(app, Response);

  let shuttingDown = false;
  let watchdog = null;
  let detachErrors = null;
  let logger = null;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(0), 1500);
    forceTimer.unref?.();
    try {
      watchdog?.stop();
      detachErrors?.();
      logger?.dispose();
      await app.close();
    } catch {
      // Ignore close errors
    } finally {
      clearTimeout(forceTimer);
      lifecycle.exitProcessCleanly(0, 50);
    }
  };

  logger = lifecycle.createSafeLogger({
    enableConsole: false,
    logFile: null,
    onBrokenPipe: () => {
      void shutdown();
    },
  });
  detachErrors = logger.installProcessErrorGuards({
    onFatalPipe: () => {
      void shutdown();
    },
  });

  watchdog = lifecycle.startHostWatchdog({
    lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
    watchStdin: false,
    checkIntervalMs: 3000,
    maxLsFailures: 2,
    onShutdown: () => {
      void shutdown();
    },
  });

  await app.run();
  return app;
}

function safeRealpath(filePath) {
  if (!filePath) return '';
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

function isSameEntryPath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

const invokedPath = process.argv[1] ? safeRealpath(process.argv[1]) : '';
const currentPath = safeRealpath(fileURLToPath(import.meta.url));
if (isSameEntryPath(invokedPath, currentPath)) {
  cdp.prepareBackgroundProcess();
  startStudioSidecar().catch((err) => {
    console.error('[agy-claude-studio sidecar] failed:', err?.message || err);
    process.exit(1);
  });
}

export {
  buildSafeChildEnv,
  requiresBackendRestart,
  queryHostSideQuestions,
  openSideQuestionInHost,
  createRemoteLocaleManifestCache,
  spawnDetachedSafe,
  registerStudioApis,
  detectUsageMonitorInstalled,
  compareSemver,
  checkStudioUpdate,
  runSubprocessReinject,
  performArchiveSelfUpdate,
  performStudioSelfUpdate,
  syncI18nCompatWhitelist,
  syncI18nPackApi,
  resetI18nPackApi,
  syncPeriodicElementsApi,
  resolveNotifyDir,
  resolveAiTranslateDir,
  resolveScriptsDir,
  getNotifyConfigApi,
  saveNotifyConfigApi,
  testNotifyApi,
  getAiTranslateConfigApi,
  saveAiTranslateConfigApi,
  testAiTranslateApi,
  getScriptsApi,
  upsertScriptApi,
  deleteScriptApi,
  runScriptApi,
  classifyLiveStepActivity,
  getLiveTasksApi,
  extractContextBreakdownFromGm,
  normalizeGitRemoteToWebUrl,
  inspectWorkspaceGitMeta,
  getConversationInspectorApi,
  openInspectorFileApi,
  performEnvironmentActionApi,
  getStudioStatus,
  applyConfigUpdate,
  resetStudioConfig,
  relaunchDesktopHost,
  startStudioSidecar,
};
