import { readStudioHtml } from '../sidecars/studio/main.mjs';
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

const STYLE_CSS = cdp.readCss();
const STUDIO_HTML = readStudioHtml();
const CONFIG_EXAMPLE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'config.example.json'), 'utf8'));

function createHostSandbox() {
  function makeNode(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const children = [];
    const styleProps = new Map();
    return {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id: opts.id || '',
      children,
      parentElement: null,
      parentNode: null,
      isConnected: true,
      _text: opts.text || '',
      style: {
        setProperty(k, v) { styleProps.set(k, String(v)); },
        getPropertyValue(k) { return styleProps.get(k) || ''; },
        removeProperty(k) { styleProps.delete(k); },
      },
      classList: {
        add(...cs) { for (const c of cs) if (c) classes.add(c); },
        remove(...cs) { for (const c of cs) classes.delete(c); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      get className() { return Array.from(classes).join(' '); },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      get textContent() { return children.length ? children.map((c) => c.textContent).join('') : this._text; },
      set textContent(v) { children.length = 0; this._text = String(v ?? ''); },
      get childElementCount() { return children.length; },
      get firstElementChild() { return children[0] || null; },
      get lastElementChild() { return children[children.length - 1] || null; },
      appendChild(c) { c.parentElement = this; c.parentNode = this; children.push(c); return c; },
      append(...ns) { for (const n of ns) this.appendChild(n); },
      remove() {
        if (this.parentElement) {
          const i = this.parentElement.children.indexOf(this);
          if (i >= 0) this.parentElement.children.splice(i, 1);
          this.parentElement = null;
        }
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      getAttributeNames() { return Array.from(attrs.keys()); },
      addEventListener(t, fn) {
        if (!listeners.has(t)) listeners.set(t, []);
        listeners.get(t).push(fn);
      },
      removeEventListener(t, fn) {
        const arr = listeners.get(t);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      matches(sel) {
        return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
          if (part.startsWith('.')) return classes.has(part.slice(1));
          if (part.startsWith('#')) return this.id === part.slice(1);
          const am = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (am) {
            const v = this.getAttribute(am[1]);
            return am[2] === undefined ? v !== null : v === am[2];
          }
          return false;
        });
      },
      closest() { return null; },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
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
  }

  const html = makeNode('html');
  const head = makeNode('head');
  const body = makeNode('body', { className: 'theme-dark' });
  html.append(head, body);

  const timers = new Set();
  const doc = {
    documentElement: html,
    head,
    body,
    readyState: 'complete',
    hidden: false,
    createElement: (t) => makeNode(t),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 Windows', language: 'zh-CN' },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { href: 'file:///antigravity/index.html', protocol: 'file:', pathname: '/antigravity/index.html', search: '', hash: '' },
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ backgroundColor: 'rgb(20, 21, 24)', color: 'rgb(240, 240, 240)', getPropertyValue: () => '' }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    performance: { now: () => Date.now() },
    setTimeout: (cb, ms) => {
      const id = setTimeout(() => { timers.delete(id); cb(); }, ms);
      id.unref?.();
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  win.window = win;
  win.globalThis = win;
  return {
    win,
    html,
    body,
    cleanup() {
      try { win.__agClaudeStudio?.destroy?.(); } catch {}
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

test('cdp schema, validateConfigSetting, sanitizeConfig, v2->v3 migration, and config.example.json support unified glassEffect & sidebarGlassOpacity', () => {
  assert.equal(cdp.DEFAULT_CONFIG.glassEffect, true);
  assert.equal(cdp.DEFAULT_CONFIG.sidebarGlass, undefined);
  assert.equal(cdp.DEFAULT_CONFIG.sidebarGlassOpacity, 100);
  assert.equal(cdp.CONFIG_VALIDATORS.glassEffect, 'boolean');
  assert.equal(cdp.CONFIG_VALIDATORS.sidebarGlass, undefined);

  assert.equal(CONFIG_EXAMPLE.glassEffect, true);
  assert.equal(CONFIG_EXAMPLE.sidebarGlass, undefined);
  assert.equal(CONFIG_EXAMPLE.sidebarGlassOpacity, 100);

  for (const valid of [0, 5, 72, 100]) {
    assert.equal(cdp.validateConfigSetting('sidebarGlassOpacity', valid), true, `accepts ${valid}`);
    assert.equal(cdp.sanitizeConfig({ sidebarGlassOpacity: valid }).sidebarGlassOpacity, valid);
  }
  for (const invalid of [-1, 101, 50.5, '72', null, NaN]) {
    assert.equal(cdp.validateConfigSetting('sidebarGlassOpacity', invalid), false, `rejects ${String(invalid)}`);
    assert.equal(cdp.sanitizeConfig({ sidebarGlassOpacity: invalid }).sidebarGlassOpacity, 100);
  }

  // Legacy schema v2 -> v3 migration:
  // 1) sidebarGlass: true preserves user opacity (e.g. 0 or 72) and keeps glassEffect on
  const kept = cdp.upgradePersistedConfig({ configSchemaVersion: 2, pinRightPane: 'off', sidebarGlass: true, sidebarGlassOpacity: 35 });
  assert.equal(kept.migrated, true);
  assert.equal(kept.config.configSchemaVersion, 3);
  assert.equal(kept.config.pinRightPane, 'off', 'v2 -> v3 must not overwrite manual pinRightPane:off');
  assert.equal(kept.config.glassEffect, true);
  assert.equal(kept.config.sidebarGlassOpacity, 35);

  // 2) sidebarGlass: false resets legacy default 72 -> 100 solid so non-wallpaper users stay opaque
  const solid = cdp.upgradePersistedConfig({ configSchemaVersion: 2, sidebarGlass: false, sidebarGlassOpacity: 72 });
  assert.equal(solid.migrated, true);
  assert.equal(solid.config.configSchemaVersion, 3);
  assert.equal(solid.config.sidebarGlassOpacity, 100);

  // 3) 100% solid edge case: legacy glassEffect:false + sidebarGlass:true + 100% must not force glassEffect:true
  const solidEdge = cdp.upgradePersistedConfig({
    configSchemaVersion: 2,
    glassEffect: false,
    sidebarGlass: true,
    sidebarGlassOpacity: 100,
  });
  assert.equal(solidEdge.config.glassEffect, false);
  assert.equal(solidEdge.config.sidebarGlassOpacity, 100);

  // 4) Cross-version round-trip: stale sidebarGlass:false written onto a v3 config by an older running Sidecar
  // must NOT clobber v3 sidebarGlassOpacity!
  const crossVer = cdp.sanitizeConfig({
    configSchemaVersion: 3,
    glassEffect: true,
    sidebarGlassOpacity: 35,
    sidebarGlass: false,
  });
  assert.equal(crossVer.sidebarGlassOpacity, 35, 'v3 config must ignore stale sidebarGlass field');
});

test('host runtime sets data-ag-cs-sidebar-glass and CSS vars across host/off/frosted modes and cleans up via REMOVE_EXPRESSION', () => {
  const dom = createHostSandbox();
  try {
    // 1. palette: 'host' + sidebarGlassOpacity: 100 (solid default) -> 'host' auto-passthrough
    const res = vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        palette: 'host',
        glassEffect: true,
        sidebarGlassOpacity: 100,
        pinRightPane: 'studio',
        homeRipple: false,
        mascot: 'off',
      }),
      dom.win,
    );
    assert.equal(res.status, 'ok');
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass'), 'host');
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass-clarity'), 'high');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-alpha'), '');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-filter'), '');

    // 2. palette: 'claude' + sidebarGlassOpacity: 100 -> 'off' (solid)
    dom.win.__agClaudeStudio.refreshConfig({
      ...cdp.DEFAULT_CONFIG,
      palette: 'claude',
      glassEffect: true,
      sidebarGlassOpacity: 100,
      pinRightPane: 'studio',
      homeRipple: false,
      mascot: 'off',
    });
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass'), 'off');
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass-clarity'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-alpha'), '');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-filter'), '');

    // 3. palette: 'claude-dark' + glassEffect: true, opacity: 60 -> 'frosted', clarity 'mid', alpha 0.60
    dom.win.__agClaudeStudio.refreshConfig({
      ...cdp.DEFAULT_CONFIG,
      palette: 'claude-dark',
      glassEffect: true,
      sidebarGlassOpacity: 60,
      pinRightPane: 'studio',
      homeRipple: false,
      mascot: 'off',
    });
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass'), 'frosted');
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass-clarity'), 'mid');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-alpha'), '0.60');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-filter'), 'blur(16px) saturate(1.12)');

    // 4. opacity: 0 -> pure passthrough filter 'none', alpha 0.00, clarity 'high'
    dom.win.__agClaudeStudio.refreshConfig({
      ...cdp.DEFAULT_CONFIG,
      palette: 'claude-dark',
      glassEffect: true,
      sidebarGlassOpacity: 0,
      pinRightPane: 'studio',
      homeRipple: false,
      mascot: 'off',
    });
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass-clarity'), 'high');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-alpha'), '0.00');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-filter'), 'none');

    // 5. glassEffect: false with opacity: 40 -> 'off', clarity & CSS vars cleared
    dom.win.__agClaudeStudio.refreshConfig({
      ...cdp.DEFAULT_CONFIG,
      palette: 'obsidian',
      glassEffect: false,
      sidebarGlassOpacity: 40,
      pinRightPane: 'studio',
      homeRipple: false,
      mascot: 'off',
    });
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass'), 'off');
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass-clarity'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-alpha'), '');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-filter'), '');

    // 6. REMOVE_EXPRESSION strips data-ag-cs-sidebar-glass, clarity & CSS variables completely
    vm.runInNewContext(cdp.REMOVE_EXPRESSION, dom.win);
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass'), null);
    assert.equal(dom.html.getAttribute('data-ag-cs-sidebar-glass-clarity'), null);
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-alpha'), '');
    assert.equal(dom.html.style.getPropertyValue('--ag-cs-sidebar-glass-filter'), '');
  } finally {
    dom.cleanup();
  }
});

