import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const cdp = require('../src/cdp.js');

function createMockDom() {
  let docEl = null;

  function matchSingle(el, raw) {
    const s = raw.trim();
    if (!s) return false;
    if (s.includes('>')) {
      const parts = s.split('>').map((x) => x.trim());
      if (!matchSingle(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        if (!cur || !matchSingle(cur, parts[i])) return false;
        cur = cur.parentElement;
      }
      return true;
    }
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!matchSingle(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      while (cur) {
        if (matchSingle(cur, parts[0])) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    let rest = s;
    const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[1].length);
    }
    const tokenRe = /(\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\])/g;
    let m;
    while ((m = tokenRe.exec(rest)) !== null) {
      const tok = m[1];
      if (tok.startsWith('.')) {
        if (!el.classList.contains(tok.slice(1))) return false;
      } else if (tok.startsWith('#')) {
        if (el.id !== tok.slice(1)) return false;
      } else {
        const am = tok.match(/^\[([^=\]*~^$]+)(?:(\*?=)"([^"]*)")?\]$/);
        if (!am) return false;
        const v = el.getAttribute(am[1]);
        if (!am[2]) {
          if (v === null) return false;
        } else if (am[2] === '*=') {
          if (v === null || !v.includes(am[3])) return false;
        } else if (v !== am[3]) {
          return false;
        }
      }
    }
    return true;
  }

  function makeEl(tag, { id = '', className = '', attrs = {}, text = '', rect = null, client = null } = {}) {
    const styleProps = new Map();
    const classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const attrMap = new Map(Object.entries(attrs));
    if (id) attrMap.set('id', id);

    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id,
      _rect: rect,
      _client: client,
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      children: [],
      get childNodes() {
        return this.children;
      },
      parentElement: null,
      textContent: text,
      innerHTML: '',
      clicks: 0,
      get src() {
        return attrMap.get('src') || '';
      },
      set src(v) {
        attrMap.set('src', String(v));
      },
      get clientLeft() {
        return this._client ? this._client.left : 0;
      },
      get clientTop() {
        return this._client ? this._client.top : 0;
      },
      get clientWidth() {
        return this._client ? this._client.width : 0;
      },
      get clientHeight() {
        return this._client ? this._client.height : 0;
      },
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === docEl) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      get firstElementChild() {
        return this.children[0] || null;
      },
      get lastElementChild() {
        return this.children[this.children.length - 1] || null;
      },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
      },
      style: {
        setProperty(k, v) {
          styleProps.set(k, String(v));
        },
        getPropertyValue(k) {
          return styleProps.get(k) || '';
        },
        removeProperty(k) {
          styleProps.delete(k);
        },
      },
      classList: {
        add(...cs) {
          for (const c of cs) if (c) classes.add(c);
        },
        remove(...cs) {
          for (const c of cs) classes.delete(c);
        },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains(c) {
          return classes.has(c);
        },
      },
      getBoundingClientRect() {
        if (typeof this._rect === 'function') return this._rect(this);
        return this._rect || { left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 };
      },
      getAttribute(k) {
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
        if (k === 'id') this.id = String(v);
      },
      removeAttribute(k) {
        attrMap.delete(k);
      },
      hasAttribute(k) {
        return attrMap.has(k);
      },
      appendChild(c) {
        if (c.parentElement) c.remove();
        c.parentElement = this;
        this.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (c.parentElement) c.remove();
        c.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, c);
        else this.children.push(c);
        return c;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      remove() {
        if (this.parentElement) {
          const i = this.parentElement.children.indexOf(this);
          if (i >= 0) this.parentElement.children.splice(i, 1);
          this.parentElement = null;
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(ev) {
        ev.target = ev.target || this;
        let cur = this;
        while (cur) {
          ev.currentTarget = cur;
          for (const fn of [...(listeners.get(ev.type) || [])]) {
            fn(ev);
            if (ev._immediateStopped) break;
          }
          if (ev._stopped || ev._immediateStopped) break;
          cur = cur.parentElement;
        }
      },
      click() {
        this.clicks += 1;
        this.dispatchEvent({
          type: 'click',
          _stopped: false,
          _immediateStopped: false,
          preventDefault() {},
          stopPropagation() {
            this._stopped = true;
          },
          stopImmediatePropagation() {
            this._immediateStopped = true;
            this._stopped = true;
          },
        });
      },
      matches(sel) {
        return sel
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .some((part) => matchSingle(this, part));
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
    };
    return el;
  }

  docEl = makeEl('html');
  const head = docEl.appendChild(makeEl('head'));
  const body = docEl.appendChild(makeEl('body', { className: 'theme-standalone' }));
  return { docEl, head, body, makeEl };
}

