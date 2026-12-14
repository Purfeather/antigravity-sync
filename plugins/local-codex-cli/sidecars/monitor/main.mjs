import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  findCodexExecutable,
  getCodexLoginStatus,
  getCodexVersion,
} from '../../lib/codex-locator.mjs';
import {
  consumeCodexResetCredit,
  fetchCodexRateLimits,
} from '../../lib/codex-rpc.mjs';
import {
  execDeleteBlockedReason,
  isExecSession,
  isValidSessionUuid,
  listCodexSessions,
  processBlockedReason,
  recheckSession,
  sessionsById,
} from '../../lib/session-cleanup.mjs';
import {
  inspectCodexProcesses,
  scanCodexSessions,
  summarizeWorkState,
} from '../../lib/work-status.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HTML_PATH = join(__dirname, 'index.html');
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Referrer-Policy': 'no-referrer',
};

const RATE_LIMIT_TTL_MS = 60_000;
const META_TTL_MS = 120_000;

function summarizeTitle(raw, maxLen = 160) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = [...clean];
  return chars.length > maxLen ? `${chars.slice(0, maxLen - 1).join('').trimEnd()}…` : clean;
}

function monitorSession(s, now, processError) {
  const updatedAt = Math.max(s.updatedAt || 0, s.rolloutMtimeMs || 0, s.lastEventTs || 0);
  const isActive = Boolean(s.isActive);
  const deleteBlockedReason = execDeleteBlockedReason(s, now) || processError;
  const cwd = s.cwd || '';
  return {
    id: s.id, source: s.source, originator: s.originator || 'codex_exec',
    projectName: s.projectName || basename(cwd) || '未命名工作区',
    cwd, title: summarizeTitle(s.title), model: s.model || null,
    cliVersion: s.cliVersion || null,
    ageSec: Math.max(0, Math.floor((now - updatedAt) / 1000)),
    lastEventKind: s.lastEventKind || 'idle',
    totalTokens: Math.max(s.tokensUsed || 0, s.totalTokens || 0),
    lastEventTs: s.lastEventTs || null,
    sizeBytes: s.sizeBytes || 0, updatedAt, isActive, isPinned: Boolean(s.isPinned),
    canDelete: !deleteBlockedReason, deleteBlockedReason,
  };
}

function cleanupRejected(outcome, message) {
  return { ok: false, outcome, deletedCount: 0, failedCount: 0, reclaimedBytes: 0, results: [], message };
}