test('Studio sidecar HTML syncs data-sidebar-glass, covers all 5 locales, mounts frosted layer on body::before, and keeps overlays high-opacity', () => {
  // 1. Check 5-locale entries for unified glassEffect & collapsible sidebarGlassOpacity
  const i18nStart = STUDIO_HTML.indexOf('const PALETTE_OPTS = {');
  const groupEnd = STUDIO_HTML.indexOf('const ALL_SETTINGS_GROUP_IDS =');
  assert.ok(i18nStart > 0 && groupEnd > i18nStart);
  const uiApi = vm.runInNewContext(
    `${STUDIO_HTML.slice(i18nStart, groupEnd)}\n({ TEXTS, GROUP_DEFS })`,
    {},
  );
  for (const lang of ['zh-CN', 'zh-TW', 'yue', 'en', 'ja']) {
    const items = uiApi.TEXTS[lang]?.items;
    assert.ok(items?.glassEffect?.[0] && items?.glassEffect?.[1], `${lang} defines glassEffect`);
    assert.equal(items?.sidebarGlass, undefined, `${lang} no longer has duplicate sidebarGlass entry`);
    assert.ok(items?.sidebarGlassOpacity?.[0] && items?.sidebarGlassOpacity?.[1], `${lang} defines sidebarGlassOpacity`);
  }

  // 2. Test syncHostThemeAttr() for host / frosted / off modes + CSS variables + ordering before transparent body
  const fnMatch = STUDIO_HTML.match(
    /function parseColorLuminance\(raw\)[\s\S]*?function syncHostThemeAttr\(overrideBg\) \{[\s\S]*?\n    \}/,
  );
  assert.ok(fnMatch, 'syncHostThemeAttr exists');

  const attrs = new Map();
  const styleProps = new Map();
  const rootEl = {
    className: '',
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
      removeProperty(k) { styleProps.delete(k); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
  };
  const bodyEl = { className: '' };
  let hostThemeBgMode = 'transparent-light';
  const sandbox = {
    currentConfig: { palette: 'host', glassEffect: true, sidebarGlassOpacity: 100 },
    document: { documentElement: rootEl, body: bodyEl },
    getComputedStyle(el) {
      if (el === rootEl) return { getPropertyValue: () => (hostThemeBgMode === 'transparent-light' ? 'transparent' : '#141518') };
      // Simulate CSS: once data-sidebar-glass="host" is set on html, body becomes transparent!
      if (attrs.get('data-sidebar-glass') === 'host') return { backgroundColor: 'rgba(0, 0, 0, 0)' };
      return { backgroundColor: hostThemeBgMode === 'transparent-light' ? 'rgb(255, 255, 255)' : 'rgb(20, 21, 24)' };
    },
    window: { matchMedia: () => ({ matches: false }) },
  };
  vm.runInNewContext(fnMatch[0], sandbox);

  // P1-1 regression: when host --background is transparent and OS prefers dark (matchMedia=false),
  // syncHostThemeAttr must read body's light computed background BEFORE setting data-sidebar-glass="host"
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-theme'), 'light', 'data-theme resolved from body before body becomes transparent');
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'host');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), 'high');
  assert.equal(styleProps.has('--sidebar-glass-alpha'), false);

  hostThemeBgMode = 'dark';
  sandbox.syncHostThemeAttr('#141518');
  assert.equal(rootEl.getAttribute('data-theme'), 'dark');
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'host');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), 'high');
  assert.equal(styleProps.has('--sidebar-glass-alpha'), false);

  sandbox.currentConfig = { palette: 'claude', glassEffect: true, sidebarGlassOpacity: 100 };
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'off');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), null);

  sandbox.currentConfig = { palette: 'claude-dark', glassEffect: true, sidebarGlassOpacity: 55 };
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'frosted');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), 'high');
  assert.equal(styleProps.get('--sidebar-glass-alpha'), '0.55');
  assert.equal(styleProps.get('--sidebar-glass-filter'), 'blur(16px) saturate(1.12)');

  // Legacy v2 config from pre-restart Sidecar with sidebarGlass:false + 72 must stay solid ('off')
  sandbox.currentConfig = { configSchemaVersion: 2, palette: 'claude', glassEffect: true, sidebarGlass: false, sidebarGlassOpacity: 72 };
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'off');

  sandbox.currentConfig = { palette: 'claude-dark', glassEffect: true, sidebarGlassOpacity: 72 };
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'frosted');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), 'mid');

  sandbox.currentConfig = { palette: 'host', glassEffect: true, sidebarGlassOpacity: 0 };
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'frosted');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), 'high');
  assert.equal(styleProps.get('--sidebar-glass-alpha'), '0.00');
  assert.equal(styleProps.get('--sidebar-glass-filter'), 'none');

  sandbox.currentConfig = { palette: 'claude', glassEffect: false, sidebarGlassOpacity: 30 };
  sandbox.syncHostThemeAttr();
  assert.equal(rootEl.getAttribute('data-sidebar-glass'), 'off');
  assert.equal(rootEl.getAttribute('data-sidebar-glass-clarity'), null);
  assert.equal(styleProps.has('--sidebar-glass-alpha'), false);
  assert.equal(styleProps.has('--sidebar-glass-filter'), false);

  // 3. Verify P0-1: body never carries non-none backdrop-filter; frosted tint & filter live on fixed body::before
  const paletteBodyIdx = STUDIO_HTML.indexOf(':root[data-palette="claude"] body,');
  const glassCssIdx = STUDIO_HTML.indexOf(':root[data-sidebar-glass="host"],');
  assert.ok(paletteBodyIdx > 0 && glassCssIdx > paletteBodyIdx, 'glass rules appear after palette body overrides');
  assert.match(
    STUDIO_HTML,
    /:root\[data-sidebar-glass="frosted"\],\s*:root\[data-sidebar-glass="frosted"\] body\s*\{[^}]*background:\s*transparent\s*!important;[^}]*backdrop-filter:\s*none\s*!important;/,
    'frosted body must stay transparent with backdrop-filter: none so fixed overlays never shift on scroll',
  );
  assert.match(
    STUDIO_HTML,
    /:root\[data-sidebar-glass="frosted"\] body::before\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*-1;[^}]*pointer-events:\s*none;[^}]*background:\s*rgba\(var\(--bg-rgb[^}]*var\(--sidebar-glass-alpha[^}]*backdrop-filter:\s*var\(--sidebar-glass-filter,\s*none\);/,
    'frosted background & backdrop-filter must mount on body::before fixed layer',
  );

  // 4. Verify slider uses step="1" and drag/draft state protects against 8s refreshStatus poll overwrite
  assert.match(STUDIO_HTML, /slider\.className\s*=\s*'claude-range';[\s\S]*?slider\.step\s*=\s*'1';/);
  assert.match(STUDIO_HTML, /sidebarGlassDraftOpacity/);
  assert.match(STUDIO_HTML, /if\s*\(\s*sidebarGlassDragging\s*\|\|\s*sidebarGlassDraftOpacity\s*!==\s*null/);

  // 5. Adaptive text readability & translucent card surfaces under high transparency + high-opacity floating overlays
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass="host"\]\[data-theme="light"\],\s*:root\[data-sidebar-glass="frosted"\]\[data-theme="light"\]\s*\{[\s\S]*?--card-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.44\);[\s\S]*?--card-elev:\s*rgba\(255,\s*255,\s*255,\s*0\.28\);/);
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass="host"\]\[data-theme="dark"\],\s*:root\[data-sidebar-glass="frosted"\]\[data-theme="dark"\]\s*\{[\s\S]*?--card-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.08\);[\s\S]*?--card-elev:\s*rgba\(255,\s*255,\s*255,\s*0\.05\);/);
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass-clarity="high"\]\[data-theme="dark"\][\s\S]*?--muted-fg:\s*rgba\(245,\s*247,\s*252,\s*0\.84\);[\s\S]*?--glass-text-shadow:\s*0 1px 2px rgba\(0,\s*0,\s*0,\s*0\.42\);/);
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass-clarity="high"\]\[data-theme="light"\][\s\S]*?--muted-fg:\s*rgba\(17,\s*19,\s*24,\s*0\.78\);[\s\S]*?--glass-text-shadow:\s*none;/);
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass-clarity="high"\] \.range-val\s*\{[^}]*background:\s*var\(--glass-chip-bg\);/);
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass-clarity="high"\] button\.settings-rail-btn\.is-active\s*\{[^}]*background:\s*var\(--glass-chip-bg\);/);
  assert.match(STUDIO_HTML, /:root\[data-sidebar-glass-clarity="high"\] \.row\.is-dimmed\s*\{\s*opacity:\s*0\.66;\s*\}/);
  assert.match(STUDIO_HTML, /\.cd-env-popover\s*\{[^}]*background:\s*var\(--surface-popover-bg[^}]*\)\s*!important;/);
  assert.match(STUDIO_HTML, /\.ai-tr-picker-menu\s*\{[^}]*background:\s*var\(--surface-popover-bg\)\s*!important;/);
  assert.match(STUDIO_HTML, /\.cd-env-tooltip\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.96\)/);
  assert.match(STUDIO_HTML, /:root\[data-theme="dark"\] \.cd-env-tooltip\s*\{[^}]*background:\s*rgba\(32,\s*34,\s*40,\s*0\.96\)/);
  assert.match(STUDIO_HTML, /\.toast\s*\{[^}]*background:\s*var\(--toast-bg\)/);
  const toastAlphas = [...STUDIO_HTML.matchAll(/--toast-bg:\s*rgba\([^,]+,[^,]+,[^,]+,\s*(0\.\d+)\)/g)].map((m) => Number(m[1]));
  assert.ok(toastAlphas.length >= 6);
  for (const a of toastAlphas) {
    assert.ok(a >= 0.94, `toast-bg alpha ${a} must stay >= 0.94`);
  }
});

