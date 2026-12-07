(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createChatActions(runtime) {
  const {
    forkCore, nodeContains, setTimeout, clearTimeout, getLang, uiText, resolveCascadeId,
    findHostReduxStore, SETTINGS_SEC_ID,
  } = runtime;

  // ── Chat File Link Right-Click Context Menu ────────────────────────────
  const FILE_MENU_CLS = 'ag-cs-file-menu';
  const FILE_TOAST_CLS = 'ag-cs-file-toast';
  let openFileMenu = null;
  let fileToastEl = null;
  let fileToastTimer = null;
  const pendingFileActions = new Map();
  let nextFileActionId = 0;

  function clearFileLinkToast() {
    if (fileToastTimer) {
      clearTimeout(fileToastTimer);
      fileToastTimer = null;
    }
    if (fileToastEl) {
      try {
        fileToastEl.remove();
      } catch {}
      fileToastEl = null;
    }
  }

  function showFileLinkToast(message, isError = false) {
    clearFileLinkToast();
    if (!message || !document.body) return;
    const el = document.createElement('div');
    el.className = FILE_TOAST_CLS + (isError ? ' is-error' : '');
    el.setAttribute('data-ag-no-i18n', '1');
    el.setAttribute('role', 'status');
    el.textContent = String(message);
    document.body.appendChild(el);
    fileToastEl = el;
    fileToastTimer = setTimeout(() => {
      clearFileLinkToast();
    }, 2000);
  }

  function closeFileLinkMenu() {
    if (openFileMenu) {
      try {
        openFileMenu.remove();
      } catch {}
      openFileMenu = null;
    }
  }

  function decodeLocalFileUriForDisplay(rawUri) {
    if (typeof rawUri !== 'string') return null;
    const trimmed = rawUri.trim();
    if (!/^file:\/\//i.test(trimmed)) return null;
    const noFrag = trimmed.split('#')[0].split('?')[0];
    let parsed;
    try {
      parsed = new URL(noFrag);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'file:') return null;
    const host = String(parsed.hostname || '').toLowerCase();
    if (host && host !== 'localhost') return null;
    let decoded = '';
    try {
      decoded = decodeURIComponent(parsed.pathname || '');
    } catch {
      return null;
    }
    if (!decoded || /[\x00-\x1f\x7f]/.test(decoded) || /^[\\/]{2}/.test(decoded)) return null;
    const isWinPath = /^\/[A-Za-z]:(?:\/|$)/.test(decoded);
    const fullPath = isWinPath ? decoded.slice(1).replace(/\//g, '\\') : decoded;
    const sep = isWinPath ? '\\' : '/';
    const cleanNoTrail = fullPath.length > 3 ? fullPath.replace(/[\\/]+$/, '') : fullPath;
    const idx = cleanNoTrail.lastIndexOf(sep);
    const baseName = idx >= 0 ? cleanNoTrail.slice(idx + 1) : cleanNoTrail;
    const dirName = idx >= 0 ? cleanNoTrail.slice(0, idx) : '';
    return { fullPath, baseName: baseName || fullPath, dirName, uri: trimmed };
  }

  function extractHrefFromFiberNode(el) {
    if (!el || typeof el !== 'object') return '';
    let fiberKey = '';
    try {
      const keys = Object.keys(el);
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].startsWith('__reactFiber')) {
          fiberKey = keys[i];
          break;
        }
      }
    } catch {
      return '';
    }
    if (!fiberKey) return '';
    let f = el[fiberKey];
    for (let depth = 0; depth < 8 && f; depth += 1, f = f.return) {
      const mp = f.memoizedProps;
      if (!mp || typeof mp !== 'object') continue;
      if (typeof mp.href === 'string' && /^file:\/\//i.test(mp.href.trim())) {
        return mp.href.trim();
      }
      const nodeHref = mp.node?.properties?.href;
      if (typeof nodeHref === 'string' && /^file:\/\//i.test(nodeHref.trim())) {
        return nodeHref.trim();
      }
    }
    return '';
  }

  function extractLocalFileLinkFromTarget(target) {
    const el = target && target.nodeType === 1 ? target : target?.parentElement;
    if (!el || typeof el.closest !== 'function') return null;
    if (isOwnPluginNode(el) || !el.closest('[data-testid="conversation-view"]')) return null;

    // 1. Direct <a href="file://...">
    const anchor = el.closest('a[href]');
    if (anchor) {
      const href = String(anchor.getAttribute('href') || '').trim();
      if (/^file:\/\//i.test(href)) {
        return decodeLocalFileUriForDisplay(href);
      }
    }

    // 2. Antigravity file mention pill (<bdi class="context-scope-mention"> or inline quotable wrapper)
    const mention = el.closest('bdi.context-scope-mention, [data-quotable-inline="true"], .context-scope-mention');
    if (mention) {
      const fiberHref = extractHrefFromFiberNode(mention) || extractHrefFromFiberNode(mention.parentElement);
      if (fiberHref) {
        return decodeLocalFileUriForDisplay(fiberHref);
      }
    }

    // 3. Fallback: clickable inline file pill inside conversation view whose React fiber carries a file:// href
    const conv = el.closest('[data-testid="conversation-view"]');
    if (conv) {
      let cur = el;
      for (let depth = 0; depth < 3 && cur && cur !== conv; depth += 1, cur = cur.parentElement) {
        const directHref = String(cur.getAttribute?.('data-href') || cur.getAttribute?.('href') || '').trim();
        if (/^file:\/\//i.test(directHref)) {
          return decodeLocalFileUriForDisplay(directHref);
        }
        const fHref = extractHrefFromFiberNode(cur);
        if (fHref) {
          return decodeLocalFileUriForDisplay(fHref);
        }
      }
    }
    return null;
  }

  async function copyPathToClipboard(text) {
    const ui = uiText(getLang());
    let copied = false;
    try {
      if (typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {}
    if (runtime.destroyed || runtime.cfg.fileLinkContextMenu === false) return;
    if (!copied && document.body) {
      const ta = document.createElement('textarea');
      const focused = document.activeElement;
      const selection = document.getSelection?.();
      const ranges = Array.from({ length: selection?.rangeCount || 0 }, (_, i) => selection.getRangeAt(i).cloneRange());
      try {
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
      } catch {} finally {
        ta.remove();
        focused?.focus?.({ preventScroll: true });
        if (selection && ranges.length) {
          selection.removeAllRanges();
          for (const range of ranges) selection.addRange(range);
        }
      }
    }
    showFileLinkToast(copied ? ui.fileMenuCopied : ui.fileMenuCopyFailed, !copied);
  }

  function openFileLinkContextMenu(info, clientX, clientY) {
    closeFileLinkMenu();
    if (!info || !document.body) return;
    const lang = getLang();
    const ui = uiText(lang);
    const copyLabel = ui.fileMenuCopyPath || 'Copy Full Path';
    const openLabel = ui.fileMenuOpen || 'Open file';
    const revealLabel = ui.fileMenuReveal || 'Show in folder';

    const menu = document.createElement('div');
    menu.className = FILE_MENU_CLS;
    menu.setAttribute('data-ag-no-i18n', '1');
    menu.setAttribute('role', 'menu');

    const head = document.createElement('div');
    head.className = 'ag-cs-file-menu-head';
    const nameEl = document.createElement('div');
    nameEl.className = 'ag-cs-file-menu-name';
    nameEl.textContent = info.baseName;
    nameEl.title = info.fullPath;
    head.appendChild(nameEl);
    if (info.dirName) {
      const dirEl = document.createElement('div');
      dirEl.className = 'ag-cs-file-menu-dir';
      dirEl.textContent = info.dirName;
      dirEl.title = info.dirName;
      head.appendChild(dirEl);
    }
    menu.appendChild(head);

    const makeItem = (label, svgPath, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-cs-file-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.innerHTML =
        '<svg class="ag-cs-file-menu-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        svgPath +
        '</svg>' +
        '<span></span>';
      btn.querySelector('span').textContent = label;
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeFileLinkMenu();
        onClick();
      });
      return btn;
    };

    const requestFileAction = (mode) => {
      if (runtime.destroyed || runtime.cfg.fileLinkContextMenu === false) return;
      const send = window[runtime.cfg.binding];
      if (typeof send !== 'function') {
        showFileLinkToast(ui.fileMenuActionUnavailable || 'File action unavailable', true);
        return;
      }
      const requestId = `file-${Date.now()}-${++nextFileActionId}`;
      const timer = setTimeout(() => {
        pendingFileActions.delete(requestId);
        if (!runtime.destroyed && runtime.cfg.fileLinkContextMenu !== false) showFileLinkToast(ui.fileMenuActionFailed || 'File action failed', true);
      }, 15000);
      pendingFileActions.set(requestId, { mode, timer });
      send(JSON.stringify({ action: 'fileLinkAction', mode, uri: info.uri, requestId }));
    };
    menu.appendChild(makeItem(openLabel,
      '<path d="M9.5 2.25H4.25A1.25 1.25 0 0 0 3 3.5v9a1.25 1.25 0 0 0 1.25 1.25h7.5A1.25 1.25 0 0 0 13 12.5V5.75L9.5 2.25z"/><path d="M9.5 2.25v3.5H13"/>',
      () => requestFileAction('open')));
    menu.appendChild(makeItem(revealLabel,
      '<path d="M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.8a1.25 1.25 0 0 1 .95.44l.9 1.06a1.25 1.25 0 0 0 .95.44h3.4a1.25 1.25 0 0 1 1.25 1.25v5.56A1.25 1.25 0 0 1 12.5 13H3.5a1.25 1.25 0 0 1-1.25-1.25V4.25z"/>',
      () => requestFileAction('reveal')));

    menu.appendChild(
      makeItem(
        copyLabel,
        '<rect x="5.25" y="5.25" width="8" height="8" rx="1.25"/><path d="M3.25 10.75A1.25 1.25 0 0 1 2 9.5v-6A1.25 1.25 0 0 1 3.25 2.25h6A1.25 1.25 0 0 1 10.5 3.5"/>',
        () => copyPathToClipboard(info.fullPath)
      )
    );

    menu.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });

    document.body.appendChild(menu);
    openFileMenu = menu;

    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const rect = menu.getBoundingClientRect();
    const x = Math.max(8, Math.min(vw - rect.width - 8, clientX));
    const y = Math.max(8, Math.min(vh - rect.height - 8, clientY));
    menu.style.left = Math.round(x) + 'px';
    menu.style.top = Math.round(y) + 'px';
  }

  function onDocContextMenu(ev) {
    if (runtime.destroyed || runtime.cfg.fileLinkContextMenu === false) {
      if (openFileMenu) closeFileLinkMenu();
      return;
    }
    if (openFileMenu && nodeContains(openFileMenu, ev.target)) return;
    const info = extractLocalFileLinkFromTarget(ev.target);
    if (!info) {
      if (openFileMenu) closeFileLinkMenu();
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
    openFileLinkContextMenu(info, ev.clientX, ev.clientY);
  }

  function isOwnPluginNode(target) {
    const el = target && target.closest ? target : target?.parentElement;
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest(
        '.ag-cs-pinned-dock, .ag-cs-dock-toolbar-btn, .ag-cs-toolbar-pin-group, .ag-cs-toolbar-pin-btn, .ag-cs-menu-pin-btn, .ag-cs-home-panel-seat, .ag-cs-ripple-host, .ag-cs-crab, .ag-cs-inline-stats, .ag-cs-periodic-trigger, .ag-cs-orch-switch, .ag-cs-ps-backdrop, .ag-cs-ps-drawer, .ag-cs-context-ring, .ag-cs-um-ctx-proxy, .ag-cs-ctx-popover, .ag-cs-quota-floating-tip, .ag-cs-effort-popover, .ag-cs-smooth-caret, .ag-cs-compact-hint, .ag-cs-turn-bar, .ag-cs-hud-top-bar, .ag-cs-hud-bottom-bar, .ag-cs-hud-footer-chip, .ag-cs-page-translate-btn, .ag-cs-thought-tr-bar, .ag-cs-thought-tr-btn, .ag-cs-thought-tr-box, .ag-cs-quota-retry-wrap, .ag-cs-quota-chat-card, .ag-cs-file-menu, .ag-cs-file-toast, .ag-cs-fork-btn, .ag-cs-fork-toast, .ag-cs-script-chat-card, #' +
          SETTINGS_SEC_ID +
          ', #ag-claude-studio-css, #ag-claude-style-css'
      )
    );
  }

  // ── Message-level Conversation Fork ─────────────────────────────────────
  const FORK_BTN_CLS = 'ag-cs-fork-btn';
  const FORK_TOAST_CLS = 'ag-cs-fork-toast';
  let forkInFlight = false;
  let forkRequestGen = 0;
  let forkToastEl = null;
  let forkToastTimer = null;
  const forkBtnTargetMap = new WeakMap();
  const knownForkIds = new Set();
  const renamedForkIds = new Set();
  let forkLineageSeeded = false;

  function clearForkToast() {
    if (forkToastTimer !== null) {
      clearTimeout(forkToastTimer);
      forkToastTimer = null;
    }
    if (forkToastEl) {
      try {
        forkToastEl.remove();
      } catch {}
      forkToastEl = null;
    }
  }

  function showForkToast(message, isError = false, durationMs = 2600) {
    clearForkToast();
    if (!message || !document.body) return;
    const el = document.createElement('div');
    el.className = FORK_TOAST_CLS + (isError ? ' is-error' : '');
    el.setAttribute('data-ag-no-i18n', '1');
    el.setAttribute('role', 'status');
    el.textContent = String(message);
    document.body.appendChild(el);
    forkToastEl = el;
    forkToastTimer = setTimeout(() => {
      clearForkToast();
    }, durationMs);
  }

  function removeAllForkButtons(scope = document) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    scope.querySelectorAll('.' + FORK_BTN_CLS).forEach((el) => {
      try {
        el.remove();
      } catch {}
    });
  }

  function clearForkedSidebarRows(scope = document) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    scope.querySelectorAll('[data-ag-cs-forked]').forEach((el) => {
      try {
        el.removeAttribute('data-ag-cs-forked');
      } catch {}
    });
    scope.querySelectorAll('[data-ag-cs-forked-title]').forEach((el) => {
      try {
        el.removeAttribute('data-ag-cs-forked-title');
      } catch {}
    });
    scope.querySelectorAll('[data-ag-cs-fork-tip-owned="1"]').forEach((el) => {
      try {
        el.removeAttribute('title');
        el.removeAttribute('data-ag-cs-fork-tip-owned');
      } catch {}
    });
  }

  function autoRenameNewForks(storeState, lineage) {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore || !storeState) return;
    if (typeof forkCore.findNewForksToRename !== 'function') return;

    const allSummaries =
      typeof forkCore.collectAllSummariesFromStoreState === 'function'
        ? forkCore.collectAllSummariesFromStoreState(storeState)
        : {};
    if (Object.keys(allSummaries).length === 0) return;

    if (!forkLineageSeeded) {
      for (const cid of lineage.keys()) knownForkIds.add(cid);
      forkLineageSeeded = true;
      return;
    }

    const candidates = forkCore.findNewForksToRename({
      storeState,
      knownForkIds,
      renamedForkIds,
    });
    for (const cid of lineage.keys()) knownForkIds.add(cid);
    if (!candidates.length) return;

    const ctx = forkCore.inspectHostForkContext(null, document, window, { needRouter: false });
    const svc = ctx?.svc || runtime.cachedSvc;
    if (!svc || typeof svc.updateConversationAnnotations !== 'function') return;

    for (let i = 0; i < candidates.length; i += 1) {
      const item = candidates[i];
      if (!item || !item.cascadeId || renamedForkIds.has(item.cascadeId)) continue;
      renamedForkIds.add(item.cascadeId);
      forkCore
        .renameForkedConversation({
          svc,
          newCascadeId: item.cascadeId,
          sourceTitle: item.sourceTitle,
          existingTitles: item.existingTitles,
        })
        .then((res) => {
          if (res?.ok && !runtime.destroyed && runtime.cfg.conversationFork !== false) {
            syncForkedSidebarRows();
          }
        })
        .catch(() => {});
    }
  }

  function syncForkedSidebarRows() {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) {
      clearForkedSidebarRows(document);
      return;
    }

    const store = findHostReduxStore();
    let storeState = null;
    try {
      storeState = store && typeof store.getState === 'function' ? store.getState() : null;
    } catch {}
    if (!storeState) return;

    const lineage = forkCore.extractForkLineageMap(storeState);
    autoRenameNewForks(storeState, lineage);

    const rows = document.querySelectorAll('[data-testid="conversation-row-sidebar"][data-cascade-id]');
    if (!rows || rows.length === 0) return;
    const ui = uiText(getLang());

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) continue;
      const cid = String(row.getAttribute('data-cascade-id') || '').trim();
      const info = cid ? lineage.get(cid) : null;
      const titleSpan = row.querySelector?.('span.truncate') || null;
      const titleWrap = titleSpan?.parentElement || null;
      const tipTarget = row.querySelector?.('a[href]') || row;

      if (info) {
        if (row.getAttribute('data-ag-cs-forked') !== '1') {
          row.setAttribute('data-ag-cs-forked', '1');
        }
        if (titleWrap && titleWrap.getAttribute('data-ag-cs-forked-title') !== '1') {
          titleWrap.setAttribute('data-ag-cs-forked-title', '1');
        }
        if (tipTarget) {
          const tip = forkCore.formatForkParentTooltip(info.parentTitle, ui);
          const hasNativeForeignTitle =
            tipTarget.hasAttribute?.('title') && tipTarget.getAttribute?.('data-ag-cs-fork-tip-owned') !== '1';
          if (!hasNativeForeignTitle) {
            if (tipTarget.getAttribute('data-ag-cs-fork-tip-owned') !== '1') {
              tipTarget.setAttribute('data-ag-cs-fork-tip-owned', '1');
            }
            if (tipTarget.getAttribute('title') !== tip) {
              tipTarget.setAttribute('title', tip);
            }
          }
        }
      } else {
        if (row.hasAttribute('data-ag-cs-forked')) {
          row.removeAttribute('data-ag-cs-forked');
        }
        if (titleWrap && titleWrap.hasAttribute('data-ag-cs-forked-title')) {
          titleWrap.removeAttribute('data-ag-cs-forked-title');
        }
        row.querySelectorAll?.('[data-ag-cs-forked-title]').forEach((el) => {
          try {
            el.removeAttribute('data-ag-cs-forked-title');
          } catch {}
        });
        if (tipTarget && tipTarget.getAttribute?.('data-ag-cs-fork-tip-owned') === '1') {
          tipTarget.removeAttribute('title');
          tipTarget.removeAttribute('data-ag-cs-fork-tip-owned');
        }
      }
    }
  }

  function teardownConversationFork() {
    forkRequestGen += 1;
    forkInFlight = false;
    forkLineageSeeded = false;
    knownForkIds.clear();
    renamedForkIds.clear();
    clearForkToast();
    removeAllForkButtons(document);
    clearForkedSidebarRows(document);
  }

  function readFiberLatestStatus(el) {
    if (!el || typeof el !== 'object') return 'unknown';
    let key = '';
    try {
      const keys = Object.keys(el);
      key =
        keys.find((k) => k.startsWith('__reactFiber$')) ||
        keys.find((k) => k.startsWith('__reactFiber')) ||
        '';
    } catch {
      return 'unknown';
    }
    let f = key ? el[key] : null;
    for (let i = 0; f && i < 60; i += 1, f = f.return) {
      const mp = f.memoizedProps;
      if (!mp || typeof mp !== 'object') continue;
      if (mp.isLatest === true || mp.container?.isLatest === true) return 'latest';
      if (mp.isLatest === false || mp.container?.isLatest === false) return 'historical';
    }
    return 'unknown';
  }

  function isConfirmedLatestCompletedTurn(toolbarEl, respEl) {
    if (!toolbarEl && !respEl) return false;
    if (
      toolbarEl?.closest?.('fieldset[disabled]') ||
      forkCore?.isTurnRunningFromFiber?.(toolbarEl, respEl)
    ) {
      return false;
    }
    const statusFromToolbar = readFiberLatestStatus(toolbarEl);
    const status = statusFromToolbar !== 'unknown' ? statusFromToolbar : readFiberLatestStatus(respEl);
    return status === 'latest';
  }

  function evaluateForkTarget(toolbarEl, respEl, btn, needRouter = true) {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) return { ok: false };
    if (btn && !btn.isConnected) return { ok: false };
    if (toolbarEl && toolbarEl.isConnected === false) return { ok: false };
    if (toolbarEl?.closest?.('[data-testid="subagent-tab-conversation"]')) return { ok: false };

    const btnContainer = btn?.parentElement || null;
    const fs = (toolbarEl || btnContainer)?.closest?.('fieldset');
    const disabledFs = Boolean(
      toolbarEl?.closest?.('fieldset[disabled]') ||
        (fs && (fs.disabled === true || fs.hasAttribute?.('disabled')))
    );
    if (disabledFs || forkCore.isTurnRunningFromFiber(toolbarEl || btn, respEl)) {
      return { ok: false };
    }
    if (
      (btnContainer && forkCore.hasNativeForkButton(btnContainer)) ||
      (toolbarEl && forkCore.hasNativeForkButton(toolbarEl))
    ) {
      return { ok: false };
    }

    const ctx = forkCore.inspectHostForkContext(toolbarEl || btn, document, window, { needRouter });
    const cascadeId =
      ctx.cascadeId ||
      resolveCascadeId(
        toolbarEl?.closest?.('[data-testid="conversation-view"]')?.querySelector?.('[data-testid="agent-input-box"]') ||
          document.querySelector('[data-testid="agent-input-box"]')
      );
    const ok = Boolean(
      !ctx.nativeForkEnabled &&
        !ctx.isBattleConversation &&
        !ctx.isRunning &&
        ctx.forkCapable &&
        ctx.svc &&
        typeof ctx.svc.forkConversation === 'function' &&
        cascadeId
    );
    return { ok, ctx, cascadeId };
  }

  function findResponseElForToolbar(toolbarEl) {
    if (!toolbarEl) return null;
    const direct = toolbarEl.closest?.('[data-testid="agent-response"]');
    if (direct) return direct;
    const fs = toolbarEl.closest?.('fieldset') || toolbarEl;
    let prev = fs.previousElementSibling;
    for (let i = 0; i < 6 && prev; i += 1, prev = prev.previousElementSibling) {
      if (prev.matches?.('[data-testid="agent-response"]')) return prev;
      const nested = prev.querySelector?.('[data-testid="agent-response"]');
      if (nested) return nested;
    }
    const parent = fs.parentElement;
    if (parent && typeof parent.querySelector === 'function') {
      const siblingResp = parent.querySelector('[data-testid="agent-response"]');
      if (siblingResp && !siblingResp.closest?.('[data-testid="subagent-tab-conversation"]')) {
        return siblingResp;
      }
    }
    return null;
  }

  function countNativeButtonsInRow(rowEl) {
    if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return 0;
    const btns = rowEl.querySelectorAll('button');
    let count = 0;
    for (let i = 0; i < btns.length; i += 1) {
      if (btns[i] && !isOwnPluginNode(btns[i])) count += 1;
    }
    return count;
  }

  function findForkButtonHostCandidates() {
    const candidates = [];
    const seenContainers = new Set();
    const toolbars = Array.from(document.querySelectorAll('[data-testid="cascade-system-message-toolbar"]'));

    if (toolbars.length > 0) {
      for (let i = 0; i < toolbars.length; i += 1) {
        const toolbar = toolbars[i];
        if (!toolbar || toolbar.closest?.('[data-testid="subagent-tab-conversation"]')) {
          removeAllForkButtons(toolbar);
          continue;
        }
        const row =
          toolbar.querySelector?.('div.flex.shrink-0.items-center') ||
          toolbar.querySelector?.('.flex.shrink-0.items-center');
        const btnContainer = row && countNativeButtonsInRow(row) >= 1 ? row : null;
        if (!btnContainer || seenContainers.has(btnContainer)) continue;
        seenContainers.add(btnContainer);
        candidates.push({
          toolbarEl: toolbar,
          btnContainer,
          respEl: findResponseElForToolbar(toolbar),
        });
      }
      return candidates;
    }

    const resps = Array.from(document.querySelectorAll('[data-testid="agent-response"]'));
    for (let i = 0; i < resps.length; i += 1) {
      const resp = resps[i];
      if (!resp || resp.closest?.('[data-testid="subagent-tab-conversation"]')) continue;
      const scopes = [resp, resp.parentElement].filter(Boolean);
      for (let s = 0; s < scopes.length; s += 1) {
        const rows = Array.from(
          scopes[s].querySelectorAll?.('div.flex.shrink-0.items-center, .flex.shrink-0.items-center') || []
        );
        for (let r = 0; r < rows.length; r += 1) {
          const row = rows[r];
          if (!row || seenContainers.has(row)) continue;
          if (row.closest?.('[data-testid="subagent-tab-conversation"]')) continue;
          if (countNativeButtonsInRow(row) < 2) continue;
          seenContainers.add(row);
          candidates.push({
            toolbarEl: row.closest?.('[data-testid="cascade-system-message-toolbar"]') || row,
            btnContainer: row,
            respEl: resp,
          });
        }
      }
    }
    return candidates;
  }

  async function handleForkClick(btn, initialToolbarEl, initialRespEl) {
    if (forkInFlight || runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) return;
    const meta = forkBtnTargetMap.get(btn) || { toolbarEl: initialToolbarEl, respEl: initialRespEl };
    const toolbarEl = meta.toolbarEl || initialToolbarEl;
    const respEl = meta.respEl || initialRespEl;
    const ui = uiText(getLang());

    const preCheck = evaluateForkTarget(toolbarEl, respEl, btn, true);
    if (!preCheck.ok) {
      showForkToast(ui.forkUnavailable || 'Conversation forking is unavailable here', true, 3600);
      return;
    }
    const cascadeId = preCheck.cascadeId;

    const reqGen = ++forkRequestGen;
    forkInFlight = true;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.setAttribute('aria-busy', 'true');
    showForkToast(ui.forkCreating || 'Creating forked conversation…', false, 15000);

    try {
      let stepIndex = forkCore.extractStepIndexFromFiber(toolbarEl || btn, respEl, document);
      if (stepIndex < 0 && typeof preCheck.ctx.svc.getCascadeTrajectory === 'function') {
        try {
          const trajRes = await preCheck.ctx.svc.getCascadeTrajectory({ cascadeId });
          if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;
          stepIndex = forkCore.extractStepIndexFromTrajectory(trajRes, respEl || toolbarEl, document);
        } catch {}
      }
      if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;

      const postCheck = evaluateForkTarget(toolbarEl, respEl, btn, true);
      if (!postCheck.ok || postCheck.cascadeId !== cascadeId) {
        const abortUi = uiText(getLang());
        showForkToast(abortUi.forkUnavailable || 'Conversation forking is unavailable here', true, 3600);
        return;
      }

      if (stepIndex < 0 && !isConfirmedLatestCompletedTurn(toolbarEl, respEl)) {
        const abortUi = uiText(getLang());
        showForkToast(abortUi.forkUnavailable || 'Conversation forking is unavailable here', true, 3600);
        return;
      }

      const storeForRename = postCheck.ctx.store || preCheck.ctx.store || findHostReduxStore();
      let sourceTitle = '';
      const existingTitles = [];
      try {
        const st = storeForRename && typeof storeForRename.getState === 'function' ? storeForRename.getState() : null;
        const allSummaries = st ? forkCore.collectAllSummariesFromStoreState(st) : {};
        if (allSummaries[cascadeId]) {
          sourceTitle = forkCore.getConversationDisplayTitle(allSummaries[cascadeId]);
        }
        for (const k of Object.keys(allSummaries)) {
          const t = forkCore.getConversationDisplayTitle(allSummaries[k]);
          if (t) existingTitles.push(t);
        }
      } catch {}
      if (!sourceTitle) {
        try {
          const safeCid = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(cascadeId) : cascadeId.replace(/"/g, '\\"');
          const rowSpan = document.querySelector(`[data-testid="conversation-row-sidebar"][data-cascade-id="${safeCid}"] span.truncate`);
          sourceTitle = String(rowSpan?.textContent || '').trim();
        } catch {}
      }

      const payload = forkCore.buildForkPayload(cascadeId, stepIndex, 1);
      const res = await postCheck.ctx.svc.forkConversation(payload);
      if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;

      const newCascadeId = forkCore.extractNewCascadeId(res);
      if (!newCascadeId) {
        const emptyErr = new Error('The server returned no conversation to fork into.');
        emptyErr.code = 'no_target';
        throw emptyErr;
      }

      knownForkIds.add(newCascadeId);
      renamedForkIds.add(newCascadeId);
      const freshUi = uiText(getLang());
      showForkToast(freshUi.forkCreated || 'Forked conversation created', false, 2600);
      const renamePromise =
        typeof forkCore.renameForkedConversation === 'function'
          ? forkCore
              .renameForkedConversation({
                svc: postCheck.ctx.svc || preCheck.ctx.svc,
                newCascadeId,
                sourceTitle,
                existingTitles,
              })
              .catch(() => ({ ok: false, title: '' }))
          : Promise.resolve({ ok: false, title: '' });
      const navPromise = forkCore.navigateToForkedConversation({
        router: postCheck.ctx.router || preCheck.ctx.router,
        newCascadeId,
        newProjectId: res?.newProjectId || '',
        win: window,
      });
      await Promise.allSettled([navPromise, renamePromise]);
      if (reqGen === forkRequestGen && !runtime.destroyed && runtime.cfg.conversationFork !== false) {
        syncForkedSidebarRows();
      }
    } catch (err) {
      if (reqGen !== forkRequestGen || runtime.destroyed || runtime.cfg.conversationFork === false) return;
      const errUi = uiText(getLang());
      const kind = forkCore.classifyForkError(err);
      const msg =
        kind === 'subagent'
          ? errUi.forkSubagentUnsupported || 'Conversations that invoked subagents cannot be forked yet'
          : errUi.forkFailed || 'Failed to fork conversation';
      showForkToast(msg, true, 4500);
    } finally {
      if (reqGen === forkRequestGen) {
        forkInFlight = false;
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.classList.remove('is-loading');
          btn.removeAttribute('aria-busy');
        }
      }
    }
  }

  function syncConversationForkButtons() {
    if (runtime.destroyed || runtime.cfg.conversationFork === false || !forkCore) {
      removeAllForkButtons(document);
      if (runtime.cfg.conversationFork === false) clearForkToast();
      return;
    }

    const subagentForkBtns = document.querySelectorAll('[data-testid="subagent-tab-conversation"] .' + FORK_BTN_CLS);
    subagentForkBtns.forEach((el) => {
      try {
        el.remove();
      } catch {}
    });

    const candidates = findForkButtonHostCandidates();
    if (candidates.length === 0) {
      removeAllForkButtons(document);
      return;
    }

    const hostCtx = forkCore.inspectHostForkContext(
      candidates[0].toolbarEl || candidates[0].btnContainer,
      document,
      window,
      { needRouter: false }
    );
    if (hostCtx.nativeForkEnabled || hostCtx.isBattleConversation || !hostCtx.forkCapable) {
      removeAllForkButtons(document);
      return;
    }

    const ui = uiText(getLang());
    const btnLabel = ui.forkBtnLabel || 'Fork conversation';
    const btnTitle = ui.forkBtnTitle || 'Fork conversation from here';
    const activeButtons = new Set();

    for (let i = 0; i < candidates.length; i += 1) {
      const { toolbarEl, btnContainer, respEl } = candidates[i];
      if (
        forkCore.hasNativeForkButton(btnContainer) ||
        (toolbarEl && toolbarEl !== btnContainer && forkCore.hasNativeForkButton(toolbarEl))
      ) {
        removeAllForkButtons(btnContainer);
        if (toolbarEl && toolbarEl !== btnContainer) removeAllForkButtons(toolbarEl);
        continue;
      }

      const fs = (toolbarEl || btnContainer).closest?.('fieldset');
      const disabledFs = Boolean(fs && (fs.disabled === true || fs.hasAttribute?.('disabled')));
      const running = disabledFs || forkCore.isTurnRunningFromFiber(toolbarEl || btnContainer, respEl);
      if (running) {
        removeAllForkButtons(btnContainer);
        continue;
      }

      let btn = btnContainer.querySelector?.('.' + FORK_BTN_CLS) || null;
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = FORK_BTN_CLS;
        btn.setAttribute('data-ag-no-i18n', '1');
        btn.setAttribute('aria-label', btnLabel);
        btn.setAttribute('title', btnTitle);
        // Material Symbols "fork_left" (Apache-2.0) — matches Antigravity's native fork icon 1:1
        btn.innerHTML =
          '<svg viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
          '<path d="M530-140V-290.77q-18.77-68.62-66-101.81T360.85-425.77q-16.39,0-33.15,1.88t-32.77,4.65l73.39,74l-42.15,42.15L180-449.23L326.15-595.38l42.15,42.15l-73.39,74q14.77-2.77 30.54-4.15t32.92-1.38q49.39,0 93.96,18.69T530-407.54V-704.69l-74,74l-42.15-42.77L560-819.61L706.15-673.46L664-631.31l-74-73.39V-140H530Z"/>' +
          '</svg>';
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          handleForkClick(btn, toolbarEl, respEl);
        });

        const firstNativeBtn =
          Array.from(btnContainer.children || []).find((c) => c.tagName === 'BUTTON' && !isOwnPluginNode(c)) ||
          Array.from(btnContainer.querySelectorAll?.('button') || []).find((b) => !isOwnPluginNode(b));
        if (firstNativeBtn && firstNativeBtn.parentElement === btnContainer) {
          btnContainer.insertBefore(btn, firstNativeBtn.nextSibling);
        } else {
          btnContainer.appendChild(btn);
        }
      } else {
        if (btn.getAttribute('aria-label') !== btnLabel) btn.setAttribute('aria-label', btnLabel);
        if (btn.getAttribute('title') !== btnTitle) btn.setAttribute('title', btnTitle);
      }

      forkBtnTargetMap.set(btn, { toolbarEl, respEl });
      activeButtons.add(btn);
    }

    document.querySelectorAll('.' + FORK_BTN_CLS).forEach((el) => {
      if (!activeButtons.has(el)) {
        try {
          el.remove();
        } catch {}
      }
    });
  }

  return {
    pendingFileActions, clearFileLinkToast, showFileLinkToast, closeFileLinkMenu,
    onDocContextMenu, isOwnPluginNode, syncForkedSidebarRows, teardownConversationFork,
    syncConversationForkButtons,
    get openFileMenu() { return openFileMenu; },
  };
});