export function createMonitorService(deps = {}) {
  const locateFn = deps.findCodexExecutable || findCodexExecutable;
  const versionFn = deps.getCodexVersion || getCodexVersion;
  const loginFn = deps.getCodexLoginStatus || getCodexLoginStatus;
  const fetchLimitsFn = deps.fetchCodexRateLimits || fetchCodexRateLimits;
  const consumeCreditFn = deps.consumeCodexResetCredit || consumeCodexResetCredit;
  const inspectProcFn = deps.inspectCodexProcesses || inspectCodexProcesses;
  const scanSessionsFn = deps.scanCodexSessions || scanCodexSessions;
  const listSessionsFn = deps.listCodexSessions || listCodexSessions;
  const execFileFn = deps.execFileFn || promisify(execFile);
  const codexHome = deps.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex');
  const nowFn = deps.now || Date.now;

  let cleanupBusy = false;
  let metaCache = { at: 0, value: null };
  let rpcCache = { at: 0, value: null, error: null };
  let rpcInFlight = null;

  function getCodexMeta(force = false) {
    const now = nowFn();
    if (!force && metaCache.value && now - metaCache.at < META_TTL_MS) {
      return metaCache.value;
    }
    const loc = locateFn();
    const version = loc.path ? versionFn(loc.path) : null;
    const login = loc.path
      ? loginFn(loc.path)
      : { loggedIn: false, raw: '未检测到本机 codex.exe' };
    const value = {
      path: loc.path,
      source: loc.source,
      version,
      login,
    };
    metaCache = { at: now, value };
    return value;
  }

  async function refreshRateLimits(codexPath, force = false) {
    const now = nowFn();
    if (!force && rpcCache.value && now - rpcCache.at < RATE_LIMIT_TTL_MS) {
      return rpcCache;
    }
    if (rpcInFlight) {
      return rpcInFlight;
    }
    rpcInFlight = (async () => {
      try {
        const value = await fetchLimitsFn(codexPath);
        rpcCache = { at: nowFn(), value, error: null };
      } catch (err) {
        rpcCache = {
          at: rpcCache.at,
          value: rpcCache.value,
          error: err?.message || String(err),
        };
      } finally {
        rpcInFlight = null;
      }
      return rpcCache;
    })();
    return rpcInFlight;
  }

  async function getStatus({ force = false } = {}) {
    const meta = getCodexMeta(force);
    const [processes, listed] = await Promise.all([
      inspectProcFn(),
      listSessionsFn({ codexHome, now: nowFn() }),
    ]);

    let rpcResult = { value: null, error: null, at: 0 };
    if (meta.path && meta.login.loggedIn) {
      rpcResult = await refreshRateLimits(meta.path, force);
    }

    // Quota snapshots can come from any client, including Desktop.
    const fallback = rpcResult.error || !rpcResult.value
      ? (await scanSessionsFn({ codexHome })).fallbackRateLimits
      : null;
    const rateLimits = fallback || rpcResult.value || null;
    const now = nowFn();
    const processError = deps.readOnly ? '独立预览模式只读。' : processBlockedReason(processes);
    const sessions = [...sessionsById(listed.sessions).values()]
      .filter((s) => s && !s.archived && isExecSession(s))
      .map((s) => monitorSession(s, now, processError))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const workState = summarizeWorkState({
      loginStatus: meta.login,
      processes,
      sessionScan: { activeSessions: sessions.filter((s) => s.isActive) },
    });

    return {
      ok: true,
      fetchedAt: nowFn(),
      codex: {
        installed: Boolean(meta.path),
        path: meta.path,
        source: meta.source,
        version: meta.version,
        loggedIn: Boolean(meta.login.loggedIn),
        loginText: meta.login.raw,
      },
      workState,
      rateLimits,
      rpcError: rpcResult.error,
      rpcUpdatedAt: rpcResult.at || null,
      processes: {
        desktopRunning: Boolean(processes.desktopRunning),
        activeCliJobs: processes.activeCliJobs || [],
        totalCodexProcesses: (processes.rawProcesses || []).length,
      },
      sessions,
    };
  }

  async function consumeResetCredit({ confirm = false, creditId = null, idempotencyKey = null } = {}) {
    if (deps.readOnly) return { ok: false, outcome: 'standaloneReadOnly', message: '独立预览模式只读。' };
    if (confirm !== true) {
      return {
        ok: false,
        outcome: 'confirmationRequired',
        message: '缺少显式确认参数（confirm: true），已拦截以防误消耗重置卡。',
      };
    }

    const meta = getCodexMeta(true);
    if (!meta.path) {
      return { ok: false, outcome: 'notFound', message: '未找到本机 codex.exe。' };
    }
    if (!meta.login.loggedIn) {
      return { ok: false, outcome: 'notLoggedIn', message: 'Codex 未登录，请先登录后重试。' };
    }

    const consume = await consumeCreditFn(meta.path, { creditId, idempotencyKey });
    // Invalidate cache and return immediately so slow post-redeem status reads never time out the redeem response
    rpcCache = { at: 0, value: null, error: null };

    return consume;
  }

  async function deleteExecSessions({ confirm, id, scope, ids } = {}) {
    if (deps.readOnly) return cleanupRejected('standaloneReadOnly', '独立预览模式只读。');
    if (confirm !== true) return cleanupRejected('confirmationRequired', '请先确认删除会话（confirm: true）。');
    if (cleanupBusy) return cleanupRejected('busy', '正在清理会话，请勿重复提交。');
    const batch = scope === 'idle';
    if ((batch && id !== undefined) || (!batch && (scope !== undefined || ids !== undefined))) {
      return cleanupRejected('invalidScope', '请指定单条会话或清理闲置，不能混用。');
    }
    if (!batch && (typeof id !== 'string' || !isValidSessionUuid(id))) {
      return cleanupRejected('invalidId', '会话 UUID 无效。');
    }
    if (batch && (!Array.isArray(ids) || !ids.length || !ids.every(isValidSessionUuid))) {
      return cleanupRejected('invalidId', '请提供已确认的会话 UUID 列表。');
    }

    const preview = batch ? [...new Set(ids.map(v => v.toLowerCase()))] : [id.toLowerCase()];
    const results = [];
    let reclaimedBytes = 0;
    cleanupBusy = true;
    try {
      const listed = await listSessionsFn({ codexHome, now: nowFn() });
      const now = nowFn();
      const index = sessionsById(listed.sessions);
      let codexPath;
      for (const candidateId of preview) {
        const candidate = index.get(candidateId);
        const blocked = execDeleteBlockedReason(candidate, now);
        if (blocked) {
          if (!batch) return cleanupRejected(candidate ? 'blocked' : 'notFound', blocked);
          results.push({ id: candidateId, ok: false, error: blocked });
          continue;
        }
        codexPath ||= locateFn().path;
        if (!codexPath) return cleanupRejected('notFound', '未找到本机 codex.exe。');
        const { target, error: reason } = await recheckSession(listed, candidate, {
          codexHome, now: nowFn, list: listSessionsFn, inspect: inspectProcFn,
        });
        if (reason) {
          if (!batch) return cleanupRejected('blocked', reason);
          results.push({ id: candidate.id, ok: false, error: reason });
          continue;
        }
        try {
          await execFileFn(codexPath, ['delete', '--force', target.id], {
            windowsHide: true, timeout: 15_000, env: { ...process.env, CODEX_HOME: codexHome },
          });
          results.push({ id: target.id, ok: true });
          reclaimedBytes += target.sizeBytes || 0;
        } catch (err) {
          results.push({ id: target.id, ok: false, error: err.message });
        }
      }
      const deletedCount = results.filter((r) => r.ok).length;
      const failedCount = results.length - deletedCount;
      return {
        ok: !failedCount, outcome: failedCount ? 'deleteFailed' : 'deleted',
        deletedCount, failedCount, reclaimedBytes, results,
        message: `已删除 ${deletedCount} 条 CLI 会话${failedCount ? `，未删除 ${failedCount} 条，请刷新核对` : ''}。`,
      };
    } catch {
      const deletedCount = results.filter((r) => r.ok).length;
      return {
        ...cleanupRejected('cleanupFailed', `清理中断，已删除 ${deletedCount} 条，请刷新后重试。`),
        results, deletedCount, reclaimedBytes, failedCount: results.length - deletedCount,
      };
    } finally {
      cleanupBusy = false;
    }
  }

  return { getStatus, consumeResetCredit, deleteExecSessions };
}

