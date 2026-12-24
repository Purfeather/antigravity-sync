import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loopbackFetch } from './ls_client.mjs';
import { UI_MARKUP, UI_STYLES, initArchiveManagerUI } from './ui_shared.mjs';

const PORT_FILE = process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
  : process.platform === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

const ARCHIVE_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;width:15px;height:15px;display:block;"><rect width="20" height="5" x="2" y="3" rx="1.5"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>';

export function buildSettingsInjectionScript() {
  return `
    (function() {
      var VER = '14';
      if (window.__archiveManagerInstalled === VER) return 'already';
      if (window.__archiveManagerDispose) {
        try { window.__archiveManagerDispose(); } catch {}
      }
      window.__archiveManagerInstalled = VER;

      window.__archiveManagerCallbacks = {};
      window.__archiveManagerRpc = function(endpoint, method, data) {
        return new Promise(function(resolve, reject) {
          var callId = Math.random().toString(36).slice(2) + Date.now();
          window.__archiveManagerCallbacks[callId] = { resolve: resolve, reject: reject };
          try {
            window.__archiveManagerRpcBinding(JSON.stringify({
              callId: callId,
              endpoint: endpoint,
              method: method || 'GET',
              data: data || null
            }));
          } catch (e) {
            delete window.__archiveManagerCallbacks[callId];
            reject(e);
          }
        });
      };

      var uiStyles = ${JSON.stringify(UI_STYLES)};
      var uiMarkup = ${JSON.stringify(UI_MARKUP)};
      var archiveIconSvg = ${JSON.stringify(ARCHIVE_ICON_SVG)};
      var initUI = ${initArchiveManagerUI.toString()};

      var SETTINGS_KEYWORDS = [
        'general', 'appearance', 'voice', 'audio', 'sound', 'notifications', 'notification',
        'permissions', 'permission', 'account', 'models', 'model', 'usage', 'sandbox',
        'browser', 'shortcuts', 'keyboard', 'environment', 'runtime', 'app settings',
        'privacy', 'feedback', 'about', 'mcp', 'terminal', 'editor', 'agent', 'billing', 'token',
        '常规', '通用', '外观', '音色', '语音', '通知', '权限', '账户', '账号',
        '模型', '用量', '配额', '沙盒', '浏览器', '快捷键', '运行环境', '环境',
        '应用', '隐私', '反馈', '关于', '终端', '编辑器', '自定义', '对话管理'
      ];
      var MAIN_SIDEBAR_EXCLUDES = ['new conversation', '新对话', '新建对话', 'projects', 'scheduled tasks', '定时任务'];

      function isVisible(el) {
        if (!el || !el.isConnected) return false;
        var rect = el.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 16) return false;
        var style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0;
      }

      function normalizeLabel(el) {
        return (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      }

      function matchesSettingsKeyword(text) {
        if (!text || text.length > 32) return false;
        for (var i = 0; i < SETTINGS_KEYWORDS.length; i++) {
          if (text.includes(SETTINGS_KEYWORDS[i])) return true;
        }
        return false;
      }

      function looksLikeMainAppSidebar(container) {
        var txt = normalizeLabel(container);
        var hits = 0;
        for (var i = 0; i < MAIN_SIDEBAR_EXCLUDES.length; i++) {
          if (txt.includes(MAIN_SIDEBAR_EXCLUDES[i])) hits++;
        }
        return hits >= 2;
      }

      function detectDarkTheme(el) {
        var target = el || document.body;
        for (var cur = target; cur && cur !== document.documentElement; cur = cur.parentElement) {
          var bg = getComputedStyle(cur).backgroundColor;
          var m = bg && bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
          if (m && (m[4] === undefined || parseFloat(m[4]) > 0.2)) {
            var lum = 0.2126 * (+m[1]) + 0.7152 * (+m[2]) + 0.0722 * (+m[3]);
            return { isDark: lum < 128, bgColor: bg };
          }
        }
        var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        return { isDark: Boolean(prefersDark), bgColor: '' };
      }

      function findSettingsLayout() {
        var clickables = document.querySelectorAll('button, a, [role="tab"], [role="menuitem"]');
        var groups = new Map();

        for (var i = 0; i < clickables.length; i++) {
          var el = clickables[i];
          if (el.id === 'agy-archive-manager-settings-btn') continue;
          if (!isVisible(el)) continue;
          var label = normalizeLabel(el);
          if (!matchesSettingsKeyword(label)) continue;

          var parent = el.parentElement;
          if (!parent) continue;
          if (parent.tagName === 'LI' && parent.parentElement) parent = parent.parentElement;
          else if (parent.children.length === 1 && parent.parentElement && parent.parentElement.children.length >= 3) {
            parent = parent.parentElement;
          }

          if (!groups.has(parent)) groups.set(parent, []);
          groups.get(parent).push(el);
        }

        var bestNav = null;
        var bestItems = [];
        groups.forEach(function(items, container) {
          if (items.length < 2) return;
          if (!isVisible(container)) return;
          if (looksLikeMainAppSidebar(container)) return;
          if (items.length > bestItems.length) {
            bestNav = container;
            bestItems = items;
          }
        });

        if (!bestNav) return null;

        // Walk up to find the 2-column Settings layout: left sidebar column + right content pane
        var leftCol = bestNav;
        var contentPane = null;
        var splitParent = null;

        for (var depth = 0; depth < 12 && leftCol && leftCol.parentElement && leftCol.parentElement !== document.body; depth++) {
          var parentEl = leftCol.parentElement;
          var leftRect = leftCol.getBoundingClientRect();
          if (leftRect.width >= 120 && leftRect.width <= 440) {
            var siblings = Array.from(parentEl.children).filter(function(ch) {
              if (ch === leftCol || ch.id === 'agy-archive-manager-settings-pane') return false;
              if (!isVisible(ch)) return false;
              var r = ch.getBoundingClientRect();
              return r.left >= leftRect.right - 32 && r.width >= 260 && r.height >= 200;
            });
            if (siblings.length > 0) {
              contentPane = siblings[0];
              splitParent = parentEl;
              break;
            }
          }
          leftCol = parentEl;
        }

        // Prefer anchoring inside the "本地扩展" section (right after "Token 统计")
        function isTransparentBg(el) {
          if (!el) return true;
          var bg = getComputedStyle(el).backgroundColor || '';
          return !bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)';
        }

        var sidebarRoot = splitParent ? leftCol : bestNav;
        var allSidebarButtons = Array.from(sidebarRoot.querySelectorAll('button, a, [role="tab"], [role="menuitem"]'))
          .filter(function(b) { return b.id !== 'agy-archive-manager-settings-btn' && isVisible(b); });

        var localExtAnchor = allSidebarButtons.find(function(b) {
          var t = normalizeLabel(b);
          return t.includes('token 统计') || t.includes('token统计') || t === 'token usage' || t === 'tokens';
        }) || null;

        var localExtContainer = null;
        if (!localExtAnchor) {
          var headings = sidebarRoot.querySelectorAll('div, span, p, h2, h3, h4, label');
          for (var h = 0; h < headings.length; h++) {
            var ht = normalizeLabel(headings[h]);
            if (ht === '本地扩展' || ht === '本地拓展' || ht === 'local extensions' || ht === 'extensions') {
              var sec = headings[h].parentElement;
              if (sec) {
                var secBtns = Array.from(sec.querySelectorAll('button, a, [role="tab"], [role="menuitem"]'))
                  .filter(function(b) { return b.id !== 'agy-archive-manager-settings-btn' && isVisible(b); });
                if (secBtns.length > 0) localExtAnchor = secBtns[secBtns.length - 1];
                else localExtContainer = sec;
              }
              break;
            }
          }
        }

        var agentAnchor = null;
        if (!localExtAnchor && !localExtContainer) {
          agentAnchor = allSidebarButtons.find(function(b) {
            var t = normalizeLabel(b);
            return t.includes('内置浏览器') || t === 'browser' || t.includes('模型与用量') || t.includes('系统通知') || t === 'notifications';
          }) || null;
        }

        var anchorBtn = localExtAnchor || agentAnchor || bestItems[bestItems.length - 1] || bestItems[0];
        var idleSampleBtn = allSidebarButtons.find(function(b) { return b.querySelector('svg') && isTransparentBg(b); })
          || bestItems.find(function(b) { return isTransparentBg(b); })
          || anchorBtn;
        var activeSampleBtn = allSidebarButtons.find(function(b) { return !isTransparentBg(b); })
          || bestItems.find(function(b) { return !isTransparentBg(b); })
          || null;

        return {
          nav: bestNav,
          leftCol: sidebarRoot,
          splitParent: splitParent,
          contentPane: contentPane,
          anchorBtn: anchorBtn,
          localExtContainer: localExtContainer,
          idleSampleBtn: idleSampleBtn,
          activeSampleBtn: activeSampleBtn
        };
      }

      var activeState = {
        open: false,
        contentPane: null,
        paneEl: null,
        btnEl: null,
        leftCol: null,
        activeBg: '',
        hoverBg: '',
        idleIconColor: '',
        activeIconColor: ''
      };

      function syncPaneTheme(pane, refEl) {
        var info = detectDarkTheme(refEl);
        pane.setAttribute('data-theme', info.isDark ? 'dark' : 'light');
        if (info.bgColor) {
          pane.style.setProperty('--am-bg', info.bgColor);
        }
        return info.isDark;
      }

      function applyButtonActiveStyle(btn, active, isDark) {
        if (!btn) return;
        var svg = btn.querySelector('svg');
        if (active) {
          btn.setAttribute('data-active', 'true');
          btn.setAttribute('aria-selected', 'true');
          btn.style.backgroundColor = activeState.activeBg || (isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)');
          if (svg) svg.style.color = activeState.activeIconColor || 'currentColor';
        } else {
          btn.removeAttribute('data-active');
          btn.removeAttribute('aria-selected');
          btn.style.backgroundColor = 'transparent';
          if (svg) svg.style.color = activeState.idleIconColor || (isDark ? 'rgba(255, 255, 255, 0.55)' : 'rgba(0, 0, 0, 0.45)');
        }
      }

      function ensureHostStyle() {
        var styleEl = document.getElementById('agy-archive-manager-host-css');
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = 'agy-archive-manager-host-css';
          styleEl.textContent =
            '[data-am-archive-active="1"] button:not(#agy-archive-manager-settings-btn),' +
            '[data-am-archive-active="1"] a:not(#agy-archive-manager-settings-btn),' +
            '[data-am-archive-active="1"] [role="tab"]:not(#agy-archive-manager-settings-btn) {' +
            '  background-color: transparent !important;' +
            '  background: transparent !important;' +
            '}' +
            '[data-am-archive-active="1"] button:not(#agy-archive-manager-settings-btn):hover,' +
            '[data-am-archive-active="1"] a:not(#agy-archive-manager-settings-btn):hover,' +
            '[data-am-archive-active="1"] [role="tab"]:not(#agy-archive-manager-settings-btn):hover {' +
            '  background-color: var(--am-host-hover, rgba(128, 128, 128, 0.06)) !important;' +
            '}' +
            '[data-am-archive-active="1"] button:not(#agy-archive-manager-settings-btn) svg,' +
            '[data-am-archive-active="1"] a:not(#agy-archive-manager-settings-btn) svg,' +
            '[data-am-archive-active="1"] [role="tab"]:not(#agy-archive-manager-settings-btn) svg {' +
            '  color: var(--am-host-idle-icon, inherit) !important;' +
            '}';
          document.head.appendChild(styleEl);
        }
      }

      function closeArchivePane() {
        if (!activeState.open) return;
        activeState.open = false;
        if (activeState.leftCol) {
          activeState.leftCol.removeAttribute('data-am-archive-active');
        }
        if (activeState.paneEl) activeState.paneEl.style.display = 'none';
        if (activeState.contentPane && activeState.contentPane.isConnected) {
          activeState.contentPane.style.display = activeState.contentPane.dataset.amPrevDisplay || '';
          delete activeState.contentPane.dataset.amPrevDisplay;
        }
        applyButtonActiveStyle(activeState.btnEl, false, false);
      }

      function ensurePane(layout) {
        var pane = document.getElementById('agy-archive-manager-settings-pane');
        if (!pane) {
          pane = document.createElement('div');
          pane.id = 'agy-archive-manager-settings-pane';
          var shadow = pane.attachShadow({ mode: 'open' });
          shadow.innerHTML = '<style>' + uiStyles + '</style>' + uiMarkup;
          initUI(shadow, window.__archiveManagerRpc);
        }

        var isDark = syncPaneTheme(pane, layout.contentPane || layout.splitParent || document.body);

        if (layout.contentPane && layout.contentPane.parentElement) {
          var cs = getComputedStyle(layout.contentPane);
          pane.className = layout.contentPane.className || '';
          pane.style.cssText = 'display:none;flex:1 1 0%;min-width:0;width:100%;height:100%;overflow-y:auto;box-sizing:border-box;';
          if (cs.backgroundColor) pane.style.setProperty('--am-bg', cs.backgroundColor);
          if (pane.parentElement !== layout.contentPane.parentElement) {
            layout.contentPane.parentElement.insertBefore(pane, layout.contentPane.nextSibling);
          }
        } else {
          pane.style.cssText = 'display:none;flex:1 1 0%;min-width:0;width:100%;height:100%;overflow-y:auto;';
          if (!pane.parentElement) document.body.appendChild(pane);
        }

        syncPaneTheme(pane, layout.contentPane || layout.splitParent || document.body);
        activeState.paneEl = pane;
        return { pane: pane, isDark: isDark };
      }

      function installSettingsHook() {
        var layout = findSettingsLayout();
        if (!layout) {
          if (activeState.open && (!activeState.leftCol || !activeState.leftCol.isConnected)) {
            closeArchivePane();
          }
          return;
        }

        var existingBtn = document.getElementById('agy-archive-manager-settings-btn');
        if (existingBtn && layout.leftCol.contains(existingBtn)) {
          if (layout.contentPane) activeState.contentPane = layout.contentPane;
          return;
        }
        if (existingBtn) {
          var oldWrap = document.getElementById('agy-archive-manager-settings-li');
          if (oldWrap) oldWrap.remove();
          else existingBtn.remove();
        }

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'agy-archive-manager-settings-btn';

        var refBtn = layout.idleSampleBtn || layout.anchorBtn;
        var themeInfo = detectDarkTheme(layout.leftCol || document.body);
        activeState.activeBg = (layout.activeSampleBtn && getComputedStyle(layout.activeSampleBtn).backgroundColor)
          || (themeInfo.isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)');
        activeState.hoverBg = themeInfo.isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.04)';

        if (refBtn) {
          btn.className = (refBtn.className || '').trim();
          var cs = getComputedStyle(refBtn);
          btn.style.display = cs.display && cs.display !== 'inline' ? cs.display : 'flex';
          btn.style.alignItems = 'center';
          btn.style.gap = cs.gap && cs.gap !== 'normal' ? cs.gap : '8px';
          btn.style.padding = cs.padding;
          btn.style.margin = cs.margin;
          btn.style.borderRadius = cs.borderRadius;
          btn.style.fontSize = cs.fontSize;
          btn.style.fontFamily = cs.fontFamily;
          btn.style.fontWeight = cs.fontWeight;
          btn.style.lineHeight = cs.lineHeight;
          btn.style.color = cs.color;
          btn.style.width = '100%';
          btn.style.boxSizing = 'border-box';
          btn.style.textAlign = 'left';
          btn.style.cursor = 'pointer';
          btn.style.border = '0';
          btn.style.backgroundColor = 'transparent';
        } else {
          btn.style.cssText = 'width:100%;padding:7px 12px;border:0;border-radius:8px;background-color:transparent;cursor:pointer;font-size:13px;display:flex;align-items:center;gap:8px;text-align:left;box-sizing:border-box;';
        }

        btn.innerHTML = archiveIconSvg + '<span>归档管理</span>';

        // Match native icon color, size, and stroke weight for both idle and active states
        var idleSampleSvg = refBtn && refBtn.querySelector ? refBtn.querySelector('svg') : null;
        var activeSampleSvg = layout.activeSampleBtn && layout.activeSampleBtn.querySelector ? layout.activeSampleBtn.querySelector('svg') : null;
        activeState.idleIconColor = (idleSampleSvg && getComputedStyle(idleSampleSvg).color)
          || (themeInfo.isDark ? 'rgba(255, 255, 255, 0.55)' : 'rgba(0, 0, 0, 0.45)');
        activeState.activeIconColor = (activeSampleSvg && getComputedStyle(activeSampleSvg).color) || 'currentColor';

        var ownSvg = btn.querySelector('svg');
        if (ownSvg) {
          if (idleSampleSvg) {
            var svgCs = getComputedStyle(idleSampleSvg);
            if (svgCs.width && svgCs.width !== 'auto') ownSvg.style.width = svgCs.width;
            if (svgCs.height && svgCs.height !== 'auto') ownSvg.style.height = svgCs.height;
            if (svgCs.opacity) ownSvg.style.opacity = svgCs.opacity;
          }
          ownSvg.style.color = activeState.idleIconColor;
        }

        btn.addEventListener('mouseenter', function() {
          if (!activeState.open) btn.style.backgroundColor = activeState.hoverBg;
        });
        btn.addEventListener('mouseleave', function() {
          if (!activeState.open) btn.style.backgroundColor = 'transparent';
        });

        btn.addEventListener('click', function(e) {
          e.preventDefault();
          e.stopPropagation();
          if (activeState.open) return;

          ensureHostStyle();
          var latest = findSettingsLayout() || layout;
          var res = ensurePane(latest);
          activeState.contentPane = latest.contentPane;
          activeState.leftCol = latest.leftCol;
          activeState.btnEl = btn;
          activeState.open = true;

          if (latest.leftCol) {
            latest.leftCol.style.setProperty('--am-host-hover', activeState.hoverBg || 'rgba(128, 128, 128, 0.06)');
            latest.leftCol.style.setProperty('--am-host-idle-icon', activeState.idleIconColor || 'inherit');
            latest.leftCol.setAttribute('data-am-archive-active', '1');
          }
          applyButtonActiveStyle(btn, true, res.isDark);

          if (latest.contentPane) {
            latest.contentPane.dataset.amPrevDisplay = latest.contentPane.style.display || '';
            latest.contentPane.style.display = 'none';
          }
          res.pane.style.display = 'block';
        });

        // Clicking ANY button inside the entire Settings left sidebar restores the native Settings view
        var bindTarget = layout.leftCol || layout.nav;
        if (!bindTarget.dataset.amSidebarBound) {
          bindTarget.dataset.amSidebarBound = '1';
          bindTarget.addEventListener('click', function(e) {
            var clickedBtn = e.target && e.target.closest ? e.target.closest('button, a, [role="tab"], [role="menuitem"]') : null;
            if (clickedBtn && clickedBtn.id !== 'agy-archive-manager-settings-btn') {
              closeArchivePane();
            }
          }, true);
        }

        // Insert right next to anchorBtn inside the "本地扩展" section so alignment is pixel-identical
        var anchor = layout.anchorBtn;
        var anchorParent = anchor && anchor.parentElement;
        if (layout.localExtContainer) {
          layout.localExtContainer.appendChild(btn);
        } else if (anchor && anchorParent && anchorParent.children.length === 1 && anchorParent.parentElement) {
          var wrapperClone = anchorParent.cloneNode(false);
          wrapperClone.id = 'agy-archive-manager-settings-li';
          wrapperClone.appendChild(btn);
          anchorParent.parentElement.insertBefore(wrapperClone, anchorParent.nextSibling);
        } else if (anchor && anchorParent) {
          anchorParent.insertBefore(btn, anchor.nextSibling);
        } else if (layout.nav.tagName === 'UL' || layout.nav.tagName === 'OL') {
          var li = document.createElement('li');
          li.id = 'agy-archive-manager-settings-li';
          li.appendChild(btn);
          layout.nav.appendChild(li);
        } else {
          layout.nav.appendChild(btn);
        }

        activeState.leftCol = bindTarget;
        activeState.btnEl = btn;
        activeState.contentPane = layout.contentPane;
      }

      window.__archiveManagerDispose = function() {
        clearInterval(window.__archiveManagerTimer);
        closeArchivePane();
        var li = document.getElementById('agy-archive-manager-settings-li');
        var btn = document.getElementById('agy-archive-manager-settings-btn');
        var pane = document.getElementById('agy-archive-manager-settings-pane');
        var hostCss = document.getElementById('agy-archive-manager-host-css');
        if (li) li.remove();
        else if (btn) btn.remove();
        if (pane) pane.remove();
        if (hostCss) hostCss.remove();
        window.__archiveManagerInstalled = '';
      };

      window.__archiveManagerTimer = setInterval(installSettingsHook, 800);
      installSettingsHook();
      return 'installed';
    })();
  `;
}