test('Bug 1b CSS & CDP: browser-hole compositing stays transparent across all palettes and wcvBrowser / external webview targets are strictly excluded', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'src', 'style.css'), 'utf8');
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // 1. .agy-shell background override must be guarded against data-has-browser-hole="true"
  assert.match(
    cssNoComments,
    /html\[data-ag-cs-style\]:not\(\[data-ag-cs-palette="host"\]\)\s+\.agy-shell:not\(\[data-has-browser-hole="true"\]\)/,
    '.agy-shell background rule must exclude [data-has-browser-hole="true"]'
  );

  // 2. Explicit browser-hole preservation rules must come AFTER all 4 palette blocks and override --body-background & background-color
  const lastPaletteIdx = cssNoComments.lastIndexOf('--body-background: #ffffff !important;');
  const holeBodyIdx = cssNoComments.indexOf('body[data-has-browser-hole="true"]');
  assert.ok(lastPaletteIdx > 0 && holeBodyIdx > lastPaletteIdx, 'browser-hole body rule must appear after all palette blocks');
  assert.match(
    cssNoComments.slice(holeBodyIdx),
    /body\.theme-light\[data-has-browser-hole="true"\][\s\S]*?--body-background:\s*transparent\s*!important;[\s\S]*?background-color:\s*transparent\s*!important;/,
    'body[data-has-browser-hole="true"] must force transparent --body-background and background-color'
  );
  assert.match(
    cssNoComments.slice(holeBodyIdx),
    /\.browser-hole-ancestor\[data-has-browser-hole="true"\][\s\S]*?background-color:\s*transparent\s*!important;/,
    '.browser-hole-ancestor[data-has-browser-hole="true"] must preserve transparent background'
  );
  assert.match(
    cssNoComments.slice(holeBodyIdx),
    /\[data-browser-hole\]:not\(\[data-browser-hole="false"\]\):not\(\[data-browser-hole="0"\]\)[\s\S]*?background-color:\s*transparent\s*!important;/,
    '[data-browser-hole] must preserve transparent background without affecting data-browser-hole="false"'
  );

  // 3. Pinned dock remains opaque and never adds :has() rules
  assert.match(cssNoComments, /\.ag-cs-pinned-dock\s*\{[^}]*background:\s*var\(--sidebar/);
  assert.equal(/\[data-testid="aux-pane-split"\][^\n{]*:has\(/.test(cssNoComments), false, 'no :has() on aux-pane-split');

  // 4. CDP target filtering strictly excludes wcvBrowser and external/non-host browser webviews
  const ws = 'ws://127.0.0.1:9222/devtools/page/test';
  const excludedTargets = [
    { type: 'page', url: 'https://github.com/eosglyph/agy-claude-studio', title: 'GitHub', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://example.com/', title: 'Example Domain', webSocketDebuggerUrl: ws },
    { type: 'webview', url: 'https://google.com/', title: 'Google', webSocketDebuggerUrl: ws },
    { type: 'webview', url: 'http://127.0.0.1:3000/', title: 'Local Dev App', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:9000/wcvBrowser', title: 'Browser', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:2015/?view=wcvBrowser', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:2015/', title: 'wcvBrowser', webSocketDebuggerUrl: ws },
    { type: 'webview', url: 'https://127.0.0.1:2015/wcvBrowser/index.html', title: 'wcvBrowser', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'agy-browser://newtab', title: 'New Tab', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'blob:https://127.0.0.1:2015/1234', title: 'PDF', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'view-source:https://127.0.0.1:2015/', title: 'Source', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'about:blank', title: '', webSocketDebuggerUrl: ws },
  ];
  for (const t of excludedTargets) {
    assert.equal(cdp.isAntigravityPageTarget(t), false, `isAntigravityPageTarget must reject ${t.type} ${t.url} (${t.title})`);
    assert.equal(cdp.isInjectableTarget(t), false, `isInjectableTarget must reject ${t.type} ${t.url} (${t.title})`);
  }

  // Allowed real host targets still pass
  const allowedTargets = [
    { type: 'page', url: 'https://127.0.0.1:2015/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'file:///C:/Users/test/AppData/Local/Programs/Antigravity/workbench.html', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'iframe', url: 'plugin://swarm--board-1/', title: 'Swarm', webSocketDebuggerUrl: ws },
  ];
  for (const t of allowedTargets) {
    assert.equal(cdp.isInjectableTarget(t), true, `isInjectableTarget must allow ${t.type} ${t.url}`);
  }
});

test('Bug 1a & 1c: v2.37.0 inset-shell dock reserves 46px safe-area, uncaps right-cluster padding, clamps aux browser width & notifies host on resize/transition/teardown, and preserves pre-2.37 layout', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'src', 'style.css'), 'utf8');
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // Verify Bug 1a inset CSS rules
  assert.match(
    cssNoComments,
    /\[data-testid="aux-pane-split"\]\[data-ag-cs-dock-open="1"\]\[data-ag-cs-dock-inset="1"\]\s*>\s*\.ag-cs-pinned-dock\s*\{[^}]*padding:\s*var\(--ag-cs-dock-inset-top,\s*46px\)[^}]*background:\s*var\(--shell-canvas/,
    'Inset-shell pinned dock must add safe-area top padding matching --shell-canvas'
  );
  assert.match(
    cssNoComments,
    /\[data-testid="aux-pane-split"\]\[data-ag-cs-dock-open="1"\]\[data-ag-cs-dock-inset="1"\]\s+\.ag-cs-dock-head\s*\{[^}]*padding:\s*0\s+8px\s+0\s+11px;/,
    'Inset-shell dock head below safe-area must reclaim full width without right-padding occlusion'
  );
  assert.match(
    cssNoComments,
    /\[data-testid="aux-pane-split"\]\[data-ag-cs-dock-open="1"\]\[data-ag-cs-dock-inset="1"\]\s+\.ag-cs-dock-resizer\s*\{[^}]*top:\s*var\(--ag-cs-dock-inset-top,\s*46px\);/,
    'Inset-shell dock resizer must start below window-controls-reserve'
  );

  // Verify Bug 1c aux-pane outer wrapper & [data-split-sized] clamping CSS rules
  assert.match(
    cssNoComments,
    /\[data-testid="aux-pane-split"\][^\{]*>\s*:last-child:not\(\.ag-cs-pinned-dock\)\s*\{[^}]*max-width:\s*min\(calc\(100%\s*-\s*300px\s*-\s*var\(--ag-cs-dock-w,\s*310px\)\s*-\s*1px\),/,
    'Outer aux pane wrapper (> :last-child:not(.ag-cs-pinned-dock)) must clamp width against 300px chat + dockW'
  );
  assert.match(
    cssNoComments,
    /\[data-testid="aux-pane-split"\][^\{]*>\s*:last-child:not\(\.ag-cs-pinned-dock\)\s*>\s*\[data-split-sized\]\s*\{[^}]*max-width:\s*calc\(var\(--ag-cs-split-w,\s*var\(--split-root-size,\s*100vw\)\)\s*-\s*300px\s*-\s*var\(--ag-cs-dock-w,\s*310px\)\s*-\s*1px\)\s*!important;/,
    'Inner [data-split-sized] must clamp width with --ag-cs-split-w / --split-root-size fallback'
  );

  // Runtime test on live-measured v2.37.0 inset-shell DOM geometry
  const { docEl, head, body, makeEl } = createMockDom();
  const root = body.appendChild(makeEl('div', { id: 'root' }));
  const shell = root.appendChild(makeEl('div', { className: 'agy-shell agy-inset-shell browser-hole-ancestor' }));
  const sheet = shell.appendChild(makeEl('div', { className: 'agy-sheet', attrs: { 'data-sheet-inset': 'true' } }));

  let clusterWidth = 174;
  let splitWidth = 1240;
  const rightCluster = shell.appendChild(
    makeEl('div', {
      className: 'absolute right-0 z-50 flex items-center',
      rect: () => ({ left: 260 + splitWidth - clusterWidth, top: 0, right: 260 + splitWidth, bottom: 46, width: clusterWidth, height: 46 }),
    })
  );
  rightCluster.appendChild(makeEl('button', { attrs: { 'data-testid': 'toggle-aux-sidebar' }, rect: { left: 1326, top: 4, right: 1354, bottom: 32, width: 28, height: 28 } }));
  const winReserve = rightCluster.appendChild(
    makeEl('div', {
      attrs: { 'data-testid': 'window-controls-reserve' },
      rect: () => ({ left: 260 + splitWidth - 146, top: 0, right: 260 + splitWidth, bottom: 46, width: 146, height: 46 }),
    })
  );

  const split = sheet.appendChild(
    makeEl('div', {
      attrs: { 'data-testid': 'aux-pane-split', 'data-split-root': 'true' },
      rect: () => ({ left: 260, top: 0, right: 260 + splitWidth, bottom: 900, width: splitWidth, height: 900 }),
    })
  );
  const chatCol = split.appendChild(makeEl('div'));
  chatCol.appendChild(makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } }));
  const sash = split.appendChild(makeEl('div', { attrs: { 'data-split-sash': 'true' } }));
  const auxCol = split.appendChild(makeEl('div', { attrs: { 'data-aux-pane-open': 'true' } }));
  const strip = auxCol.appendChild(makeEl('div', { attrs: { 'data-side-panel-strip': '', 'data-active-tab-id': 'browser__1' } }));
  strip.appendChild(makeEl('button', { attrs: { 'data-tab-id': 'browser__1' }, text: 'Browser' }));

  const overlay = sheet.appendChild(
    makeEl('div', {
      className: 'overlay-slots',
      rect: () => ({ left: 260, top: 0, right: 260 + splitWidth, bottom: 900, width: splitWidth, height: 900 }),
    })
  );
  const studioSlot = overlay.appendChild(makeEl('div', { attrs: { 'data-testid': 'sidecar-iframe-slot', 'data-sidecar-id': 'agy-claude-studio/studio' } }));
  studioSlot.appendChild(makeEl('iframe', { attrs: { src: 'plugin://agy-claude-studio--studio-123/?conversationId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } }));

  const roCallbacks = [];
  let hostResizeCount = 0;
  const winListeners = new Map();
  const timers = new Set();

  const doc = {
    documentElement: docEl,
    head,
    body,
    readyState: 'complete',
    visibilityState: 'visible',
    title: 'Test - Antigravity',
    getElementById: (id) => (id === 'root' ? root : null),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    createElement: (tag) => {
      const el = makeEl(tag);
      // Simulate real Chromium border-box vs client-box on .ag-cs-dock-body in inset-shell mode
      const origRect = el.getBoundingClientRect;
      el.getBoundingClientRect = function () {
        if (this.classList.contains('ag-cs-dock-body')) {
          return { left: 260 + splitWidth - 306, top: 82, right: 260 + splitWidth - 6, bottom: 894, width: 300, height: 812 };
        }
        return origRect.call(this);
      };
      Object.defineProperty(el, 'clientLeft', { get: () => (el.classList.contains('ag-cs-dock-body') ? 1 : 0) });
      Object.defineProperty(el, 'clientTop', { get: () => 0 });
      Object.defineProperty(el, 'clientWidth', { get: () => (el.classList.contains('ag-cs-dock-body') ? 298 : 0) });
      Object.defineProperty(el, 'clientHeight', { get: () => (el.classList.contains('ag-cs-dock-body') ? 811 : 0) });
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const storage = new Map();
  const sandbox = {
    document: doc,
    location: { href: 'https://127.0.0.1:2015/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', protocol: 'https:', hostname: '127.0.0.1', pathname: '/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class {
      constructor(cb) { roCallbacks.push(cb); }
      observe() {}
      disconnect() {}
    },
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const arr = winListeners.get(ev);
      if (arr) {
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }
    },
    dispatchEvent: (ev) => {
      if (ev?.type === 'resize') hostResizeCount += 1;
      for (const fn of [...(winListeners.get(ev?.type) || [])]) fn(ev);
      return true;
    },
    Event: class { constructor(type) { this.type = type; } },
    requestAnimationFrame: (fn) => { const id = setTimeout(() => fn(Date.now()), 5); timers.add(id); return id; },
    cancelAnimationFrame: (id) => { timers.delete(id); clearTimeout(id); },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => Date.now() },
    Math, Date, JSON, Map, Set, Array, Object, String, Number, Boolean, Promise, Uint8Array, Float32Array, Intl, URL,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  try {
    vm.runInNewContext(
      cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, pinRightPane: 'studio' }),
      sandbox
    );

    // 1. Inset-shell attributes & exact right-cluster measurement (not clamped at 112px!)
    assert.equal(split.getAttribute('data-ag-cs-dock-open'), '1');
    assert.equal(split.getAttribute('data-ag-cs-dock-inset'), '1', 'Must detect v2.37.0 inset-shell overlap');
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-inset-top'), '46px', 'Must measure exact 46px titlebar height');
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-solo-pr'), '182px', 'Must not clamp 174px right cluster at stale 112px ceiling');
    assert.equal(split.style.getPropertyValue('--ag-cs-split-w'), '1240px', 'Must sync live split width to --ag-cs-split-w');

    // 2. Sidecar iframe slot nests pixel-accurately inside .ag-cs-dock-body below inset top (46) + dock head (36) = 82px
    assert.equal(overlay.style.getPropertyValue('--ag-cs-dock-slot-left'), '935px', 'left accounts for clientLeft (1px border)');
    assert.equal(overlay.style.getPropertyValue('--ag-cs-dock-slot-top'), '82px', 'top starts below inset safe-area + dock head');
    assert.equal(overlay.style.getPropertyValue('--ag-cs-dock-slot-width'), '298px', 'width uses inner clientWidth inside card border');
    assert.equal(overlay.style.getPropertyValue('--ag-cs-dock-slot-height'), '811px', 'height uses inner clientHeight inside card border');

    // 3. When maximize button appears (210px cluster) and split resizes via ResizeObserver
    clusterWidth = 210;
    splitWidth = 1100;
    for (const cb of roCallbacks) cb();
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-solo-pr'), '218px', 'Must track expanded 210px right cluster with maximize button');
    assert.equal(split.style.getPropertyValue('--ag-cs-split-w'), '1100px', 'ResizeObserver must refresh --ag-cs-split-w immediately');

    // 4. Split transitionend notifies host aux layout (for Electron WebContentsView browser-hole bounds)
    const beforeTransEnd = hostResizeCount;
    split.dispatchEvent({ type: 'transitionend', target: auxCol, propertyName: 'width' });
    assert.ok(hostResizeCount > beforeTransEnd, 'Split layout transitionend must notify host aux reposition');

    // 5. Turning off pinRightPane tears down dock AND notifies host aux reposition so browser expands back
    const beforeTeardown = hostResizeCount;
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, pinRightPane: 'off' });
    assert.equal(split.hasAttribute('data-ag-cs-dock-inset'), false);
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-inset-top'), '');
    assert.equal(split.style.getPropertyValue('--ag-cs-split-w'), '');
    assert.ok(hostResizeCount > beforeTeardown, 'Tearing down 3-column dock must notify host aux reposition');

    // 6. Re-enable in pre-2.37 non-inset shell (no .agy-inset-shell, no data-sheet-inset, no window-controls-reserve)
    shell.classList.remove('agy-inset-shell');
    sheet.removeAttribute('data-sheet-inset');
    winReserve.remove();
    rightCluster.className = 'flex items-center';
    rightCluster._rect = { left: 1300, top: 0, right: 1368, bottom: 32, width: 68, height: 32 };
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, pinRightPane: 'studio' });
    assert.equal(split.getAttribute('data-ag-cs-dock-open'), '1');
    assert.equal(split.hasAttribute('data-ag-cs-dock-inset'), false, 'Pre-2.37 non-inset shell must NOT activate inset mode');
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-inset-top'), '');
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-solo-pr'), '76px');

    // 7. Re-enable inset and verify REMOVE_EXPRESSION cleans up all new attributes and CSS variables
    shell.classList.add('agy-inset-shell');
    sheet.setAttribute('data-sheet-inset', 'true');
    rightCluster.className = 'absolute right-0 z-50 flex items-center';
    rightCluster.appendChild(winReserve);
    rightCluster._rect = { left: 1186, top: 0, right: 1360, bottom: 46, width: 174, height: 46 };
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, pinRightPane: 'studio' });
    assert.equal(split.getAttribute('data-ag-cs-dock-inset'), '1');

    vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox);
    assert.equal(split.hasAttribute('data-ag-cs-dock-inset'), false, 'REMOVE_EXPRESSION must remove data-ag-cs-dock-inset');
    assert.equal(split.style.getPropertyValue('--ag-cs-dock-inset-top'), '', 'REMOVE_EXPRESSION must clear --ag-cs-dock-inset-top');
    assert.equal(split.style.getPropertyValue('--ag-cs-split-w'), '', 'REMOVE_EXPRESSION must clear --ag-cs-split-w');
    assert.equal(split.children.includes(sash), true);
  } finally {
    for (const id of timers) clearTimeout(id);
  }
});