export function registerMonitorRoutes(app, ResponseCtor, service) {
  // The SDK can run without its optional UI token and only passes parsed data to handlers.
  const writeToken = randomUUID();
  const authorized = data => data?.writeToken === writeToken && Object.hasOwn(data, 'writeToken');
  const forbidden = { ok: false, outcome: 'forbidden', message: '请重新打开面板后再操作。' };
  app.page('/', () => {
    const html = readFileSync(HTML_PATH, 'utf8').replace('__CM_WRITE_TOKEN__', writeToken);
    return new ResponseCtor(html, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: NO_STORE_HEADERS,
    });
  });

  app.api(
    '/api/status',
    async (params) => {
      const force = params?.force === '1' || params?.force === 'true' || params?.force === true;
      return service.getStatus({ force });
    },
    'GET'
  );

  app.api(
    '/api/refresh',
    async data => authorized(data) ? service.getStatus({ force: true }) : forbidden,
    'POST'
  );

  app.api(
    '/api/sessions/cleanup',
    async (data) => {
      if (data?.confirm !== true || !Object.hasOwn(data, 'confirm')) return cleanupRejected('confirmationRequired', '请先确认删除会话。');
      if (!authorized(data)) return cleanupRejected(forbidden.outcome, forbidden.message);
      return service.deleteExecSessions({ confirm: true, id: data.id, scope: data.scope, ids: data.ids });
    },
    'POST'
  );

  app.api(
    '/api/reset-credit/consume',
    async (data) => {
      if (!authorized(data)) return forbidden;
      return service.consumeResetCredit({
        confirm: data?.confirm === true && Object.hasOwn(data, 'confirm'),
        creditId: data?.creditId || null,
        idempotencyKey: data?.idempotencyKey || null,
      });
    },
    'POST'
  );
}