export function startSettingsInjector(core, options = {}) {
  let stopped = false;
  const sockets = new Map();
  const injectionJs = buildSettingsInjectionScript();

  const command = (entry, method, params = {}) => new Promise((resolve) => {
    if (!entry?.ws || entry.ws.readyState !== 1) return resolve(undefined);
    const id = entry.nextId++;
    const timer = setTimeout(() => {
      entry.pending.delete(id);
      resolve(undefined);
    }, 4000);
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

  const retire = (targetId) => {
    const entry = sockets.get(targetId);
    if (!entry) return;
    sockets.delete(targetId);
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
  };

  async function handleRpcCall(entry, parsed) {
    const { callId, endpoint, method, data } = parsed;
    let result = null;
    let error = null;

    try {
      if (endpoint === '/api/archived') {
        result = await core.listArchivedConversations();
      } else if (endpoint === '/api/subagents' && method === 'GET') {
        result = await core.listSubagentSessions({ parentStatus: data?.parentStatus, skipActiveParents: data?.skipActiveParents });
      } else if (endpoint === '/api/subagents/preview' && method === 'POST') {
        result = await core.previewSubagentCleanup({
          ids: data?.ids, parentStatus: data?.parentStatus, skipActiveParents: data?.skipActiveParents,
        });
      } else if (endpoint === '/api/subagents/delete' && method === 'POST') {
        result = await core.deleteSubagentSessions(data?.ids, {
          expectedKinds: data?.expectedKinds, expectedParentStatuses: data?.expectedParentStatuses,
          expectedParentIds: data?.expectedParentIds,
        });
      } else if (endpoint === '/api/unarchive') {
        result = await core.unarchiveConversations(data?.ids || []);
      } else if (endpoint === '/api/delete') {
        result = await core.deleteConversations(data?.ids || []);
      } else if (endpoint === '/api/settings') {
        result = method === 'POST' ? core.updateSettings(data) : core.getSettings();
      } else if (endpoint === '/api/cleanup/preview') {
        result = await core.getAutoCleanupPreview();
      } else if (endpoint === '/api/cleanup/run') {
        result = await core.runAutoCleanup(true);
      } else if (endpoint === '/api/cleanup/logs') {
        result = core.getCleanupLogs();
      } else {
        throw new Error('Unknown endpoint: ' + endpoint);
      }
    } catch (e) {
      error = e.message;
    }

    const respJs = `
      if (window.__archiveManagerCallbacks && window.__archiveManagerCallbacks[${JSON.stringify(callId)}]) {
        const cb = window.__archiveManagerCallbacks[${JSON.stringify(callId)}];
        delete window.__archiveManagerCallbacks[${JSON.stringify(callId)}];
        ${error ? `cb.reject(new Error(${JSON.stringify(error)}))` : `cb.resolve(${JSON.stringify(result)})`};
      }
    `;

    await command(entry, 'Runtime.evaluate', { expression: respJs });
  }

  async function connectTarget(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = { ws, nextId: 1, pending: new Map() };

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws timeout')), 3000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('ws error')); };
    });

    sockets.set(target.id, entry);

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__archiveManagerRpcBinding') {
          const parsed = JSON.parse(msg.params.payload);
          await handleRpcCall(entry, parsed);
        }
        if (msg.id && entry.pending.has(msg.id)) {
          const cb = entry.pending.get(msg.id);
          entry.pending.delete(msg.id);
          cb(msg);
        }
      } catch {}
    };

    ws.onclose = ws.onerror = () => retire(target.id);

    await command(entry, 'Runtime.enable');
    await command(entry, 'Runtime.addBinding', { name: '__archiveManagerRpcBinding' });
    await command(entry, 'Runtime.evaluate', { expression: injectionJs });
    return entry;
  }

  async function tick() {
    if (stopped) return;
    try {
      let port = '';
      try {
        port = readFileSync(options.portFile || PORT_FILE, 'utf8').split(/\r?\n/)[0].trim();
      } catch {
        return;
      }

      if (!/^\d{1,5}$/.test(port)) return;

      const res = await loopbackFetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return;
      const targets = await res.json();
      const pageTargets = targets.filter((t) =>
        t?.type === 'page' &&
        t?.webSocketDebuggerUrl &&
        typeof t.url === 'string' &&
        !t.url.startsWith('devtools://') &&
        !t.url.startsWith('chrome-extension://')
      );

      const liveIds = new Set(pageTargets.map((t) => t.id));
      for (const id of sockets.keys()) {
        if (!liveIds.has(id)) retire(id);
      }

      for (const target of pageTargets) {
        if (stopped) break;
        try {
          let entry = sockets.get(target.id);
          if (!entry || entry.ws.readyState !== 1) {
            retire(target.id);
            entry = await connectTarget(target);
          } else {
            await command(entry, 'Runtime.evaluate', { expression: injectionJs });
          }
        } catch {
          retire(target.id);
        }
      }
    } catch {}
  }

  const timer = setInterval(tick, 3000);
  tick();

  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await Promise.all([...sockets.entries()].map(async ([id, entry]) => {
        try {
          await command(entry, 'Runtime.evaluate', { expression: 'window.__archiveManagerDispose && window.__archiveManagerDispose()' });
        } catch {}
        retire(id);
      }));
    },
  };
}
