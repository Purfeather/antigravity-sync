import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';

export const DOCK_VERSION = '1.2.0';
const DEFAULT_PORT_FILE = join(process.env.APPDATA || '', 'Antigravity', 'DevToolsActivePort');

function loopbackGetJson(port, urlPath, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: Number(port),
        path: urlPath,
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(body));
            } catch (err) {
              reject(err);
            }
          } else {
            reject(new Error(`HTTP ${res.statusCode}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

/**
 * Strictly accept only Antigravity loopback Hub/Desktop page targets (never external web pages).
 */
export function isTrustedAntigravityTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl || typeof target.url !== 'string') {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(target.url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

export function buildDockInjectionScript(nonce = '') {
  return `(() => {
  const VERSION = ${JSON.stringify(DOCK_VERSION)};
  const RPC_NONCE = ${JSON.stringify(String(nonce || ''))};
  if (window.__codexMonitorDockVersion === VERSION && window.__codexMonitorDockActive) {
    return 'already_active';
  }
  if (typeof window.__codexMonitorDockDispose === 'function') {
    try { window.__codexMonitorDockDispose(); } catch {}
  }

  window.__codexMonitorRpcCallbacks = window.__codexMonitorRpcCallbacks || {};

  const WIDTH_KEY = 'cmPinnedDockWidth';
  const OPEN_KEY = 'cmPinnedDockOpen';
  const TAB_KEY = 'cmPinnedDockTab';
  const MIN_W = 250;
  const MAX_W = 480;
  const DEFAULT_W = 310;

  let dockWidth = DEFAULT_W;
  let dockOpen = false;
  let activeTab = 'overview';
  let latestData = null;
  let pendingCredit = null;
  let pendingAttemptKey = null;
  let lastModalOpener = null;
  let busy = false;
  let rpcSeq = 1;
  let disposed = false;
  let syncRaf = 0;
  let cachedToolbar = null;

  try {
    const sw = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(sw) && sw >= MIN_W && sw <= MAX_W) dockWidth = Math.round(sw);
    dockOpen = localStorage.getItem(OPEN_KEY) === '1';
    const st = localStorage.getItem(TAB_KEY);
    if (st === 'overview' || st === 'resets' || st === 'sessions') activeTab = st;
  } catch {}

  const LOGO_SVG = '<svg viewBox="0 0 64 64" fill="none" width="16" height="16" aria-hidden="true"><rect x="3" y="3" width="58" height="58" rx="16" fill="#0F172A"/><rect x="4" y="4" width="56" height="56" rx="15" stroke="#38BDF8" stroke-opacity="0.45" stroke-width="2.5"/><circle cx="32" cy="32" r="18" stroke="#1E293B" stroke-width="5"/><path d="M32 14 A18 18 0 1 1 16.4 41" stroke="#38BDF8" stroke-width="5" stroke-linecap="round"/><path d="M24 27 L29 32 L24 37" stroke="#F8FAFC" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M33 37 H41" stroke="#34D399" stroke-width="3" stroke-linecap="round"/></svg>';
  const REFRESH_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7"/><path d="M13.5 2.8v2.6h-2.6"/></svg>';
  const PIN_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4h8"/><path d="M9.5 4v6L6.5 13.5V15h11v-1.5L14.5 10V4"/><path d="M12 15v6"/></svg>';
  const COLLAPSE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 11-5-5-5 5"/><path d="m17 18-5-5-5 5"/></svg>';

  const STYLE_ID = 'cm-pinned-dock-style';
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = \`
    .cm-dock-toolbar-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      margin-right: 4px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--muted-foreground, #9aa3b2);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .cm-dock-toolbar-btn:hover {
      background: color-mix(in srgb, var(--foreground, #fff) 8%, transparent);
      color: var(--foreground, #eef1f6);
    }
    .cm-dock-toolbar-btn svg {
      width: 16px;
      height: 16px;
      display: block;
    }

    .cm-pinned-dock {
      position: relative;
      order: 98;
      flex: 0 0 var(--cm-dock-w, 310px);
      width: var(--cm-dock-w, 310px);
      min-width: 240px;
      max-width: 480px;
      height: 100%;
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      overflow: hidden;
      z-index: 12;
      color: var(--foreground, #eef1f6);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.45;
      background: var(--sidebar, var(--background, #0f1115));
      border-left: 1px solid var(--border, rgba(128, 128, 128, 0.16));
    }
    .cm-pinned-dock.is-inset {
      padding: var(--cm-dock-inset-top, 46px) var(--card-gap, 8px) var(--card-gap, 8px) 4px;
      border-left: 0;
      background: var(--shell-canvas, var(--sidebar, var(--background, #0f1115)));
    }
    html[data-cm-dock-dragging="1"] {
      cursor: col-resize !important;
      user-select: none !important;
    }
    html[data-cm-dock-dragging="1"] iframe {
      pointer-events: none !important;
    }

    .cm-dock-resizer {
      position: absolute;
      top: 0;
      left: -3px;
      width: 7px;
      height: 100%;
      cursor: col-resize;
      z-index: 30;
      background: transparent;
      transition: background 140ms ease;
    }
    .cm-pinned-dock.is-inset .cm-dock-resizer {
      top: var(--cm-dock-inset-top, 46px);
      bottom: var(--card-gap, 8px);
      height: auto;
      left: -2px;
    }
    .cm-dock-resizer:hover,
    html[data-cm-dock-dragging="1"] .cm-dock-resizer {
      background: color-mix(in srgb, #38bdf8 40%, transparent);
    }

    .cm-dock-head {
      height: 36px;
      min-height: 36px;
      padding: 0 8px 0 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.14));
      background: var(--sidebar, var(--background, #0f1115));
      flex-shrink: 0;
    }
    .cm-pinned-dock.is-inset .cm-dock-head {
      border: 1px solid var(--card-edge, var(--border, rgba(128, 128, 128, 0.16)));
      border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.14));
      border-radius: var(--card-radius, 12px) var(--card-radius, 12px) 0 0;
    }
    .cm-dock-title-wrap {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .cm-dock-title {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--foreground, #eef1f6);
      white-space: nowrap;
    }
    .cm-dock-pin-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 5px;
      color: #38bdf8;
      background: color-mix(in srgb, #38bdf8 16%, transparent);
    }
    .cm-dock-head-actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }
    .cm-dock-hbtn {
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--muted-foreground, #9aa3b2);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .cm-dock-hbtn:hover:not(:disabled) {
      background: color-mix(in srgb, var(--foreground, #fff) 8%, transparent);
      color: var(--foreground, #eef1f6);
    }
    .cm-dock-hbtn.spinning svg { animation: cmSpin 0.8s linear infinite; }
    @keyframes cmSpin { to { transform: rotate(360deg); } }

    .cm-dock-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 10px 13px 16px;
      background: var(--sidebar, var(--background, #0f1115));
    }
    .cm-pinned-dock.is-inset .cm-dock-body {
      border: 1px solid var(--card-edge, var(--border, rgba(128, 128, 128, 0.16)));
      border-top: 0;
      border-radius: 0 0 var(--card-radius, 12px) var(--card-radius, 12px);
    }

    .cm-dock-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 10px;
    }
    .cm-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      border: 1px solid var(--border, rgba(128, 128, 128, 0.18));
      background: color-mix(in srgb, var(--foreground, #fff) 4%, transparent);
      color: var(--muted-foreground, #9aa3b2);
      white-space: nowrap;
    }
    .cm-pill.clickable { cursor: pointer; }
    .cm-pill.plan {
      text-transform: uppercase;
      color: #38bdf8;
      border-color: color-mix(in srgb, #38bdf8 34%, transparent);
      background: color-mix(in srgb, #38bdf8 12%, transparent);
    }
    .cm-pill.good {
      color: #34d399;
      border-color: color-mix(in srgb, #34d399 34%, transparent);
      background: color-mix(in srgb, #34d399 11%, transparent);
    }
    .cm-pill.danger {
      color: #f87171;
      border-color: color-mix(in srgb, #f87171 38%, transparent);
      background: color-mix(in srgb, #f87171 12%, transparent);
    }
    .cm-dot {
      width: 6.5px;
      height: 6.5px;
      border-radius: 50%;
      background: currentColor;
      flex-shrink: 0;
    }
    .cm-pill.working .cm-dot { animation: cmPulse 1.5s ease-in-out infinite; }
    @keyframes cmPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }

    .cm-tabs {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.16));
      margin-bottom: 2px;
    }
    .cm-tab {
      position: relative;
      border: 0;
      background: transparent;
      color: var(--muted-foreground, #9aa3b2);
      font-size: 12px;
      font-weight: 500;
      padding: 7px 4px 8px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    .cm-tab:hover { color: var(--foreground, #eef1f6); }
    .cm-tab.active { color: var(--foreground, #eef1f6); font-weight: 600; }
    .cm-tab.active::after {
      content: "";
      position: absolute;
      left: 16%;
      right: 16%;
      bottom: -1px;
      height: 2px;
      border-radius: 2px;
      background: var(--foreground, #eef1f6);
    }
    .cm-tab-cnt {
      font-size: 10px;
      padding: 0 5px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--foreground, #fff) 9%, transparent);
      font-variant-numeric: tabular-nums;
    }

    .cm-sec {
      padding: 11px 0;
      border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.14));
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .cm-sec:last-child { border-bottom: 0; }
    .cm-sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      color: var(--muted-foreground, #9aa3b2);
      font-variant-numeric: tabular-nums;
    }
    .cm-env-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
    }
    .cm-muted { color: var(--muted-foreground, #9aa3b2); }
    .cm-big-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      font-variant-numeric: tabular-nums;
    }
    .cm-big-pct { font-size: 14px; font-weight: 650; }
    .cm-bar {
      width: 100%;
      height: 5px;
      border-radius: 999px;
      background: var(--border, rgba(128, 128, 128, 0.18));
      overflow: hidden;
    }
    .cm-bar-fill { height: 100%; border-radius: 999px; transition: width 300ms ease; }
    .cm-kv {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .cm-kv-l {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      color: var(--muted-foreground, #9aa3b2);
    }
    .cm-sq { width: 7px; height: 7px; border-radius: 2px; flex-shrink: 0; }
    .cm-link {
      border: 0;
      background: transparent;
      padding: 4px 0 0;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      font-weight: 500;
      color: var(--foreground, #eef1f6);
      cursor: pointer;
    }
    .cm-link:hover { color: #38bdf8; }
    .cm-item { display: flex; flex-direction: column; gap: 2px; padding: 3px 0; }
    .cm-item-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .cm-item-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 12px;
      font-weight: 500;
    }
    .cm-item-title span:last-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .cm-item-sub {
      padding-left: 13px;
      font-size: 11px;
      color: var(--muted-foreground, #9aa3b2);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cm-reset-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 0;
      border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.14));
    }
    .cm-reset-row:last-child { border-bottom: 0; }
    .cm-btn {
      height: 26px;
      padding: 0 9px;
      border-radius: 7px;
      border: 1px solid color-mix(in srgb, #38bdf8 42%, transparent);
      background: color-mix(in srgb, #38bdf8 15%, transparent);
      color: #38bdf8;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    .cm-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .cm-btn.ghost {
      border-color: var(--border, rgba(128, 128, 128, 0.2));
      background: transparent;
      color: var(--foreground, #eef1f6);
    }
    .cm-btn.danger {
      border-color: color-mix(in srgb, #f87171 45%, transparent);
      background: color-mix(in srgb, #f87171 16%, transparent);
      color: #f87171;
    }
    .cm-toast {
      padding: 7px 9px;
      border-radius: 8px;
      font-size: 11.5px;
      margin-bottom: 8px;
      border: 1px solid var(--border, rgba(128, 128, 128, 0.2));
    }
    .cm-toast.good { color: #34d399; border-color: color-mix(in srgb, #34d399 40%, transparent); background: color-mix(in srgb, #34d399 10%, transparent); }
    .cm-toast.warn { color: #fbbf24; border-color: color-mix(in srgb, #fbbf24 40%, transparent); background: color-mix(in srgb, #fbbf24 10%, transparent); }
    .cm-toast.danger { color: #f87171; border-color: color-mix(in srgb, #f87171 40%, transparent); background: color-mix(in srgb, #f87171 10%, transparent); }

    .cm-modal-bg {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.56);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 9999;
      padding: 16px;
    }
    .cm-modal-bg.open { display: flex; }
    .cm-modal {
      width: 100%;
      max-width: 340px;
      background: var(--sidebar, var(--background, #14171d));
      color: var(--foreground, #eef1f6);
      border: 1px solid var(--border, rgba(128, 128, 128, 0.22));
      border-radius: 13px;
      padding: 15px;
      display: flex;
      flex-direction: column;
      gap: 11px;
      box-shadow: 0 20px 44px rgba(0, 0, 0, 0.5);
    }
    .cm-modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
  \`;

  function rpcCall(endpoint, method = 'GET', data = {}, timeoutMs = 18000) {
    return new Promise((resolve, reject) => {
      if (typeof window.__codexMonitorDockRpc !== 'function') {
        reject(new Error('RPC binding unavailable'));
        return;
      }
      const callId = 'cm_' + Date.now() + '_' + (rpcSeq++);
      const timer = setTimeout(() => {
        delete window.__codexMonitorRpcCallbacks[callId];
        reject(new Error('RPC_TIMEOUT'));
      }, timeoutMs);
      window.__codexMonitorRpcCallbacks[callId] = {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      try {
        window.__codexMonitorDockRpc(JSON.stringify({ nonce: RPC_NONCE, callId, endpoint, method, data }));
      } catch (err) {
        clearTimeout(timer);
        delete window.__codexMonitorRpcCallbacks[callId];
        reject(err);
      }
    });
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function toneColor(remPct) {
    if (remPct <= 10) return '#f87171';
    if (remPct <= 25) return '#fbbf24';
    if (remPct <= 60) return '#38bdf8';
    return '#34d399';
  }
  function fmtCountdown(tsMs) {
    if (!tsMs) return '未知';
    const diff = tsMs - Date.now();
    if (diff <= 0) return '即将重置';
    const mins = Math.floor(diff / 60000);
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    if (d > 0) return d + '天 ' + h + '小时';
    if (h > 0) return h + '小时 ' + m + '分';
    return m + '分钟';
  }
  function fmtDateTime(tsMs) {
    if (!tsMs) return '—';
    const d = new Date(tsMs);
    const p = (n) => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtDateOnly(tsMs) {
    if (!tsMs) return '—';
    const d = new Date(tsMs);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function fmtRelative(tsMs) {
    if (!tsMs) return '—';
    const sec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
    if (sec < 10) return '刚刚';
    if (sec < 60) return sec + '秒前';
    const min = Math.floor(sec / 60);
    if (min < 60) return min + '分钟前';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + '小时前';
    return Math.floor(hr / 24) + '天前';
  }
  function fmtTokens(n) {
    if (n == null || !Number.isFinite(Number(n))) return '';
    const v = Number(n);
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M tok';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K tok';
    return v + ' tok';
  }
  function fmtElapsed(sec) {
    if (sec == null) return '';
    if (sec < 60) return sec + 's';
    return Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
  }

  // ── Mutual Exclusion Helpers (Zero Modification to Claude Studio) ──
  function findClaudeStudioDock() {
    return document.querySelector('[data-testid="ag-cs-pinned-dock"], .ag-cs-pinned-dock');
  }

  function isClaudeStudioDockExpanded() {
    const csDock = findClaudeStudioDock();
    if (!csDock || !csDock.isConnected) return false;
    if (csDock.classList.contains('is-collapsed')) return false;
    const rect = csDock.getBoundingClientRect();
    return rect.width > 60 && rect.height > 60;
  }

  function collapseClaudeStudioDockIfOpen() {
    if (!isClaudeStudioDockExpanded()) return false;
    const collapseBtn = document.querySelector('.ag-cs-pinned-dock .ag-cs-dock-head button.ag-cs-dock-btn');
    if (collapseBtn && typeof collapseBtn.click === 'function') {
      collapseBtn.click();
      return true;
    }
    return false;
  }

  function findAuxSplit() {
    return document.querySelector('[data-testid="aux-pane-split"]');
  }

  function isVisibleRect(el) {
    if (!el || !el.isConnected || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findBestToolbar(split) {
    if (cachedToolbar && cachedToolbar.isConnected && isVisibleRect(cachedToolbar)) {
      return cachedToolbar;
    }
    cachedToolbar = null;
    const searchRoots = split ? [split, document] : [document];
    for (const root of searchRoots) {
      const toolbars = Array.from(root.querySelectorAll('[data-testid="pane-titlebar-toolbar"]'));
      for (const tb of toolbars) {
        if (isVisibleRect(tb)) {
          cachedToolbar = tb;
          return tb;
        }
      }
    }
    const toggleBtn = document.querySelector('[data-testid="toggle-aux-sidebar"]');
    if (toggleBtn && toggleBtn.parentElement && isVisibleRect(toggleBtn.parentElement)) {
      cachedToolbar = toggleBtn.parentElement;
      return cachedToolbar;
    }
    return null;
  }

  function findDirectChildAnchor(container, selector) {
    if (!container) return null;
    let node = container.querySelector(selector);
    while (node && node.parentElement && node.parentElement !== container) {
      node = node.parentElement;
    }
    return node && node.parentElement === container ? node : null;
  }

  // ── Build Dock & Toolbar Button & Modal ──
  const toolbarBtn = document.createElement('button');
  toolbarBtn.type = 'button';
  toolbarBtn.className = 'cm-dock-toolbar-btn';
  toolbarBtn.setAttribute('data-ag-no-i18n', '1');
  toolbarBtn.setAttribute('data-testid', 'cm-dock-toggle-btn');
  toolbarBtn.title = '展开 Codex Monitor 右侧栏（与 Claude Studio 互斥）';
  toolbarBtn.setAttribute('aria-label', '展开 Codex Monitor 右侧栏');
  toolbarBtn.innerHTML = LOGO_SVG;
  toolbarBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setDockOpen(true, { userAction: true });
  });

  const dockEl = document.createElement('div');
  dockEl.className = 'cm-pinned-dock';
  dockEl.setAttribute('data-ag-no-i18n', '1');
  dockEl.setAttribute('data-testid', 'cm-pinned-dock');

  const resizerEl = document.createElement('div');
  resizerEl.className = 'cm-dock-resizer';
  let dragging = false;
  let dragMove = null;
  let dragUp = null;

  function stopDragging() {
    if (!dragging && !dragMove && !dragUp) return;
    dragging = false;
    document.documentElement?.removeAttribute('data-cm-dock-dragging');
    if (dragMove) {
      window.removeEventListener('pointermove', dragMove, true);
      dragMove = null;
    }
    if (dragUp) {
      window.removeEventListener('pointerup', dragUp, true);
      window.removeEventListener('pointercancel', dragUp, true);
      dragUp = null;
    }
  }

  resizerEl.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    stopDragging();
    const startX = ev.clientX;
    const startW = dockWidth;
    dragging = true;
    document.documentElement.setAttribute('data-cm-dock-dragging', '1');
    dragMove = (me) => {
      if (!dragging) return;
      const next = Math.max(MIN_W, Math.min(MAX_W, Math.round(startW + (startX - me.clientX))));
      dockWidth = next;
      dockEl.style.setProperty('--cm-dock-w', next + 'px');
    };
    dragUp = () => {
      stopDragging();
      try { localStorage.setItem(WIDTH_KEY, String(dockWidth)); } catch {}
    };
    window.addEventListener('pointermove', dragMove, true);
    window.addEventListener('pointerup', dragUp, true);
    window.addEventListener('pointercancel', dragUp, true);
  });

  const headEl = document.createElement('div');
  headEl.className = 'cm-dock-head';
  headEl.innerHTML = \`
    <div class="cm-dock-title-wrap">
      \${LOGO_SVG}
      <span class="cm-dock-title">Codex Monitor</span>
      <span class="cm-dock-pin-badge" title="右侧独立栏（与 Claude Studio 互斥）">\${PIN_SVG}</span>
    </div>
    <div class="cm-dock-head-actions">
      <button type="button" class="cm-dock-hbtn" data-cm-refresh="1" title="强制刷新配额与状态">\${REFRESH_SVG}</button>
      <button type="button" class="cm-dock-hbtn" data-cm-collapse="1" title="收起 Codex Monitor 右侧栏">\${COLLAPSE_SVG}</button>
    </div>
  \`;
  const refreshBtn = headEl.querySelector('[data-cm-refresh]');
  const collapseBtn = headEl.querySelector('[data-cm-collapse]');
  refreshBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    loadStatus(true);
  });
  collapseBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setDockOpen(false, { userAction: true });
  });

  const bodyEl = document.createElement('div');
  bodyEl.className = 'cm-dock-body';
  bodyEl.innerHTML = \`
    <div class="cm-dock-pills" data-cm-pills></div>
    <div class="cm-toast" data-cm-toast style="display:none"></div>
    <div class="cm-tabs">
      <button type="button" class="cm-tab" data-cm-tab="overview">概览</button>
      <button type="button" class="cm-tab" data-cm-tab="resets">重置卡 <span class="cm-tab-cnt" data-cm-rcnt>0</span></button>
      <button type="button" class="cm-tab" data-cm-tab="sessions">会话</button>
    </div>
    <div data-cm-content><div class="cm-sec"><span class="cm-muted">正在读取 Codex 状态…</span></div></div>
  \`;

  dockEl.append(resizerEl, headEl, bodyEl);

  const modalBg = document.createElement('div');
  modalBg.className = 'cm-modal-bg';
  modalBg.setAttribute('data-ag-no-i18n', '1');
  modalBg.setAttribute('role', 'dialog');
  modalBg.setAttribute('aria-modal', 'true');
  modalBg.innerHTML = \`
    <div class="cm-modal">
      <div style="font-size:14px;font-weight:600;">确认使用重置卡？</div>
      <div data-cm-mdesc style="font-size:12.5px;"></div>
      <div data-cm-mwarn class="cm-toast warn" style="display:none;margin:0;"></div>
      <div class="cm-modal-actions">
        <button type="button" class="cm-btn ghost" data-cm-mcancel>取消</button>
        <button type="button" class="cm-btn danger" data-cm-mconfirm>确认兑换 1 张</button>
      </div>
    </div>
  \`;
  const modalCancelBtn = modalBg.querySelector('[data-cm-mcancel]');
  const modalConfirmBtn = modalBg.querySelector('[data-cm-mconfirm]');
  modalBg.addEventListener('click', (e) => { if (e.target === modalBg) closeModal(); });
  modalCancelBtn.addEventListener('click', closeModal);
  modalConfirmBtn.addEventListener('click', doConsumeCredit);
  const onModalKeyDown = (e) => {
    if (!modalBg.classList.contains('open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    } else if (e.key === 'Tab') {
      const focusables = [modalCancelBtn, modalConfirmBtn].filter((b) => !b.disabled);
      if (focusables.length < 2) {
        e.preventDefault();
        focusables[0]?.focus();
        return;
      }
      if (e.shiftKey && document.activeElement === focusables[0]) {
        e.preventDefault();
        focusables[1].focus();
      } else if (!e.shiftKey && document.activeElement === focusables[1]) {
        e.preventDefault();
        focusables[0].focus();
      }
    }
  };
  document.addEventListener('keydown', onModalKeyDown, true);
  document.body.appendChild(modalBg);

  function showToast(text, kind) {
    const el = bodyEl.querySelector('[data-cm-toast]');
    el.className = 'cm-toast ' + (kind || 'good');
    el.textContent = text;
    el.style.display = 'block';
  }

  function openModal(card, openerEl) {
    if (!pendingCredit || pendingCredit.id !== card.id) {
      pendingAttemptKey = (crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : (Date.now() + '-' + Math.random().toString(16).slice(2));
    }
    pendingCredit = card;
    lastModalOpener = openerEl || document.activeElement;
    const p = latestData?.rateLimits?.primary;
    const usedText = p ? '当前窗口已用 <strong>' + p.usedPercent + '%</strong>（剩余 <strong>' + p.remainingPercent + '%</strong>）。' : '';
    modalBg.querySelector('[data-cm-mdesc]').innerHTML =
      usedText + '<br/>将消耗 1 张「<strong>' + esc(card.title || 'Full reset') + '</strong>」（到期日 ' + esc(fmtDateOnly(card.expiresAt)) + '），此操作不可撤销。';
    const warn = modalBg.querySelector('[data-cm-mwarn]');
    if (p && p.usedPercent < 50) {
      warn.textContent = '提示：当前配额仅使用了 ' + p.usedPercent + '%，现在兑换可能较浪费（且官方在低消耗时可能返回 nothingToReset 拒绝重置）。';
      warn.style.display = 'block';
    } else {
      warn.style.display = 'none';
    }
    modalBg.classList.add('open');
    modalCancelBtn.focus();
  }

  function closeModal({ clearAttempt = true } = {}) {
    if (!modalBg.classList.contains('open') && !pendingCredit) return;
    modalBg.classList.remove('open');
    pendingCredit = null;
    if (clearAttempt) pendingAttemptKey = null;
    const restore = lastModalOpener;
    lastModalOpener = null;
    if (restore && restore.isConnected && typeof restore.focus === 'function') {
      try { restore.focus(); } catch {}
    }
  }

  async function doConsumeCredit() {
    if (!pendingCredit || busy) return;
    const card = pendingCredit;
    const key = pendingAttemptKey || ((crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : (Date.now() + '-' + Math.random().toString(16).slice(2)));
    busy = true;
    modalConfirmBtn.disabled = true;
    modalConfirmBtn.textContent = '兑换中…';
    try {
      const out = await rpcCall('/api/reset-credit/consume', 'POST', {
        confirm: true,
        creditId: card.id || null,
        idempotencyKey: key,
      }, 25000);
      busy = false;
      closeModal({ clearAttempt: true });
      showToast(
        out.message || (out.ok ? '重置卡已兑换' : '兑换未成功'),
        out.ok ? 'good' : (out.outcome === 'nothingToReset' ? 'warn' : 'danger')
      );
      if (latestData) renderData(latestData);
      void loadStatus(true);
    } catch (err) {
      busy = false;
      const isTimeout = err && err.message === 'RPC_TIMEOUT';
      closeModal({ clearAttempt: !isTimeout });
      showToast(
        isTimeout ? '兑换响应超时，正在核对最新配额状态（若重试将复用同一幂等键）…' : ('兑换失败：' + (err?.message || err)),
        isTimeout ? 'warn' : 'danger'
      );
      if (latestData) renderData(latestData);
      if (isTimeout) void loadStatus(true);
    } finally {
      busy = false;
      modalConfirmBtn.disabled = false;
      modalConfirmBtn.textContent = '确认兑换 1 张';
      if (latestData) renderData(latestData);
    }
  }

  function setTab(tab) {
    activeTab = tab;
    bodyEl.querySelectorAll('[data-cm-tab]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-cm-tab') === tab);
    });
    try { localStorage.setItem(TAB_KEY, tab); } catch {}
    if (latestData) renderData(latestData);
  }
  bodyEl.querySelectorAll('[data-cm-tab]').forEach((b) => {
    b.addEventListener('click', () => setTab(b.getAttribute('data-cm-tab')));
  });

  function renderData(data) {
    latestData = data;
    const ws = data.workState || { state: 'idle', label: '空闲', detail: '' };
    const rl = data.rateLimits;
    const rc = rl?.resetCredits;
    const avail = rc?.availableCount ?? 0;

    const pills = bodyEl.querySelector('[data-cm-pills]');
    const wsClass = ws.state === 'logged_out' ? 'danger' : (ws.state === 'working' ? 'good working' : 'good');
    pills.innerHTML =
      '<span class="cm-pill ' + wsClass + '"><span class="cm-dot"></span><span>' + esc(ws.label) + '</span></span>' +
      (rl?.planType ? '<span class="cm-pill plan">' + esc(rl.planType) + '</span>' : '') +
      (rc ? '<button type="button" class="cm-pill clickable ' + (avail > 0 ? 'good' : '') + '" data-cm-jump-resets>✦ ' + avail + ' 张重置卡</button>' : '');
    const jumpPill = pills.querySelector('[data-cm-jump-resets]');
    if (jumpPill) jumpPill.addEventListener('click', () => setTab('resets'));

    bodyEl.querySelector('[data-cm-rcnt]').textContent = rc ? String(avail) : '—';
    const content = bodyEl.querySelector('[data-cm-content]');

    if (activeTab === 'resets') {
      if (!rc) {
        content.innerHTML = '<div class="cm-sec"><div class="cm-sec-head"><span>重置卡清单</span></div><span class="cm-muted">点击顶部刷新拉取实时重置卡。</span></div>';
        return;
      }
      if (!avail || !rc.credits?.length) {
        content.innerHTML = '<div class="cm-sec"><div class="cm-sec-head"><span>重置卡清单</span><span>0 张可用</span></div><span class="cm-muted">当前没有可用的重置卡。</span></div>';
        return;
      }
      content.innerHTML = '<div class="cm-sec"><div class="cm-sec-head"><span>可用重置卡</span><span>' + avail + ' 张可用</span></div><div>' +
        rc.credits.map((c, idx) => {
          const isAv = c.status === 'available';
          const days = c.expiresAt ? Math.max(0, Math.ceil((c.expiresAt - Date.now()) / 86400000)) : null;
          return '<div class="cm-reset-row"><div style="min-width:0"><div style="font-weight:600;font-size:12px;">#' + (idx + 1) + ' ' + esc(c.title || 'Full reset') + '</div><div class="cm-muted" style="font-size:11px;">到期 ' + esc(fmtDateOnly(c.expiresAt)) + (days != null ? '（剩 ' + days + ' 天）' : '') + '</div></div><button type="button" class="cm-btn" data-cm-use="' + idx + '"' + (!isAv || busy ? ' disabled' : '') + '>' + (isAv ? '使用此卡' : esc(c.status)) + '</button></div>';
        }).join('') + '</div></div>';
      content.querySelectorAll('[data-cm-use]').forEach((btn) => {
        btn.addEventListener('click', () => openModal(rc.credits[Number(btn.getAttribute('data-cm-use'))], btn));
      });
      return;
    }

    if (activeTab === 'sessions') {
      const jobs = data.processes?.activeCliJobs || [];
      const sessions = data.sessions || [];
      const jHtml = jobs.length
        ? jobs.map((j) => '<div class="cm-item"><div class="cm-item-top"><span class="cm-item-title"><span class="cm-dot" style="color:#34d399"></span><span>' + esc(j.mode === 'review' ? '代码审查' : 'CLI 执行') + ' · PID ' + j.pid + '</span></span><span style="font-size:11px;color:#34d399">' + esc(fmtElapsed(j.elapsedSec)) + '</span></div><div class="cm-item-sub">' + esc(j.cwd || '本地任务运行中') + '</div></div>').join('')
        : '<span class="cm-muted" style="font-size:12px;">' + (data.processes?.desktopRunning ? 'Codex 后台服务在线，当前无活跃 CLI 任务。' : '当前无活跃 CLI 任务。') + '</span>';
      const sHtml = sessions.length
        ? sessions.map((s) => '<div class="cm-item"><div class="cm-item-top"><span class="cm-item-title"><span class="cm-dot" style="color:' + (s.isActive ? '#34d399' : 'var(--muted-foreground,#9aa3b2)') + '"></span><span title="' + esc(s.cwd || s.projectName) + '">' + esc(s.projectName) + '</span></span><span class="cm-muted" style="font-size:11px;">' + (s.isActive ? '工作中' : esc(fmtRelative(s.updatedAt))) + '</span></div><div class="cm-item-sub">' + esc([s.originator, s.model, fmtTokens(s.totalTokens)].filter(Boolean).join(' · ')) + '</div></div>').join('')
        : '<span class="cm-muted">暂无本地会话记录</span>';
      content.innerHTML =
        '<div class="cm-sec"><div class="cm-sec-head"><span>活跃任务</span><span>' + jobs.length + ' 个运行中</span></div>' + jHtml + '</div>' +
        '<div class="cm-sec"><div class="cm-sec-head"><span>最近会话</span><span>' + sessions.length + ' 条</span></div>' + sHtml + '</div>';
      return;
    }

    // Overview Tab
    const ver = (data.codex?.version || '未安装').replace(/^codex-cli\\s+/i, 'v');
    let html = '<div class="cm-sec"><div class="cm-sec-head"><span>环境</span><span>' + (data.codex?.loggedIn ? '已连接' : '未登录') + '</span></div>' +
      '<div class="cm-env-row"><span>本机 Codex CLI</span><span class="cm-muted">' + esc(ver) + '</span></div>' +
      '<div class="cm-env-row"><span>' + (data.codex?.loggedIn ? 'ChatGPT 订阅已登录' : esc(data.codex?.loginText || '未登录')) + '</span><span class="cm-muted">' + (data.processes?.desktopRunning ? '服务在线' : '按需启动') + '</span></div></div>';

    if (rl?.primary) {
      const p = rl.primary;
      const col = toneColor(p.remainingPercent);
      const expDays = rc?.credits?.length
        ? Math.max(0, Math.ceil((Math.min(...rc.credits.map((c) => c.expiresAt || Infinity)) - Date.now()) / 86400000))
        : null;
      html += '<div class="cm-sec"><div class="cm-sec-head"><span>配额</span><span>' + esc((rl.planType || 'codex').toUpperCase()) + ' · ' + esc(p.windowLabel) + '</span></div>' +
        '<div class="cm-big-row"><span class="cm-big-pct">已用 ' + p.usedPercent + '%</span><span class="cm-muted" style="font-size:11.5px;">剩余 ' + p.remainingPercent + '%</span></div>' +
        '<div class="cm-bar"><div class="cm-bar-fill" style="width:' + p.usedPercent + '%;background:' + col + '"></div></div>' +
        '<div class="cm-kv"><span class="cm-kv-l"><span class="cm-sq" style="background:#3b82f6"></span>已用占比</span><span>' + p.usedPercent + '%</span></div>' +
        '<div class="cm-kv"><span class="cm-kv-l"><span class="cm-sq" style="background:#34d399"></span>剩余可用</span><span>' + p.remainingPercent + '%</span></div>' +
        '<div class="cm-kv"><span class="cm-kv-l"><span class="cm-sq" style="background:#fbbf24"></span>距离重置</span><span><span class="cm-muted" style="margin-right:6px;">' + esc(fmtDateTime(p.resetsAt)) + '</span>' + esc(fmtCountdown(p.resetsAt)) + '</span></div>' +
        (rl.secondary ? '<div class="cm-kv"><span class="cm-kv-l"><span class="cm-sq" style="background:#38bdf8"></span>' + esc(rl.secondary.windowLabel) + '</span><span>剩 ' + rl.secondary.remainingPercent + '%</span></div>' : '') +
        '<button type="button" class="cm-link" data-cm-goto-resets><span>重置卡 ›</span><span style="color:' + (avail > 0 ? '#34d399' : 'var(--muted-foreground,#9aa3b2)') + ';font-size:11.5px;">' + (rc ? avail + ' 张可用' + (expDays != null && Number.isFinite(expDays) ? ' · 最近 ' + expDays + ' 天到期' : '') : '点击刷新') + '</span></button></div>';
    } else if (data.rpcError) {
      html += '<div class="cm-sec"><div class="cm-toast warn" style="margin:0;">配额拉取异常：' + esc(data.rpcError) + '</div></div>';
    }

    const jobs = data.processes?.activeCliJobs || [];
    const sess = (data.sessions || []).slice(0, 3);
    const items = [];
    for (const j of jobs) {
      items.push('<div class="cm-item"><div class="cm-item-top"><span class="cm-item-title"><span class="cm-dot" style="color:#34d399"></span><span>' + esc(j.mode === 'review' ? '代码审查' : 'CLI 执行') + ' · PID ' + j.pid + '</span></span><span style="font-size:11px;color:#34d399">' + esc(fmtElapsed(j.elapsedSec)) + '</span></div><div class="cm-item-sub">' + esc(j.cwd || '本地任务运行中') + '</div></div>');
    }
    for (const s of sess) {
      items.push('<div class="cm-item"><div class="cm-item-top"><span class="cm-item-title"><span class="cm-dot" style="color:' + (s.isActive ? '#34d399' : 'var(--muted-foreground,#9aa3b2)') + '"></span><span title="' + esc(s.cwd || s.projectName) + '">' + esc(s.projectName) + '</span></span><span class="cm-muted" style="font-size:11px;">' + (s.isActive ? '工作中' : esc(fmtRelative(s.updatedAt))) + '</span></div><div class="cm-item-sub">' + esc([s.originator, s.model, fmtTokens(s.totalTokens)].filter(Boolean).join(' · ')) + '</div></div>');
    }
    html += '<div class="cm-sec"><div class="cm-sec-head"><span>运行状态</span><span>' + esc(ws.label) + '</span></div>' +
      (items.length ? items.join('') : '<span class="cm-muted" style="font-size:12px;">暂无运行或历史会话</span>') +
      '<button type="button" class="cm-link" data-cm-goto-sess><span class="cm-muted">查看全部最近会话</span><span class="cm-muted">→</span></button></div>';

    content.innerHTML = html;
    const gr = content.querySelector('[data-cm-goto-resets]');
    if (gr) gr.addEventListener('click', () => setTab('resets'));
    const gs = content.querySelector('[data-cm-goto-sess]');
    if (gs) gs.addEventListener('click', () => setTab('sessions'));
  }

  async function loadStatus(force = false) {
    if (disposed) return;
    if (force) {
      refreshBtn.disabled = true;
      refreshBtn.classList.add('spinning');
    }
    try {
      const data = await rpcCall(force ? '/api/refresh' : '/api/status', force ? 'POST' : 'GET', {});
      if (!disposed) renderData(data);
    } catch (err) {
      if (!disposed) showToast('刷新失败：' + (err?.message || err), 'danger');
    } finally {
      if (force) {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove('spinning');
      }
    }
  }

  function syncDockMount() {
    if (disposed) return { ok: false, open: false, mounted: false };
    const split = findAuxSplit();

    // Mutual exclusion: if Claude Studio expanded, yield immediately & dismiss pending modal
    if (dockOpen && isClaudeStudioDockExpanded()) {
      dockOpen = false;
      try { localStorage.setItem(OPEN_KEY, '0'); } catch {}
      stopDragging();
      closeModal({ clearAttempt: true });
    }

    // Match Claude Studio toolbar button UX: hide toolbar button while expanded, show only when collapsed
    if (dockOpen) {
      if (toolbarBtn.parentElement) toolbarBtn.remove();
    } else {
      const tb = findBestToolbar(split);
      if (tb && toolbarBtn.parentElement !== tb) {
        const directAnchor = findDirectChildAnchor(tb, '[data-testid="toggle-aux-sidebar"]');
        if (directAnchor) tb.insertBefore(toolbarBtn, directAnchor);
        else tb.appendChild(toolbarBtn);
      }
    }

    if (!dockOpen) {
      stopDragging();
      if (dockEl.parentElement) dockEl.remove();
      return { ok: true, open: false, mounted: false };
    }

    if (!split) {
      dockOpen = false;
      try { localStorage.setItem(OPEN_KEY, '0'); } catch {}
      if (dockEl.parentElement) dockEl.remove();
      return { ok: false, open: false, mounted: false, error: '当前窗口未找到侧栏容器' };
    }

    const isInset = Boolean(document.querySelector('.agy-inset-shell')) || split.getAttribute('data-ag-cs-dock-inset') === '1';
    dockEl.classList.toggle('is-inset', isInset);
    dockEl.style.setProperty('--cm-dock-w', dockWidth + 'px');

    // Insert BEFORE .ag-cs-pinned-dock so Claude Studio's [data-ag-cs-dock-solo="1"] > .ag-cs-pinned-dock ~ *
    // never hides our dock, while CSS order: 98 keeps us visually on the far right.
    const csDock = findClaudeStudioDock();
    const csAnchor = csDock && csDock.parentElement === split ? csDock : null;
    if (dockEl.parentElement !== split || (csAnchor && dockEl.nextSibling !== csAnchor && dockEl.compareDocumentPosition(csAnchor) !== Node.DOCUMENT_POSITION_FOLLOWING)) {
      if (csAnchor) split.insertBefore(dockEl, csAnchor);
      else split.appendChild(dockEl);
    }

    const r = dockEl.getBoundingClientRect();
    return { ok: true, open: true, mounted: dockEl.isConnected && r.width > 0 };
  }

  function scheduleSync() {
    if (disposed || syncRaf) return;
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0;
      syncDockMount();
    });
  }

  function setDockOpen(nextOpen, { userAction = false } = {}) {
    dockOpen = Boolean(nextOpen);
    try { localStorage.setItem(OPEN_KEY, dockOpen ? '1' : '0'); } catch {}
    if (dockOpen && userAction) {
      collapseClaudeStudioDockIfOpen();
    } else if (!dockOpen) {
      stopDragging();
      closeModal({ clearAttempt: true });
    }
    const res = syncDockMount();
    if (res.open && res.mounted) {
      void loadStatus(false);
    }
    return res;
  }

  window.__codexMonitorToggleDock = (desired) => {
    const target = typeof desired === 'boolean' ? desired : !dockOpen;
    return setDockOpen(target, { userAction: true });
  };

  const mo = new MutationObserver((mutations) => {
    let relevant = false;
    for (const m of mutations) {
      const t = m.target;
      if (t && (dockEl.contains(t) || modalBg.contains(t) || t === toolbarBtn)) continue;
      relevant = true;
      break;
    }
    if (relevant) scheduleSync();
  });

  const pollTimer = setInterval(() => {
    syncDockMount();
    if (dockOpen && document.visibilityState === 'visible' && !busy) {
      void loadStatus(false);
    }
  }, 6000);

  function dispose() {
    if (disposed) return;
    disposed = true;
    window.__codexMonitorDockActive = false;
    if (syncRaf) {
      cancelAnimationFrame(syncRaf);
      syncRaf = 0;
    }
    clearInterval(pollTimer);
    stopDragging();
    closeModal({ clearAttempt: true });
    try { mo.disconnect(); } catch {}
    try { document.removeEventListener('keydown', onModalKeyDown, true); } catch {}
    try { toolbarBtn.remove(); } catch {}
    try { dockEl.remove(); } catch {}
    try { modalBg.remove(); } catch {}
    try { styleEl.remove(); } catch {}
    delete window.__codexMonitorToggleDock;
    delete window.__codexMonitorDockDispose;
    delete window.__codexMonitorDockVersion;
  }

  try {
    setTab(activeTab);
    if (dockOpen && isClaudeStudioDockExpanded()) {
      dockOpen = false;
      try { localStorage.setItem(OPEN_KEY, '0'); } catch {}
    }
    syncDockMount();
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-ag-cs-dock-open', 'data-ag-cs-dock-inset'],
    });
    window.__codexMonitorDockDispose = dispose;
    window.__codexMonitorDockVersion = VERSION;
    window.__codexMonitorDockActive = true;
    if (dockOpen) void loadStatus(false);
    return 'mounted';
  } catch (err) {
    dispose();
    throw err;
  }
})();`;
}

export function startDockInjector(service, options = {}) {
  let stopped = false;
  const sockets = new Map(); // targetId -> entry (registered IMMEDIATELY while connecting)
  const portFile = options.portFile || DEFAULT_PORT_FILE;
  const WebSocketCtor = options.WebSocketCtor || globalThis.WebSocket;
  const fetchTargetsFn = options.fetchTargetsFn || ((port) => loopbackGetJson(port, '/json/list', 3000));
  const readPortFn = options.readPortFn || (() => readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim());

  const command = (entry, method, params = {}) =>
    new Promise((resolve) => {
      if (!entry?.ws || entry.ws.readyState !== 1) return resolve(undefined);
      const id = entry.nextId++;
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        resolve(undefined);
      }, 4000);
      timer.unref?.();
      entry.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg?.result);
      });
      try {
        entry.ws.send(JSON.stringify({ id, method, params }));
      } catch {
        clearTimeout(timer);
        entry.pending.delete(id);
        resolve(undefined);
      }
    });

  const retire = (targetId, expectedEntry = null) => {
    const entry = sockets.get(targetId);
    if (!entry) return;
    if (expectedEntry && entry !== expectedEntry) return;
    sockets.delete(targetId);
    entry.retired = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws?.close(); } catch {}
  };

  async function setupIsolatedWorld(entry) {
    if (stopped || entry.retired || sockets.get(entry.targetId) !== entry) return false;
    await command(entry, 'Page.enable');
    await command(entry, 'Runtime.enable');
    if (stopped || entry.retired || sockets.get(entry.targetId) !== entry) return false;

    const frameTree = await command(entry, 'Page.getFrameTree');
    const frameId = frameTree?.frameTree?.frame?.id;
    const frameUrl = frameTree?.frameTree?.frame?.url;
    if (!frameId || (frameUrl && !isTrustedAntigravityTarget({ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1', url: frameUrl }))) {
      return false;
    }

    // One-time cleanup of any legacy v1.1.0 main-world injection before moving into isolated world
    await command(entry, 'Runtime.evaluate', {
      expression: 'typeof window.__codexMonitorDockDispose === "function" && window.__codexMonitorDockDispose()',
    });

    const world = await command(entry, 'Page.createIsolatedWorld', {
      frameId,
      worldName: 'codex-monitor-dock',
      grantUniveralAccess: false,
    });
    const contextId = world?.executionContextId;
    if (!contextId || stopped || entry.retired || sockets.get(entry.targetId) !== entry) {
      return false;
    }

    entry.contextId = contextId;
    entry.nonce = randomBytes(16).toString('hex');
    await command(entry, 'Runtime.addBinding', {
      name: '__codexMonitorDockRpc',
      executionContextId: contextId,
    });
    if (stopped || entry.retired || sockets.get(entry.targetId) !== entry) {
      return false;
    }

    const injectionJs = buildDockInjectionScript(entry.nonce);
    await command(entry, 'Runtime.evaluate', {
      expression: injectionJs,
      contextId,
    });
    return true;
  }

  async function handleRpcCall(entry, parsed, executionContextId) {
    if (stopped || entry.retired || sockets.get(entry.targetId) !== entry) return;
    // Strict P1 isolation guard: reject calls from any other execution context or wrong nonce
    if (!entry.contextId || executionContextId !== entry.contextId) return;
    if (!entry.nonce || parsed?.nonce !== entry.nonce) return;

    const { callId, endpoint, data } = parsed;
    let result = null;
    let error = null;
    try {
      if (endpoint === '/api/status') {
        result = await service.getStatus({ force: false });
      } else if (endpoint === '/api/refresh') {
        result = await service.getStatus({ force: true });
      } else if (endpoint === '/api/reset-credit/consume') {
        result = await service.consumeResetCredit({
          confirm: data?.confirm === true,
          creditId: data?.creditId || null,
          idempotencyKey: data?.idempotencyKey || null,
        });
      } else {
        throw new Error(`Unknown endpoint: ${endpoint}`);
      }
    } catch (err) {
      error = err?.message || String(err);
    }

    if (stopped || entry.retired || sockets.get(entry.targetId) !== entry) return;
    const respJs = `
      if (window.__codexMonitorRpcCallbacks && window.__codexMonitorRpcCallbacks[${JSON.stringify(callId)}]) {
        const cb = window.__codexMonitorRpcCallbacks[${JSON.stringify(callId)}];
        delete window.__codexMonitorRpcCallbacks[${JSON.stringify(callId)}];
        ${error ? `cb.reject(new Error(${JSON.stringify(error)}))` : `cb.resolve(${JSON.stringify(result)})`};
      }
    `;
    await command(entry, 'Runtime.evaluate', { expression: respJs, contextId: entry.contextId });
  }

  async function connectTarget(target) {
    if (stopped) return null;
    const ws = new WebSocketCtor(target.webSocketDebuggerUrl);
    const entry = {
      targetId: target.id,
      ws,
      nextId: 1,
      pending: new Map(),
      contextId: null,
      nonce: null,
      connecting: true,
      retired: false,
      readyPromise: null,
    };

    // Register immediately so concurrent tick() never opens a second socket for this target
    sockets.set(target.id, entry);

    entry.readyPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('ws timeout'));
      }, 3000);
      timer.unref?.();
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('ws error'));
      };
    });

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__codexMonitorDockRpc') {
          const parsed = JSON.parse(msg.params.payload);
          await handleRpcCall(entry, parsed, msg.params.executionContextId);
        } else if (msg.method === 'Runtime.executionContextDestroyed' && msg.params?.executionContextId === entry.contextId) {
          entry.contextId = null;
          entry.nonce = null;
        }
        if (msg.id && entry.pending.has(msg.id)) {
          const cb = entry.pending.get(msg.id);
          entry.pending.delete(msg.id);
          cb(msg);
        }
      } catch {}
    };

    ws.onclose = () => retire(target.id, entry);

    try {
      await entry.readyPromise;
      entry.connecting = false;
      if (stopped || entry.retired || sockets.get(target.id) !== entry) {
        retire(target.id, entry);
        return null;
      }
      const ok = await setupIsolatedWorld(entry);
      if (!ok) {
        retire(target.id, entry);
        return null;
      }
      return entry;
    } catch {
      retire(target.id, entry);
      return null;
    }
  }

  let tickInFlight = false;
  async function tick() {
    if (stopped || tickInFlight) return;
    tickInFlight = true;
    try {
      let port = '';
      try {
        port = String(readPortFn() || '').trim();
      } catch {
        return;
      }
      if (!/^\d{1,5}$/.test(port)) return;

      const targets = await fetchTargetsFn(port);
      if (stopped || !Array.isArray(targets)) return;

      const pageTargets = targets.filter(isTrustedAntigravityTarget);
      const liveIds = new Set(pageTargets.map((t) => t.id));
      for (const [id, entry] of sockets.entries()) {
        if (!liveIds.has(id)) retire(id, entry);
      }

      for (const target of pageTargets) {
        if (stopped) break;
        const existing = sockets.get(target.id);
        if (existing) {
          if (existing.connecting) continue;
          if (existing.ws.readyState === 1) {
            if (!existing.contextId) {
              await setupIsolatedWorld(existing);
            }
            continue;
          }
          retire(target.id, existing);
        }
        await connectTarget(target);
      }
    } catch {
      // ignore transient CDP errors
    } finally {
      tickInFlight = false;
    }
  }

  async function toggleDock(desired) {
    const readyEntries = [...sockets.values()].filter(
      (e) => !e.connecting && !e.retired && e.ws?.readyState === 1 && e.contextId
    );
    if (readyEntries.length === 0) {
      return { ok: false, open: false, mounted: false, error: '尚未连接到 Antigravity 主窗口调试端口' };
    }

    // Target the primary (most recently active / first) trusted window to avoid inverting multiple windows
    const results = [];
    for (const entry of readyEntries) {
      const expr = `typeof window.__codexMonitorToggleDock === 'function' ? window.__codexMonitorToggleDock(${typeof desired === 'boolean' ? String(desired) : ''}) : null`;
      const evalRes = await command(entry, 'Runtime.evaluate', {
        expression: expr,
        contextId: entry.contextId,
        returnByValue: true,
      });
      const val = evalRes?.result?.value;
      if (val && typeof val === 'object') {
        results.push(val);
        if (val.ok) break;
      }
    }

    const success = results.find((r) => r.ok);
    if (success) {
      return {
        ok: true,
        open: Boolean(success.open),
        mounted: Boolean(success.mounted),
      };
    }
    return {
      ok: false,
      open: false,
      mounted: false,
      error: results[0]?.error || '主窗口侧栏停靠未响应或未找到侧栏容器',
    };
  }

  const timer = setInterval(tick, 3000);
  timer.unref?.();
  void tick();

  return {
    toggleDock,
    getSocketCount: () => sockets.size,
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      const snapshot = [...sockets.entries()];
      await Promise.all(
        snapshot.map(async ([id, entry]) => {
          try {
            if (!entry.connecting && entry.ws?.readyState === 1 && entry.contextId) {
              await command(entry, 'Runtime.evaluate', {
                expression: 'window.__codexMonitorDockDispose && window.__codexMonitorDockDispose()',
                contextId: entry.contextId,
              });
            }
          } catch {}
          retire(id, entry);
        })
      );
    },
  };
}