async function loadSidecarSdk() {
  try {
    return await import('sidecar_sdk');
  } catch {
    const fallbackPath = join(homedir(), '.gemini', 'config', 'node_modules', 'sidecar_sdk', 'index.mjs');
    if (existsSync(fallbackPath)) {
      return await import(pathToFileURL(fallbackPath).href);
    }
    throw new Error('Cannot locate sidecar_sdk');
  }
}

function startHostWatchdog(lsAddress, onShutdown) {
  if (!lsAddress) return () => {};
  const url = /^https?:\/\//i.test(lsAddress)
    ? `${lsAddress.replace(/\/+$/, '')}/healthz`
    : `http://${lsAddress}/healthz`;
  let failures = 0;
  const timer = setInterval(async () => {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) {
        failures = 0;
        return;
      }
      failures++;
    } catch {
      failures++;
    }
    if (failures >= 3) {
      clearInterval(timer);
      onShutdown();
    }
  }, 5000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function startStandalone(port = 43219) {
  const service = createMonitorService({ readOnly: true });
  const server = createServer(async (req, res) => {
    const host = req.headers.host;
    if (!['127.0.0.1', 'localhost'].some(name => host === `${name}:${server.address().port}`) || !req.url.startsWith('/')) {
      res.writeHead(400).end();
      return;
    }
    const url = new URL('http://' + host + req.url);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE_HEADERS });
      res.end(readFileSync(HTML_PATH, 'utf8'));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end('window.sidecar = { readOnly: true, fetch: (u, o) => fetch(u, o) };');
      return;
    }
    if (req.method === 'POST' && ['/api/reset-credit/consume', '/api/sessions/cleanup'].includes(url.pathname)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, outcome: 'standaloneReadOnly', message: '独立预览模式只读，请在 Antigravity 侧边栏中操作。' }));
      return;
    }
    req.resume();
    req.on('end', async () => {
      try {
        if (req.method !== 'GET' && req.headers.origin !== 'http://' + host) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin write request' }));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/status') {
          const out = await service.getStatus({ force: url.searchParams.get('force') === '1' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(out));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/refresh') {
          const out = await service.getStatus({ force: true });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(out));
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`[codex-monitor standalone] http://127.0.0.1:${server.address().port}`);
  });
  return server;
}

async function startSidecar() {
  if (process.argv.includes('--standalone')) {
    const portIdx = process.argv.indexOf('--port');
    const port = portIdx >= 0 ? Number(process.argv[portIdx + 1]) || 43219 : 43219;
    await startStandalone(port);
    return;
  }

  const { SidecarApp, Response } = await loadSidecarSdk();
  const app = new SidecarApp();
  const service = createMonitorService();
  registerMonitorRoutes(app, Response, service);

  let closing = false;
  let stopWatchdog = () => {};
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    stopWatchdog();
    try {
      await app.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  stopWatchdog = startHostWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);

  await app.run();
}

const isEntry =
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isEntry) {
  startSidecar().catch((err) => {
    console.error('[local-codex-cli sidecar] failed:', err?.message || err);
    process.exit(1);
  });
}
