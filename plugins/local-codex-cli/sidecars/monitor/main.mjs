import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  inspectCodexProcesses,
  scanCodexSessions,
  summarizeWorkState,
} from '../../lib/work-status.mjs';
import { startDockInjector } from './dock_injector.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HTML_PATH = join(__dirname, 'index.html');
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Referrer-Policy': 'no-referrer',
};

const RATE_LIMIT_TTL_MS = 60_000;
const META_TTL_MS = 120_000;

export function createMonitorService(deps = {}) {
  const locateFn = deps.findCodexExecutable || findCodexExecutable;
  const versionFn = deps.getCodexVersion || getCodexVersion;
  const loginFn = deps.getCodexLoginStatus || getCodexLoginStatus;
  const fetchLimitsFn = deps.fetchCodexRateLimits || fetchCodexRateLimits;
  const consumeCreditFn = deps.consumeCodexResetCredit || consumeCodexResetCredit;
  const inspectProcFn = deps.inspectCodexProcesses || inspectCodexProcesses;
  const scanSessionsFn = deps.scanCodexSessions || scanCodexSessions;
  const nowFn = deps.now || Date.now;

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
    const [processes, sessionScan] = await Promise.all([
      inspectProcFn(),
      Promise.resolve(scanSessionsFn()),
    ]);

    let rpcResult = { value: null, error: null, at: 0 };
    if (meta.path && meta.login.loggedIn) {
      rpcResult = await refreshRateLimits(meta.path, force);
    }

    const rateLimits = rpcResult.value || sessionScan.fallbackRateLimits || null;
    const workState = summarizeWorkState({
      loginStatus: meta.login,
      processes,
      sessionScan,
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
      sessions: sessionScan.sessions || [],
    };
  }

  async function consumeResetCredit({ confirm = false, creditId = null, idempotencyKey = null } = {}) {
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

  return { getStatus, consumeResetCredit };
}

export function registerMonitorRoutes(app, ResponseCtor, service, dock = null) {
  app.page('/', () => {
    const html = readFileSync(HTML_PATH, 'utf8');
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
    async () => {
      return service.getStatus({ force: true });
    },
    'POST'
  );

  app.api(
    '/api/reset-credit/consume',
    async (data) => {
      return service.consumeResetCredit({
        confirm: data?.confirm === true,
        creditId: data?.creditId || null,
        idempotencyKey: data?.idempotencyKey || null,
      });
    },
    'POST'
  );

  app.api(
    '/api/dock/toggle',
    async (data) => {
      if (!dock || typeof dock.toggleDock !== 'function') {
        return { ok: false, error: '右侧栏停靠注入器未运行（需要宿主开启调试端口）' };
      }
      const desired = typeof data?.open === 'boolean' ? data.open : undefined;
      return dock.toggleDock(desired);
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

async function startStandalone(port = 43219) {
  const service = createMonitorService();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE_HEADERS });
      res.end(readFileSync(HTML_PATH, 'utf8'));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end('window.sidecar = { fetch: (u, o) => fetch(u, o) };');
      return;
    }
    let body = '';
    req.setEncoding('utf8').on('data', (c) => { body += c; });
    req.on('end', async () => {
      try {
        const origin = String(req.headers.origin || '');
        const isLoopbackOrigin =
          !origin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin);
        if (req.method !== 'GET' && !isLoopbackOrigin) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin write request' }));
          return;
        }
        const data = body ? JSON.parse(body) : {};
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
        if (req.method === 'POST' && url.pathname === '/api/dock/toggle') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, unsupported: true, error: '独立预览模式不支持主窗口停靠' }));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/reset-credit/consume') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, outcome: 'standaloneReadOnly', message: '独立预览模式不支持兑换重置卡，请在 Antigravity 侧边栏中使用。' }));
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
    console.log(`[codex-monitor standalone] http://127.0.0.1:${port}`);
  });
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
  const dock = startDockInjector(service);
  registerMonitorRoutes(app, Response, service, dock);

  let closing = false;
  let stopWatchdog = () => {};
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    stopWatchdog();
    try {
      await dock.stop();
    } catch {
      // ignore
    }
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
