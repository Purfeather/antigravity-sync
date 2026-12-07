import { cdp } from './shared.mjs';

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

export {
  openUsageMonitorPaneInHost,
  showScriptOutputInHostChat,
  queryHostSideQuestions,
  openSideQuestionInHost,
  getLiveTasksCdpFallback,
};
