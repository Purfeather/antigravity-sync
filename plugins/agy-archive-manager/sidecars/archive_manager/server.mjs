import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArchiveManagerCore, PARENT_FILTERS } from './core.mjs';
import { buildSharedHtml } from './ui_shared.mjs';
import { startSettingsInjector } from './settings_injector.mjs';

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => {
      if (chunks.length === 0) return resolveBody({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolveBody(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
  });
}

export function createArchiveHttpServer(core, options = {}) {
  const uiHtml = buildSharedHtml({ isMcp: false });
  const requiredToken = options.token ?? process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ?? '';

  return createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = req.method;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const sendJson = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };

    try {
      if ((pathname === '/' || pathname === '/ui.html') && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(uiHtml);
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (requiredToken) {
          const provided = req.headers['x-sidecar-token'] || url.searchParams.get('token') || '';
          if (provided !== requiredToken) {
            return sendJson(401, { error: 'Unauthorized: invalid sidecar token' });
          }
        }

        if (pathname === '/api/archived' && method === 'GET') {
          return sendJson(200, await core.listArchivedConversations());
        }
        if (pathname === '/api/subagents' || pathname === '/api/subagents/preview' || pathname === '/api/subagents/delete') {
          const body = method === 'POST' ? await readJsonBody(req) : {};
          const params = url.searchParams;
          const minAgeHours = method === 'GET' && params.has('minAgeHours')
            ? Number(params.get('minAgeHours') || NaN) : body.minAgeHours;
          const includeSdk = method === 'GET' ? params.get('includeSdk') !== 'false' : body.includeSdk;
          const parentStatus = method === 'GET' ? params.get('parentStatus') ?? undefined : body.parentStatus;
          const skip = method === 'GET' ? params.get('skipActiveParents') : null;
          const skipActiveParents = skip === null ? body.skipActiveParents : skip === 'true';
          if ((minAgeHours !== undefined && (!Number.isFinite(minAgeHours) || minAgeHours < 0)) ||
              (parentStatus !== undefined && !PARENT_FILTERS.includes(parentStatus)) ||
              (skip !== null && !['true', 'false'].includes(skip)) ||
              (skipActiveParents !== undefined && typeof skipActiveParents !== 'boolean') ||
              (includeSdk !== undefined && typeof includeSdk !== 'boolean')) {
            return sendJson(400, { error: 'Invalid subagent options' });
          }
          const options = { minAgeHours, includeSdk };
          if (pathname === '/api/subagents' && method === 'GET') {
            return sendJson(200, await core.listSubagentSessions({ ...options, parentStatus, skipActiveParents }));
          }
          if (pathname === '/api/subagents/preview' && (method === 'GET' || method === 'POST')) {
            return sendJson(200, await core.previewSubagentCleanup({ ...options, parentStatus, skipActiveParents, ids: body.ids }));
          }
          if (pathname === '/api/subagents/delete' && method === 'POST') {
            if (!Array.isArray(body.ids)) return sendJson(400, { error: 'Expected ids array' });
            return sendJson(200, await core.deleteSubagentSessions(body.ids, {
              ...options, expectedKinds: body.expectedKinds, expectedParentStatuses: body.expectedParentStatuses,
              expectedParentIds: body.expectedParentIds,
            }));
          }
        }
        if (pathname === '/api/unarchive' && method === 'POST') {
          const body = await readJsonBody(req);
          return sendJson(200, await core.unarchiveConversations(body.ids || []));
        }
        if (pathname === '/api/delete' && method === 'POST') {
          const body = await readJsonBody(req);
          return sendJson(200, await core.deleteConversations(body.ids || []));
        }
        if (pathname === '/api/settings') {
          if (method === 'GET') return sendJson(200, core.getSettings());
          if (method === 'POST') return sendJson(200, core.updateSettings(await readJsonBody(req)));
        }
        if (pathname === '/api/cleanup/preview' && method === 'GET') {
          return sendJson(200, await core.getAutoCleanupPreview());
        }
        if (pathname === '/api/cleanup/run' && method === 'POST') {
          return sendJson(200, await core.runAutoCleanup(true));
        }
        if (pathname === '/api/cleanup/logs' && method === 'GET') {
          return sendJson(200, core.getCleanupLogs());
        }
      }

      sendJson(404, { error: 'Not Found' });
    } catch (err) {
      console.error('[archive-manager server] request error:', err);
      sendJson(500, { error: err.message });
    }
  });
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const core = new ArchiveManagerCore();
  const envPort = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '', 10);
  let server = null;

  if (Number.isFinite(envPort) && envPort > 0) {
    server = createArchiveHttpServer(core);
    server.listen(envPort, '127.0.0.1', () => {
      console.log(`[archive-manager] Sidecar HTTP server listening on http://127.0.0.1:${envPort}`);
    });
  }

  const cleanupTimer = setInterval(async () => {
    try {
      const res = await core.checkScheduledCleanup();
      if (res?.triggered) {
        console.log(`[archive-manager] Scheduled cleanup: deleted ${res.details?.deletedCount || 0} archives, moved ${res.subagents?.trashedCount || 0} subagents to the Recycle Bin.`);
        if (res.subagents?.failed.length || res.subagents?.indexWarnings.length) {
          console.warn('[archive-manager] Subagent recycle or index warnings. See cleanup logs.');
        }
      }
    } catch (err) {
      console.error('[archive-manager] Scheduled cleanup failed:', err.message);
    }
  }, 15 * 60 * 1000);

  const injector = startSettingsInjector(core);

  const shutdown = async () => {
    clearInterval(cleanupTimer);
    await injector.stop();
    if (server) server.close(() => process.exit(0));
    else process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