test('Bug 1d: pinnedToolbarPlugins hides disabled/uninstalled plugins immediately, restores on re-enable, handles empty plugins list, and invalidates cache on plugin UI mutations', () => {
  const { docEl, head, body, makeEl } = createMockDom();
  const root = body.appendChild(makeEl('div', { id: 'root' }));
  const sheet = root.appendChild(makeEl('div', { className: 'agy-sheet' }));
  const split = sheet.appendChild(makeEl('div', { attrs: { 'data-testid': 'aux-pane-split', 'data-split-root': 'true' } }));
  const leftCol = split.appendChild(makeEl('div', { rect: { left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 } }));
  const toolbar = leftCol.appendChild(makeEl('div', { attrs: { 'data-testid': 'pane-titlebar-toolbar' }, rect: { left: 0, top: 0, width: 900, height: 40, right: 900, bottom: 40 } }));
  toolbar.appendChild(makeEl('div', { className: 'flex items-center gap-1' }));
  leftCol.appendChild(makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } }));
  split.appendChild(makeEl('div', { attrs: { 'data-aux-pane-open': 'false' } }));

  const overlay = sheet.appendChild(makeEl('div', { className: 'overlay-slots' }));
  const studioSlot = overlay.appendChild(makeEl('div', { attrs: { 'data-testid': 'sidecar-iframe-slot', 'data-sidecar-id': 'agy-claude-studio/studio' } }));
  studioSlot.appendChild(makeEl('iframe', { attrs: { src: 'plugin://agy-claude-studio--studio-123/?conversationId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } }));

  // Live mutable host plugins context behind an unrelated decoy plugins array to verify strict context matching
  const hostPluginsCtx = {
    refreshPlugins: () => {},
    plugins: [
      {
        name: 'usage-monitor',
        displayName: 'Usage Monitor',
        disabled: false,
        forceDisabled: false,
        sidecars: [
          {
            sidecarId: 'usage-monitor/panel',
            config: {
              hasWebUi: true,
              disabled: false,
              uiConfig: { displayName: 'Usage Monitor', views: [{ entrypoint: 1, path: '/', title: 'Usage Monitor' }] },
            },
          },
        ],
      },
      {
        name: 'agy-claude-studio',
        displayName: 'Claude Studio',
        disabled: false,
        forceDisabled: false,
        sidecars: [
          {
            sidecarId: 'agy-claude-studio/studio',
            config: {
              hasWebUi: true,
              disabled: false,
              uiConfig: { displayName: 'Claude Studio', views: [{ entrypoint: 1, path: '/', title: 'Claude Studio' }] },
            },
          },
        ],
      },
    ],
  };

  const decoyNode = {
    memoizedProps: { value: { plugins: [{ unrelated: true }], theme: 'dark' } },
    sibling: {
      memoizedProps: { value: hostPluginsCtx },
    },
  };
  root.__reactContainer$test = { current: { child: decoyNode } };

  let moCallback = null;
  let fakeNow = 50000;
  function FakeDate(...args) {
    return args.length ? new Date(...args) : new Date(fakeNow);
  }
  FakeDate.now = () => fakeNow;
  FakeDate.UTC = Date.UTC;
  FakeDate.parse = Date.parse;
  FakeDate.prototype = Date.prototype;

  const timers = new Map();
  let nextTid = 1;
  const flushTimers = () => {
    for (let guard = 0; guard < 10 && timers.size > 0; guard += 1) {
      for (const [id, fn] of Array.from(timers.entries())) {
        timers.delete(id);
        fn();
      }
    }
  };

  const doc = {
    documentElement: docEl,
    head,
    body,
    hidden: false,
    readyState: 'complete',
    visibilityState: 'visible',
    title: 'Test - Antigravity',
    getElementById: (id) => (id === 'root' ? root : null),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  const storage = new Map();
  const sandbox = {
    document: doc,
    location: { href: 'https://127.0.0.1:2015/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', protocol: 'https:', hostname: '127.0.0.1', pathname: '/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class {
      constructor(cb) { moCallback = cb; }
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => { const id = nextTid++; timers.set(id, () => fn(fakeNow)); return id; },
    cancelAnimationFrame: (id) => timers.delete(id),
    setTimeout: (fn) => { const id = nextTid++; timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => 1,
    clearInterval: () => {},
    Date: FakeDate,
    performance: { now: () => fakeNow },
    Math, JSON, Map, Set, Array, Object, String, Number, Boolean, Promise, Uint8Array, Float32Array, Intl, URL,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const getRenderedPinIds = () => {
    const group = toolbar.querySelector('.ag-cs-toolbar-pin-group');
    if (!group) return [];
    return group.children.map((c) => c.getAttribute('data-ag-cs-sidecar-id'));
  };

  vm.runInNewContext(
    cdp.buildInjectExpression({
      ...cdp.DEFAULT_CONFIG,
      pinRightPane: 'studio',
      pinnedToolbarPlugins: ['usage-monitor/panel', 'agy-claude-studio/studio'],
    }),
    sandbox
  );

  // 1. Initially both enabled pinned plugins appear on the top bar
  assert.deepEqual(getRenderedPinIds(), ['usage-monitor/panel', 'agy-claude-studio/studio']);

  // 2. Disable usage-monitor -> plugin UI mutation invalidates cache immediately even without advancing clock!
  hostPluginsCtx.plugins[0].disabled = true;
  const pluginDialog = body.appendChild(makeEl('div', { attrs: { role: 'dialog' } }));
  const toggleSwitch = pluginDialog.appendChild(makeEl('button', { attrs: { role: 'switch' } }));
  moCallback([{ type: 'childList', target: pluginDialog, addedNodes: [toggleSwitch], removedNodes: [] }]);
  flushTimers();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio'], 'Disabled plugin icon must disappear immediately');
  assert.deepEqual(
    Array.from(sandbox.window.__agClaudeStudio.getPinnedToolbarPlugins()),
    ['usage-monitor/panel', 'agy-claude-studio/studio'],
    'Saved pinnedToolbarPlugins preference must be preserved for future re-enable'
  );

  // 3. Re-enable usage-monitor -> icon automatically reappears
  hostPluginsCtx.plugins[0].disabled = false;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['usage-monitor/panel', 'agy-claude-studio/studio'], 'Re-enabled plugin icon must reappear automatically');

  // 4. Sidecar-level disable (hasWebUi: false / config.disabled: true) also hides icon
  hostPluginsCtx.plugins[0].sidecars[0].config.disabled = true;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio']);
  hostPluginsCtx.plugins[0].sidecars[0].config.disabled = false;
  hostPluginsCtx.plugins[0].sidecars[0].config.hasWebUi = false;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio']);

  // 5. Uninstall usage-monitor (remove from plugins array) -> icon stays removed
  hostPluginsCtx.plugins = hostPluginsCtx.plugins.slice(1);
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio']);

  // 6. Uninstall ALL plugins (plugins: []) -> toolbar pin group is removed cleanly AND collapsed dock sparkle button restores!
  sandbox.window.__agClaudeStudio.setPinnedDockCollapsed(true);
  assert.equal(toolbar.querySelector('.ag-cs-dock-toolbar-btn'), null, 'Collapsed dock sparkle button deduplicated while Studio pin is visible');

  hostPluginsCtx.plugins = [];
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.equal(toolbar.querySelector('.ag-cs-toolbar-pin-group'), null, 'Empty visible pinned list must remove toolbarPinGroupEl');
  assert.ok(toolbar.querySelector('.ag-cs-dock-toolbar-btn'), 'Collapsed Studio sparkle button must restore when Studio pin is unavailable in host');

  // 6b. Loading state `{ plugins: [], pluginsLoading: true }` must NOT falsely hide pinned icons!
  hostPluginsCtx.pluginsLoading = true;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(
    getRenderedPinIds(),
    ['usage-monitor/panel', 'agy-claude-studio/studio'],
    'In-flight empty pluginsLoading state must not wipe pinned toolbar icons'
  );
  delete hostPluginsCtx.pluginsLoading;

  // 7. When React Fiber plugin context is NOT present (e.g. before host mounts), do NOT falsely drop pinned icons
  delete root.__reactContainer$test;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(
    getRenderedPinIds(),
    ['usage-monitor/panel', 'agy-claude-studio/studio'],
    'Undiscovered Fiber context must fall back to showing configured pinned icons'
  );

  sandbox.window.__agClaudeStudio.destroy();
});

test('Bug 2: built-in swarm/swarm_board stays visible in top toolbar when val.plugins only lists third-party plugins, while disabled/uninstalled plugins remain hidden', () => {
  const { docEl, head, body, makeEl } = createMockDom();
  const root = body.appendChild(makeEl('div', { id: 'root' }));
  const sheet = root.appendChild(makeEl('div', { className: 'agy-sheet' }));
  const split = sheet.appendChild(makeEl('div', { attrs: { 'data-testid': 'aux-pane-split', 'data-split-root': 'true' } }));
  const leftCol = split.appendChild(makeEl('div', { rect: { left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 } }));
  const toolbar = leftCol.appendChild(makeEl('div', { attrs: { 'data-testid': 'pane-titlebar-toolbar' }, rect: { left: 0, top: 0, width: 900, height: 40, right: 900, bottom: 40 } }));
  toolbar.appendChild(makeEl('div', { className: 'flex items-center gap-1' }));
  leftCol.appendChild(makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } }));
  split.appendChild(makeEl('div', { attrs: { 'data-aux-pane-open': 'false' } }));

  const swarmIconUri = 'data:image/svg+xml;charset=utf-8,%3Csvg%3Eswarm%3C/svg%3E';

  // Third-party installed plugins ONLY (built-in swarm is NOT in val.plugins, matching real v2.37.0 host)
  const hostPluginsCtx = {
    refreshPlugins: () => {},
    plugins: [
      {
        name: 'agy-claude-studio',
        displayName: 'Claude Studio',
        disabled: false,
        forceDisabled: false,
        sidecars: [
          {
            sidecarId: 'agy-claude-studio/studio',
            config: {
              hasWebUi: true,
              disabled: false,
              uiConfig: { displayName: 'Claude Studio', views: [{ entrypoint: 1, path: '/', title: 'Claude Studio' }] },
            },
          },
        ],
      },
      {
        name: 'usage-monitor',
        displayName: 'Usage Monitor',
        disabled: false,
        forceDisabled: false,
        sidecars: [
          {
            sidecarId: 'usage-monitor/panel',
            config: {
              hasWebUi: true,
              disabled: false,
              uiConfig: { displayName: 'Usage Monitor', views: [{ entrypoint: 1, path: '/', title: 'Usage Monitor' }] },
            },
          },
        ],
      },
      {
        name: 'agy-claude-style',
        displayName: 'AGY Claude Style',
        disabled: true,
        forceDisabled: false,
        sidecars: [
          {
            sidecarId: 'agy-claude-style/panel',
            config: {
              hasWebUi: true,
              disabled: false,
              uiConfig: { displayName: 'Claude Style', views: [{ entrypoint: 1, path: '/', title: 'Claude Style' }] },
            },
          },
        ],
      },
      {
        name: 'obsidian-prism',
        displayName: 'Obsidian Prism',
        disabled: true,
        forceDisabled: false,
        sidecars: [
          {
            sidecarId: 'obsidian-prism/daemon',
            config: { hasWebUi: false, disabled: false, displayName: 'Obsidian Prism Daemon' },
          },
        ],
      },
    ],
  };

  // Canonical v2.37.0 extensibility.provider.getState() carrying both user & bundled sidecars
  let extensibilityStates = [
    {
      sidecarId: 'agy-claude-studio/studio',
      status: 1,
      isBundled: false,
      config: {
        hasWebUi: true,
        disabled: false,
        displayName: 'Claude Studio',
        uiConfig: { displayName: 'Claude Studio', views: [{ entrypoint: 1, path: '/', title: 'Claude Studio' }] },
      },
      userConfig: { enabled: true },
    },
    {
      sidecarId: 'usage-monitor/panel',
      status: 1,
      isBundled: false,
      config: {
        hasWebUi: true,
        disabled: false,
        displayName: 'Usage Monitor',
        uiConfig: { displayName: 'Usage Monitor', views: [{ entrypoint: 1, path: '/', title: 'Usage Monitor' }] },
      },
      userConfig: { enabled: true },
    },
    {
      sidecarId: 'agy-claude-style/panel',
      status: 2,
      isBundled: false,
      config: {
        hasWebUi: true,
        disabled: false,
        displayName: 'Claude Style',
        uiConfig: { displayName: 'Claude Style', views: [{ entrypoint: 1, path: '/', title: 'Claude Style' }] },
      },
      userConfig: { enabled: false },
    },
    {
      sidecarId: 'obsidian-prism/daemon',
      status: 2,
      isBundled: false,
      config: { hasWebUi: false, disabled: false, displayName: 'Obsidian Prism Daemon' },
      userConfig: { enabled: false },
    },
    {
      sidecarId: 'swarm/swarm_board',
      status: 1,
      isBundled: true,
      config: {
        hasWebUi: true,
        disabled: false,
        displayName: 'Swarm',
        uiConfig: { displayName: 'Swarm', views: [{ entrypoint: 1, path: '/', title: 'Swarm' }] },
      },
      userConfig: { enabled: true },
    },
  ];

  let includeExtensibilityFeature = true;
  const featureRegistryCtx = {
    featureNames: ['extensibility', 'plugins'],
    get: (name) =>
      name === 'extensibility' && includeExtensibilityFeature
        ? { provider: { getState: () => extensibilityStates } }
        : null,
  };

  // Mimic real v2.37.0 resolveSidecarLink: knows enabled installed sidecars + built-in swarm/swarm_board,
  // and exhibits Antigravity's suffix-fallback quirk (unknown ".../<suffix>/" resolves to an enabled sidecar sharing that suffix).
  const sidecarLinkCtx = {
    cascadeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    resolveSidecarLink: (target) => {
      const clean = String(target || '').replace(/\/+$/, '');
      if (clean === 'swarm/swarm_board') {
        return { title: 'Swarm', variant: 'aux-pane', icon: { props: { sidecarId: 'swarm/swarm_board', size: 14 } } };
      }
      const activeUserSidecars = [];
      for (const p of hostPluginsCtx.plugins) {
        if (p.disabled || p.forceDisabled) continue;
        for (const sc of p.sidecars || []) {
          if (!sc.config?.disabled && sc.config?.hasWebUi !== false) {
            activeUserSidecars.push({ sidecarId: sc.sidecarId, title: sc.config?.uiConfig?.displayName || p.displayName });
          }
        }
      }
      const exact = activeUserSidecars.find((s) => s.sidecarId === clean);
      if (exact) {
        return { title: exact.title, variant: 'aux-pane', icon: { props: { sidecarId: exact.sidecarId, size: 14 } } };
      }
      const suffix = clean.split('/').pop();
      const suffixHit = suffix ? activeUserSidecars.find((s) => s.sidecarId.endsWith(`/${suffix}`)) : null;
      if (suffixHit) {
        return { title: suffixHit.title, variant: 'aux-pane', icon: { props: { sidecarId: suffixHit.sidecarId, size: 14 } } };
      }
      return null;
    },
    onSidecarLinkClick: () => {},
  };

  root.__reactContainer$test = {
    current: {
      child: {
        memoizedProps: { value: featureRegistryCtx },
        sibling: {
          memoizedProps: { value: hostPluginsCtx },
          sibling: {
            memoizedProps: { value: sidecarLinkCtx },
          },
        },
      },
    },
  };

  const doc = {
    documentElement: docEl,
    head,
    body,
    hidden: false,
    readyState: 'complete',
    visibilityState: 'visible',
    title: 'Test - Antigravity',
    getElementById: (id) => (id === 'root' ? root : null),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  const storage = new Map([
    ['agCsToolbarPluginIconsV1', JSON.stringify({ 'swarm/swarm_board': swarmIconUri })],
  ]);
  const sandbox = {
    document: doc,
    location: { href: 'https://127.0.0.1:2015/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', protocol: 'https:', hostname: '127.0.0.1', pathname: '/c/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => 50000 },
    Math, Date, JSON, Map, Set, Array, Object, String, Number, Boolean, Promise, Uint8Array, Float32Array, Intl, URL,
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const getRenderedPinBtns = () => {
    const group = toolbar.querySelector('.ag-cs-toolbar-pin-group');
    return group ? group.children : [];
  };
  const getRenderedPinIds = () => getRenderedPinBtns().map((c) => c.getAttribute('data-ag-cs-sidecar-id'));

  vm.runInNewContext(
    cdp.buildInjectExpression({
      ...cdp.DEFAULT_CONFIG,
      pinnedToolbarPlugins: [
        'agy-claude-studio/studio',
        'usage-monitor/panel',
        'swarm/swarm_board',
        'agy-claude-style/panel',
        'obsidian-prism/daemon',
        'uninstalled-plugin/studio',
      ],
    }),
    sandbox
  );

  // 1. Primary path (extensibility.provider + val.plugins): swarm/swarm_board is visible with title & icon,
  // while disabled/no-webui/uninstalled third-party plugins stay hidden.
  assert.deepEqual(
    getRenderedPinIds(),
    ['agy-claude-studio/studio', 'usage-monitor/panel', 'swarm/swarm_board'],
    'Built-in swarm/swarm_board must stay visible while disabled & uninstalled third-party plugins stay hidden'
  );
  const swarmBtn = getRenderedPinBtns().find((b) => b.getAttribute('data-ag-cs-sidecar-id') === 'swarm/swarm_board');
  assert.equal(swarmBtn.getAttribute('title'), 'Swarm');
  assert.ok(
    swarmBtn.querySelector('img')?.src?.startsWith('data:image/svg+xml;'),
    'Swarm toolbar button should render its SVG icon'
  );

  // 2. Disabling usage-monitor in val.plugins hides it immediately even if extensibility hasn't refreshed yet; swarm stays visible.
  hostPluginsCtx.plugins[1].disabled = true;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio', 'swarm/swarm_board']);

  // 3. Uninstalling usage-monitor from val.plugins hides it even if extensibility still briefly holds stale non-bundled entry.
  hostPluginsCtx.plugins = hostPluginsCtx.plugins.filter((p) => p.name !== 'usage-monitor');
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio', 'swarm/swarm_board']);

  // 4. Disabling built-in swarm in extensibility hides it, and re-enabling restores it.
  extensibilityStates[4].userConfig.enabled = false;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio']);
  extensibilityStates[4].userConfig.enabled = true;
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['agy-claude-studio/studio', 'swarm/swarm_board']);

  // 5. Uninstalling ALL third-party plugins still preserves built-in swarm/swarm_board.
  hostPluginsCtx.plugins = [];
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(getRenderedPinIds(), ['swarm/swarm_board']);

  // 6. Fallback path (no extensibility feature provider, only val.plugins + resolveSidecarLink):
  // swarm/swarm_board resolves strictly via exact icon.props.sidecarId match, while disabled & suffix-fallback uninstalled plugins stay hidden!
  includeExtensibilityFeature = false;
  hostPluginsCtx.plugins = [
    {
      name: 'agy-claude-studio',
      displayName: 'Claude Studio',
      disabled: false,
      sidecars: [
        {
          sidecarId: 'agy-claude-studio/studio',
          config: { hasWebUi: true, disabled: false, uiConfig: { displayName: 'Claude Studio', views: [{ entrypoint: 1, path: '/', title: 'Claude Studio' }] } },
        },
      ],
    },
    {
      name: 'agy-claude-style',
      displayName: 'AGY Claude Style',
      disabled: true,
      sidecars: [
        {
          sidecarId: 'agy-claude-style/panel',
          config: { hasWebUi: true, disabled: false, uiConfig: { displayName: 'Claude Style', views: [{ entrypoint: 1, path: '/', title: 'Claude Style' }] } },
        },
      ],
    },
  ];
  sandbox.window.__agClaudeStudio.refreshConfig();
  assert.deepEqual(
    getRenderedPinIds(),
    ['agy-claude-studio/studio', 'swarm/swarm_board'],
    'Bridge fallback must keep swarm/swarm_board visible and reject disabled or suffix-fallback uninstalled plugins'
  );

  sandbox.window.__agClaudeStudio.destroy();
});