test('style.css adds Dock transparent passthrough, inset collapsed opacity, base fallback, and zero forbidden :has()', () => {
  const noComments = STYLE_CSS.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass="host"\] \.ag-cs-pinned-dock[\s\S]*?background:\s*transparent\s*!important;/);
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass="host"\] \[data-testid="sidecar-iframe-slot"\]\[data-ag-cs-docked-slot="1"\] > iframe[\s\S]*?background:\s*transparent\s*!important;/);
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass="frosted"\] \.ag-cs-pinned-dock:not\(\.is-collapsed\)/);
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass="frosted"\] \[data-testid="aux-pane-split"\]\[data-ag-cs-dock-open="1"\]\[data-ag-cs-dock-inset="1"\] > \.ag-cs-pinned-dock:not\(\.is-collapsed\)/);
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass="frosted"\] \[data-testid="aux-pane-split"\]\[data-ag-cs-dock-open="1"\]\[data-ag-cs-dock-inset="1"\] > \.ag-cs-pinned-dock\.is-collapsed\s*\{[\s\S]*?color-mix\(in srgb, var\(--ag-cs-dock-glass-base[\s\S]*?--ag-cs-sidebar-glass-alpha[\s\S]*?backdrop-filter:\s*var\(--ag-cs-sidebar-glass-filter,\s*none\);/);
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass="frosted"\]\[data-ag-cs-palette="host"\]\[data-ag-cs-host-theme="dark"\] \.ag-cs-pinned-dock\s*\{\s*--ag-cs-dock-glass-base:\s*#141518;\s*\}/);
  assert.match(noComments, /html\[data-ag-cs-style\]\[data-ag-cs-sidebar-glass-clarity="high"\]\[data-ag-cs-palette="claude-dark"\] \.ag-cs-dock-title[\s\S]*?text-shadow:/);

  assert.equal(/(?:^|[\s,}])(?:\*|div):has\(/m.test(noComments), false, 'no document-wide *:has() or div:has()');
  assert.equal(/:has\([^)]*\*/.test(noComments), false, 'no wildcard :has(... *)');
  assert.equal(/:has\(\[role=/.test(noComments), false, 'no :has([role=...])');
  assert.equal(/\[data-testid="aux-pane-split"\][^\n{]*:has\(/.test(noComments), false, 'no :has() on aux-pane-split');
});
