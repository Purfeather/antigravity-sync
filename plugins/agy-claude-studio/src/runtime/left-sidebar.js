(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createLeftSidebar(runtime) {
  const HEADER = 'button[data-testid="project-header"]';
  const ROW = '[data-testid="conversation-row-sidebar"]';
  const SECTION = '[data-testid="section-header"]';
  const NAV = '[data-testid="new-conversation-button"], [data-testid="automations-button"], [data-testid="plugins-button"]';
  const EMPTY = /^(?:No conversations yet|还没有对话|尚無對話|仲未有對話|会話はまだありません)$/i;
  const PROJECTS = /^(?:Projects|项目|專案|プロジェクト)$/i;
  const GUIDE = 'data-ag-cs-tree-row';
  const ACTIVE = 'data-ag-cs-project-active';
  const EMPTY_HEADER = 'data-ag-cs-empty-project';
  const PLACEHOLDER = 'data-ag-cs-empty-placeholder';
  const SECTION_CLASS = 'ag-cs-sidebar-extensions';
  let tagged = new Map();
  let emptyFolders = new Map();
  let section = null;
  let collapsed = false;
  let launchGeneration = 0;

  function pane() {
    const split = document.querySelector('[data-testid="sidebar-split"]');
    const left = split?.children?.[0];
    if (!left?.querySelector?.('[data-testid="new-conversation-button"]') ||
        left.querySelector('[data-testid="conversation-view"], [data-testid="agent-input-box"], [data-testid="aux-pane-split"]')) return null;
    return left;
  }

  function placeholder(body) {
    // Match a whole, single-purpose text row, not arbitrary descendant text or a chat title.
    let el = body;
    for (let i = 0; i < 8 && el; i++) {
      if (!['DIV', 'SPAN', 'P', 'LI'].includes(el.tagName) ||
          el.hasAttribute('tabindex') || el.hasAttribute('contenteditable') ||
          (el.hasAttribute('role') && !['note', 'status', 'presentation'].includes(el.getAttribute('role')))) return false;
      if (!el.children.length) return EMPTY.test(String(body.textContent || '').trim());
      if (el.children.length !== 1) return false;
      el = el.children[0];
    }
    return false;
  }

  function folderFor(header, left) {
    // Never infer membership from indentation or the nearest preceding header. Require
    // an isolated pair: one header (possibly wrapped), then a distinct content branch.
    for (let h = header, depth = 0; h && depth < 4; h = h.parentElement, depth++) {
      const group = h.parentElement;
      if (!group || group === left) break;
      if (group.children.length !== 2 || group.children[0] !== h) continue;
      const body = group.children[1];
      if (group.querySelectorAll(HEADER).length !== 1 ||
          group.querySelector(SECTION + ', ' + NAV) || h.querySelector(ROW)) continue;
      const rows = body.matches(ROW) ? [body] : Array.from(body.querySelectorAll(ROW));
      if (rows.length) return { rows };
      if (placeholder(body)) return { empty: body };
    }
    return null;
  }

  function openDisclosure(header) {
    return header.getAttribute('aria-expanded') === 'true' && !header.disabled &&
      !header.hasAttribute('disabled') && header.getAttribute('aria-disabled') !== 'true' &&
      !header.hasAttribute('aria-haspopup');
  }
  function plainClick(ev) {
    return ev?.isTrusted === true && !ev.defaultPrevented && !ev.ctrlKey && !ev.altKey &&
      !ev.shiftKey && !ev.metaKey && (ev.button == null || ev.button === 0);
  }

  function isRowSelected(row) {
    return row.getAttribute('data-selected') === 'true' ||
      row.getAttribute('aria-current') === 'page' ||
      row.getAttribute('aria-selected') === 'true';
  }

  function parseTranslateY(el) {
    const raw = el?.style?.transform || el?.getAttribute?.('style') || '';
    const m = /translateY\(\s*(-?\d+(?:\.\d+)?)px\s*\)/i.exec(raw);
    return m ? Number(m[1]) : null;
  }

  function sortedFlatEntries(list) {
    const entries = Array.from(list.children).map((el, idx) => ({
      el, idx, y: parseTranslateY(el),
    }));
    entries.sort((a, b) => {
      if (a.y !== null && b.y !== null) return a.y - b.y || a.idx - b.idx;
      if (a.y === null && b.y === null) return a.idx - b.idx;
      return a.y === null ? (a.idx === 0 ? -1 : 1) : (b.idx === 0 ? 1 : -1);
    });
    return entries;
  }

  function flatEmptyFor(header, left) {
    if (!header || !left) return null;
    for (const container of left.querySelectorAll('[data-testid="conversation-list-sidebar"]')) {
      for (const list of Array.from(container.children).filter(c => c.tagName === 'DIV')) {
        const entries = sortedFlatEntries(list);
        for (let i = 0; i < entries.length; i++) {
          const item = entries[i].el;
          const hdr = item.matches?.(HEADER) ? item : item.querySelector?.(HEADER);
          if (hdr !== header) continue;
          if (!openDisclosure(hdr)) return null;
          const nextItem = entries[i + 1]?.el;
          if (!nextItem || nextItem.matches?.(SECTION) || nextItem.querySelector?.(SECTION) ||
              nextItem.matches?.(HEADER) || nextItem.querySelector?.(HEADER) ||
              nextItem.matches?.(ROW) || nextItem.querySelector?.(ROW) ||
              !placeholder(nextItem)) return null;
          const hdrDropId = item.getAttribute?.('data-sidebar-section-drop-id') ||
            hdr.getAttribute?.('data-sidebar-section-drop-id') || '';
          const nextDropId = nextItem.getAttribute?.('data-sidebar-section-drop-id') || '';
          if (hdrDropId && nextDropId && hdrDropId !== nextDropId) return null;
          return nextItem;
        }
      }
    }
    return null;
  }

  function syncFolders(left) {
    const next = new Map(), empties = new Map(), matchedHeaders = new Set();
    const { sidebarPolish, sidebarEmptyCollapse } = runtime.cfg;
    if (left && (sidebarPolish || sidebarEmptyCollapse)) {
      for (const header of left.querySelectorAll(HEADER)) {
        const folder = folderFor(header, left);
        if (!folder) continue;
        matchedHeaders.add(header);
        if (sidebarPolish && folder.rows) {
          for (const row of folder.rows) next.set(row, [GUIDE, '1']);
          if (folder.rows.some(isRowSelected)) next.set(header, [ACTIVE, '1']);
        }
        if (sidebarEmptyCollapse && folder.empty && openDisclosure(header)) {
          const prev = emptyFolders.get(header);
          const name = header.textContent;
          const open = prev?.body === folder.empty && prev.name === name && prev.open;
          empties.set(header, { body: folder.empty, name, open: !!open });
          next.set(header, [EMPTY_HEADER, open ? 'expanded' : 'collapsed']);
          next.set(folder.empty, [PLACEHOLDER, open ? 'shown' : 'hidden']);
        }
      }
      if (sidebarPolish || sidebarEmptyCollapse) {
        for (const container of left.querySelectorAll('[data-testid="conversation-list-sidebar"]')) {
          for (const list of Array.from(container.children).filter(c => c.tagName === 'DIV')) {
          const entries = sortedFlatEntries(list);
          let currentHeader = null, currentHeaderDropId = '', currentRows = [], currentEmpty = null;
          const flushProject = () => {
            if (sidebarPolish && currentHeader && currentRows.length) {
              for (const row of currentRows) next.set(row, [GUIDE, '1']);
              if (currentRows.some(isRowSelected)) next.set(currentHeader, [ACTIVE, '1']);
            }
            if (sidebarEmptyCollapse && currentHeader && !currentRows.length && currentEmpty) {
              const prev = emptyFolders.get(currentHeader);
              const name = currentHeader.textContent;
              const open = prev?.body === currentEmpty && prev.name === name && prev.open;
              empties.set(currentHeader, { body: currentEmpty, name, open: !!open, flat: true });
              next.set(currentHeader, [EMPTY_HEADER, open ? 'expanded' : 'collapsed']);
              next.set(currentEmpty, [PLACEHOLDER, open ? 'shown' : 'hidden']);
            }
            currentHeader = null;
            currentHeaderDropId = '';
            currentRows = [];
            currentEmpty = null;
          };
          for (const { el: item } of entries) {
            if (item.matches?.(SECTION) || item.querySelector?.(SECTION)) {
              flushProject();
              continue;
            }
            const hdr = item.matches?.(HEADER) ? item : item.querySelector?.(HEADER);
            if (hdr) {
              flushProject();
              if (!matchedHeaders.has(hdr) && openDisclosure(hdr)) {
                currentHeader = hdr;
                currentHeaderDropId = item.getAttribute?.('data-sidebar-section-drop-id') ||
                  hdr.getAttribute?.('data-sidebar-section-drop-id') || '';
              }
              continue;
            }
            const rowEl = item.matches?.(ROW) ? item : item.querySelector?.(ROW);
            if (rowEl) {
              if (currentHeader) {
                currentRows.push(rowEl);
                currentEmpty = null;
              }
              continue;
            }
            const itemDropId = item.getAttribute?.('data-sidebar-section-drop-id') || '';
            if (currentHeader && !currentRows.length && !currentEmpty && placeholder(item) &&
                (!currentHeaderDropId || !itemDropId || currentHeaderDropId === itemDropId)) {
              currentEmpty = item;
              continue;
            }
            flushProject();
          }
          flushProject();
          }
        }
      }
    }
    for (const [el, [attr]] of tagged) {
      if (next.get(el)?.[0] !== attr) el.removeAttribute(attr);
    }
    for (const [el, [attr, value]] of next) {
      if (el.getAttribute(attr) !== value) el.setAttribute(attr, value);
    }
    tagged = next;
    emptyFolders = empties;
  }

  function onEmptyProjectClick(ev) {
    if (!runtime.cfg.sidebarEmptyCollapse || !emptyFolders.size || !plainClick(ev)) return false;
    const header = ev.target?.closest?.(HEADER);
    const state = emptyFolders.get(header);
    const left = state && pane();
    // React may have changed the folder between the last observer pass and this click.
    if (!state || !left?.contains(header) || !openDisclosure(header) || state.name !== header.textContent ||
        ev.target.closest('button, a, [role="button"], [role="menuitem"], [aria-haspopup], [tabindex], input') !== header) return false;
    const validBody = state.flat
      ? (state.body?.isConnected && left.contains(state.body) && flatEmptyFor(header, left) === state.body)
      : (folderFor(header, left)?.empty === state.body);
    if (!validBody) return false;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation?.();
    state.open = !state.open;
    header.setAttribute(EMPTY_HEADER, state.open ? 'expanded' : 'collapsed');
    state.body.setAttribute(PLACEHOLDER, state.open ? 'shown' : 'hidden');
    return true;
  }

  function sectionSlot(left) {
    if (!left) return null;
    const headings = Array.from(left.querySelectorAll(SECTION)).filter(el =>
      PROJECTS.test(String(el.querySelector('h2')?.textContent || '').trim()));
    if (headings.length !== 1) return null;
    const projects = headings[0], nav = Array.from(left.querySelectorAll(NAV));
    for (let before = projects; before !== left; before = before.parentElement) {
      const parent = before?.parentElement;
      if (!parent) break;
      // Inserting before a larger wrapper is only safe if Projects is its first section.
      if (before !== projects && before.querySelector(SECTION + ', ' + HEADER) !== projects) break;
      const kids = Array.from(parent.children), index = kids.indexOf(before);
      if (nav.length && nav.every(n => kids.slice(0, index).some(k => k === n || k.contains(n)))) {
        return { parent, before };
      }
    }
    return null;
  }

  function safeViewPath(viewPath) {
    if (typeof viewPath !== 'string' || !viewPath) return '';
    if (viewPath.length > 120 || /[\x00-\x1f\x7f\s\\?#%]|\/\//.test(viewPath) ||
        viewPath.split('/').some(seg => seg === '.' || seg === '..')) return null;
    return viewPath;
  }

  function canvasRoute(routes, id, viewPath) {
    // A function named "navigate" alone proves nothing. Only accept an advertised
    // concrete path or unambiguous named parameters in this namespace. Never probe
    // unknown routes by navigating, invent a wildcard meaning, or replace location.
    const safePath = viewPath === undefined ? '' : safeViewPath(viewPath);
    if (safePath === null || !routes || typeof routes !== 'object' || typeof id !== 'string' ||
        !/^[\w.-]+(?:\/[\w.-]+)+$/.test(id) || id.length > 120 ||
        id.split('/').some(part => part === '.' || part === '..')) return null;
    const has = path => {
      if (!Object.hasOwn(routes, path)) return false;
      const record = routes[path];
      return record && typeof record === 'object' && (!record.fullPath || record.fullPath === path);
    };
    const root = '/view/sidecar/', concrete = root + id;
    if (has(concrete)) return { to: concrete };
    if (has(root + '$sidecarId')) return { to: root + '$sidecarId', params: { sidecarId: id } };
    const pieces = id.split('/');
    if (pieces.length === 2 && has(root + '$pluginId/$panelId')) {
      return { to: root + '$pluginId/$panelId', params: { pluginId: pieces[0], panelId: pieces[1] } };
    }
    if (safePath && has('/view/$viewId')) {
      return { to: '/view/$viewId', params: { viewId: 'sidecar/' + id + ':' + safePath } };
    }
    return null;
  }

  function getRouter(left) {
    const valid = r => r && typeof r.navigate === 'function' && r.routesByPath;
    try {
      if (valid(window.__TSR_ROUTER__)) return window.__TSR_ROUTER__;
      // Read only the ancestry of a native sidebar node, never the entire React tree.
      const node = left?.querySelector('[data-testid="new-conversation-button"]');
      const key = node && Object.keys(node).find(k => k.startsWith('__reactFiber'));
      for (let f = key && node[key], i = 0; f && i < 512; f = f.return, i++) {
        const value = f.memoizedProps?.value;
        if (valid(value)) return value;
        if (valid(value?.router)) return value.router;
      }
    } catch {}
    return null;
  }

  function currentPath(router) {
    try { return router?.state?.location?.pathname || window.location?.pathname || ''; } catch { return ''; }
  }

  function decodePathSafe(p) {
    try { return decodeURIComponent(p); } catch { return p; }
  }

  function matchRouteBase(path, base) {
    if (!path) return false;
    if (path === base) return true;
    return base.endsWith('/') ? path.startsWith(base) : path.startsWith(base + '/');
  }

  function activeCanvas(items, router) {
    // Match only whole IDs (including the single-parameter encoding), never a prefix.
    const matches = Array.isArray(router?.state?.matches) ? router.state.matches : [];
    const raw = String(currentPath(router));
    const trimmed = raw.replace(/\/$/, '');
    const decoded = decodePathSafe(raw);
    const decodedTrimmed = decoded.replace(/\/$/, '');
    for (const item of items) {
      const { sidecarId } = item;
      const rawVP = item.hasDeclaredView === false ? '' : (item.rawViewPath || item.viewPath || '');
      const p = safeViewPath(rawVP);
      const viewId = p ? 'sidecar/' + sidecarId + ':' + p : '';
      if (viewId && matches.some(m => typeof m?.params?.viewId === 'string' && m.params.viewId === viewId)) {
        return sidecarId;
      }
      if (['/view/sidecar/' + sidecarId, '/view/sidecar/' + encodeURIComponent(sidecarId)].some(
          legacy => trimmed === legacy || decodedTrimmed === legacy)) {
        return sidecarId;
      }
      if (viewId) {
        const encodedBase = '/view/' + encodeURIComponent(viewId);
        const decodedBase = '/view/' + viewId;
        if (matchRouteBase(raw, encodedBase) || matchRouteBase(raw, decodedBase) ||
            matchRouteBase(decoded, decodedBase)) {
          return sidecarId;
        }
      }
    }
    return '';
  }

  async function launch(id, owner, btn) {
    const gen = ++launchGeneration;
    const current = () => gen === launchGeneration && !runtime.destroyed && runtime.cfg.sidebarExtensionsSection &&
      section === owner && !collapsed && owner.rows.get(id) === btn && btn.isConnected &&
      owner.list.contains(btn) && owner.node.isConnected && sectionSlot(pane())?.parent === owner.node.parentElement;
    const readMeta = () => runtime.discoverHostSidecarPlugins(true).map.get(id);
    const meta = readMeta();
    if (!current() || !meta) return;
    const viewPath = meta.hasDeclaredView === false ? '' : (meta.rawViewPath || meta.viewPath || '/');
    const router = getRouter(pane());
    const startPath = currentPath(router);
    if (activeCanvas([meta], router)) return;
    try {
      const route = canvasRoute(router?.routesByPath, id, viewPath);
      if (route) {
        await router.navigate(route);
        if (current()) runtime.scheduleSync();
        return;
      }
    } catch { /* Missing/rejected route: ask the existing host Sidecar adapter once. */ }
    if (currentPath(router) === startPath && current() && readMeta()) {
      runtime.openSidebarSidecar(id);
      runtime.scheduleSync();
    }
  }

  function removeSection() {
    if (section) {
      launchGeneration++;
      section.node.remove(); // The only node we remove is our own section.
      section = null;
    }
  }

  function createSection() {
    const el = (tag, cls) => {
      const n = document.createElement(tag);
      n.className = cls;
      return n;
    };
    const node = el('section', SECTION_CLASS);
    node.setAttribute('data-ag-no-i18n', '1');
    const toggle = el('button', 'ag-cs-ext-toggle');
    toggle.type = 'button';
    const chevron = el('span', 'ag-cs-ext-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    const label = el('span', 'ag-cs-ext-label'), count = el('span', 'ag-cs-ext-count');
    const list = el('div', 'ag-cs-ext-list');
    toggle.append(chevron, label, count);
    node.append(toggle, list);
    const owner = { node, toggle, label, count, list, signature: '', rows: new Map() };
    toggle.addEventListener('click', ev => {
      if (!plainClick(ev) || !node.isConnected || section !== owner || !runtime.cfg.sidebarExtensionsSection) return;
      launchGeneration++;
      collapsed = !collapsed;
      syncDisclosure(owner);
    });
    return owner;
  }

  function syncDisclosure(s) {
    const expanded = String(!collapsed);
    if (s.toggle.getAttribute('aria-expanded') !== expanded) s.toggle.setAttribute('aria-expanded', expanded);
    s.list.hidden = collapsed;
  }

  function syncSection(left) {
    const slot = runtime.cfg.sidebarExtensionsSection && sectionSlot(left);
    if (!slot) {
      removeSection();
      if (!runtime.cfg.sidebarExtensionsSection) collapsed = false;
      return;
    }
    const items = Array.from(runtime.discoverHostSidecarPlugins().map.values());
    // Never list guesses from the pin defaults; an unavailable registry means no entries.
    const s = section ||= createSection();
    const kids = Array.from(slot.parent.children);
    if (s.node.parentElement !== slot.parent || kids[kids.indexOf(slot.before) - 1] !== s.node) {
      slot.parent.insertBefore(s.node, slot.before);
    }
    const lang = runtime.getLang();
    const title = ({ en: 'Extensions', ja: '拡張機能', 'zh-TW': '擴充功能', yue: '擴充功能' })[lang] || '扩展';
    if (s.label.textContent !== title) s.label.textContent = title;
    if (s.count.textContent !== String(items.length)) s.count.textContent = String(items.length);
    syncDisclosure(s);
    const sig = JSON.stringify(items.map(({ sidecarId, title }) => [sidecarId, title]));
    if (s.signature !== sig) {
      s.signature = sig;
      s.list.textContent = '';
      s.rows.clear();
      for (const { sidecarId, title } of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ag-cs-ext-item';
        btn.textContent = title || sidecarId;
        btn.addEventListener('click', ev => {
          if (plainClick(ev)) void launch(sidecarId, s, btn).catch(() => {}); // Host adapters may vanish mid-click.
        });
        s.list.appendChild(btn);
        s.rows.set(sidecarId, btn);
      }
    }
    const aux = document.querySelector('[data-aux-pane-open]');
    const tab = aux?.getAttribute('data-aux-pane-open') !== 'false' &&
      document.querySelector('[data-side-panel-strip]')?.getAttribute('data-active-tab-id');
    const active = activeCanvas(items, getRouter(left)) ||
      (tab && items.find(i => tab.startsWith('sidecar__' + i.sidecarId + '__'))?.sidecarId) ||
      items.find(i => runtime.isSidecarCurrentlyActive(i.sidecarId))?.sidecarId;
    for (const [id, btn] of s.rows) {
      if (id === active && !btn.hasAttribute('aria-current')) btn.setAttribute('aria-current', 'page');
      if (id !== active && btn.hasAttribute('aria-current')) btn.removeAttribute('aria-current');
    }
  }

  function syncLeftSidebar() {
    const cfg = runtime.cfg;
    if (!cfg.sidebarPolish && !cfg.sidebarEmptyCollapse && !cfg.sidebarExtensionsSection && !tagged.size && !section) return;
    const left = (cfg.sidebarPolish || cfg.sidebarEmptyCollapse || cfg.sidebarExtensionsSection) ? pane() : null;
    syncFolders(left);
    syncSection(left);
  }
  function teardownLeftSidebar() {
    removeSection();
    collapsed = false;
    syncFolders(null);
  }
  return { syncLeftSidebar, teardownLeftSidebar, onEmptyProjectClick, canvasRoute };
});
