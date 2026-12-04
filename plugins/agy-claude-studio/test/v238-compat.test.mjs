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
const i18nCore = require('../src/i18n-core.js');
const i18nLocales = require('../src/i18n-locales.js');

const STYLE_CSS = fs.readFileSync(path.join(ROOT_DIR, 'src/style.css'), 'utf8');

function createMiniDom() {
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
    const tagM = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagM) {
      if (el.tagName !== tagM[1].toUpperCase()) return false;
      rest = rest.slice(tagM[1].length);
    }
    const tokRe = /(\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\])/g;
    let m;
    let matchedAny = Boolean(tagM);
    while ((m = tokRe.exec(rest)) !== null) {
      matchedAny = true;
      const tok = m[1];
      if (tok.startsWith('.')) {
        if (!el.classList.contains(tok.slice(1))) return false;
      } else if (tok.startsWith('#')) {
        if (el.id !== tok.slice(1)) return false;
      } else {
        const am = tok.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (!am) return false;
        const v = el.getAttribute(am[1]);
        if (am[2] === undefined) {
          if (v === null) return false;
        } else if (v !== am[2]) {
          return false;
        }
      }
    }
    return matchedAny;
  }

  function makeEl(tag, { id = '', className = '', attrs = {}, text = '' } = {}) {
    const classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const attrMap = new Map(Object.entries(attrs));
    if (id) attrMap.set('id', id);
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id,
      children: [],
      parentElement: null,
      _text: text,
      get childNodes() {
        return this._text ? [{ nodeType: 3, nodeValue: this._text, textContent: this._text }, ...this.children] : this.children;
      },
      get firstElementChild() {
        return this.children[0] || null;
      },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
      },
      get textContent() {
        return this.children.length ? this._text + this.children.map((c) => c.textContent).join('') : this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
      classList: {
        add: (...cs) => cs.forEach((c) => c && classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      style: {
        setProperty() {},
        removeProperty() {},
        getPropertyValue: () => '',
      },
      isConnected: true,
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => {
        if (k === 'id') el.id = String(v);
        attrMap.set(k, String(v));
      },
      removeAttribute: (k) => attrMap.delete(k),
      hasAttribute: (k) => attrMap.has(k),
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        nodes.forEach((n) => this.appendChild(n));
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        if (child) child.parentElement = null;
        return child;
      },
      remove() {
        if (!this.parentElement) return;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      },
      matches(sel) {
        return sel.split(',').some((p) => matchSingle(this, p));
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.children) {
            if (ch.matches(sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 200, bottom: 30, width: 200, height: 30 }),
    };
    return el;
  }

  const docEl = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body', { className: 'theme-light' });
  docEl.append(head, body);

  const document = {
    documentElement: docEl,
    head,
    body,
    readyState: 'complete',
    hidden: false,
    title: 'Antigravity',
    createElement: (t) => makeEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), remove() {} }),
    getElementById: (id) => docEl.querySelector(`#${id}`),
    querySelector: (s) => docEl.querySelector(s),
    querySelectorAll: (s) => docEl.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
  };

  const timers = new Set();
  const windowObj = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { href: 'https://127.0.0.1:1658/c/test-convo', protocol: 'https:', pathname: '/c/test-convo', search: '', hash: '' },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(24, 24, 27)', display: 'block', getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { _m: new Map(), getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } },
  };

  const sandbox = {
    window: windowObj,
    document,
    globalThis: null,
    console,
    location: windowObj.location,
    navigator: { userAgent: 'Mozilla/5.0 Antigravity/2.38.0 Windows' },
    performance: { now: () => Date.now() },
    getComputedStyle: windowObj.getComputedStyle,
    localStorage: windowObj.localStorage,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (cb) => {
      const id = setTimeout(() => { timers.delete(id); cb(Date.now()); }, 0);
      id.unref?.();
      timers.add(id);
      return id;
    },
    cancelAnimationFrame: (id) => { clearTimeout(id); timers.delete(id); },
    setTimeout: (fn, ms) => {
      const id = setTimeout(() => { timers.delete(id); fn(); }, Math.min(Number(ms) || 0, 10));
      id.unref?.();
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => { clearTimeout(id); timers.delete(id); },
    setInterval: () => 0,
    clearInterval() {},
    URL,
    HTMLElement: Object,
    Element: Object,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  windowObj.self = windowObj;

  return {
    sandbox,
    docEl,
    body,
    makeEl,
    cleanup() {
      try { vm.runInContext(cdp.REMOVE_EXPRESSION, sandbox); } catch {}
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

test('cdp config schema validates 3-option ringMode, legacy migration, and dual-ring nativeContextRing default', () => {
  assert.equal(cdp.DEFAULT_CONFIG.ringMode, 'quota');
  assert.equal(cdp.DEFAULT_CONFIG.nativeContextRing, 'auto');
  assert.deepEqual(cdp.CONFIG_VALIDATORS.ringMode, ['quota', 'quota-used', 'off']);
  assert.equal(cdp.validateConfigSetting('ringMode', 'off'), true);
  assert.equal(cdp.validateConfigSetting('ringMode', 'quota'), true);
  assert.equal(cdp.validateConfigSetting('ringMode', 'quota-used'), true);
  assert.equal(cdp.validateConfigSetting('ringMode', 'context'), false);
  assert.equal(cdp.validateConfigSetting('nativeContextRing', 'hide'), true);
  assert.equal(cdp.validateConfigSetting('nativeContextRing', 'auto'), true);
  assert.equal(cdp.validateConfigSetting('nativeContextRing', 'always'), false);

  const sanitized = cdp.sanitizeConfig({ ringMode: 'off', nativeContextRing: 'hide' });
  assert.equal(sanitized.ringMode, 'off');
  assert.equal(sanitized.nativeContextRing, 'hide');

  // Legacy context/context-used and boolean nativeContextRing migrate cleanly
  assert.equal(cdp.sanitizeConfig({ ringMode: 'context' }).ringMode, 'quota');
  assert.equal(cdp.sanitizeConfig({ ringMode: 'context-used' }).ringMode, 'quota-used');
  assert.equal(cdp.sanitizeConfig({ nativeContextRing: true }).nativeContextRing, 'auto');
  assert.equal(cdp.sanitizeConfig({ nativeContextRing: false }).nativeContextRing, 'hide');

  const fallback = cdp.sanitizeConfig({ ringMode: 'bad', nativeContextRing: 'bad' });
  assert.equal(fallback.ringMode, 'quota');
  assert.equal(fallback.nativeContextRing, 'auto');
});

test('style.css positions v2.38 context-usage-indicator right of Turbo (order 10 < ring order 11) and hides seasonal overlays under composerRestyle', () => {
  assert.match(
    STYLE_CSS,
    /html\[data-ag-cs-style\]\[data-ag-cs-composer="on"\]\s+\.agy-composer-footer\s+\[data-testid="context-usage-indicator"\]\s*\{[\s\S]*?order:\s*10\s*!important;/,
  );
  assert.match(STYLE_CSS, /\.ag-cs-context-ring\s*\{[\s\S]*?order:\s*11;/);
  assert.match(
    STYLE_CSS,
    /html\[data-ag-cs-style\]\[data-ag-cs-native-ctx-ring="hide"\]\s+\.agy-composer-footer\s+\[data-testid="context-usage-indicator"\]\s*\{\s*display:\s*none\s*!important;\s*\}/,
  );
  assert.match(
    STYLE_CSS,
    /html\[data-ag-cs-style\]\[data-ag-cs-composer="on"\]\s+\.surface-composer\s*>\s*\[data-testid="holiday-snow-overlay"\],\s*html\[data-ag-cs-style\]\[data-ag-cs-composer="on"\]\s+\.surface-composer-card\s*>\s*\[data-testid="holiday-frost-overlay"\]\s*\{\s*display:\s*none\s*!important;\s*\}/,
  );
});

test('runtime Plan A matrix toggles data-ag-cs-native-ctx-ring and Studio ring cleanly across all combinations', async () => {
  const dom = createMiniDom();
  try {
    const convo = dom.makeEl('div', { attrs: { 'data-testid': 'conversation-view' } });
    const inputBox = dom.makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
    const card = dom.makeEl('div', { className: 'surface-composer-card' });
    const footer = dom.makeEl('div', { className: 'agy-composer-footer' });
    const rightGroup = dom.makeEl('div', { className: 'shrink-0 flex items-center gap-0.5' });
    const nativeRing = dom.makeEl('button', { attrs: { 'data-testid': 'context-usage-indicator', 'aria-label': 'Context window 33% full' } });
    rightGroup.appendChild(nativeRing);
    footer.appendChild(rightGroup);
    card.appendChild(footer);
    inputBox.appendChild(card);
    convo.appendChild(inputBox);
    dom.body.appendChild(convo);

    const baseCfg = {
      ...cdp.DEFAULT_CONFIG,
      language: 'en',
      homeLayout: 'off',
      mascot: 'off',
      quotaAutoRetry: false,
      usageStatsEnabled: true,
      inlineStats: true,
      ringMode: 'quota',
      nativeContextRing: 'auto',
    };
    vm.runInNewContext(cdp.buildInjectExpression(baseCfg), dom.sandbox);

    // 1. Default (quota + auto / Dual Rings ON) -> native shown alongside Studio quota ring
    assert.equal(dom.docEl.getAttribute('data-ag-cs-native-ctx-ring'), 'show');
    assert.ok(footer.querySelector('.ag-cs-context-ring'), 'Studio quota ring mounted by default');

    // 2. Dual Rings OFF (quota + hide) -> native hidden, single Studio quota ring
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ ringMode: 'quota', nativeContextRing: 'hide' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-native-ctx-ring'), 'hide');
    assert.ok(footer.querySelector('.ag-cs-context-ring'));

    // 3. quota-used + auto (Dual Rings ON) -> native shown alongside Studio quota-used ring
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ ringMode: 'quota-used', nativeContextRing: 'auto' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-native-ctx-ring'), 'show');
    assert.ok(footer.querySelector('.ag-cs-context-ring'));

    // 4. quota-used + hide (Dual Rings OFF) -> native hidden
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ ringMode: 'quota-used', nativeContextRing: 'hide' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-native-ctx-ring'), 'hide');

    // 5. ringMode=off -> native shown regardless of dual-ring switch, Studio ring removed, inline stats preserved
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ ringMode: 'off', nativeContextRing: 'hide' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-native-ctx-ring'), 'show');
    assert.equal(footer.querySelector('.ag-cs-context-ring'), null);
    assert.ok(footer.querySelector('.ag-cs-inline-stats'), 'inline stats stay when only ringMode=off');

    // 6. usageStatsEnabled=false -> native shown
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ usageStatsEnabled: false, ringMode: 'quota', nativeContextRing: 'hide' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-native-ctx-ring'), 'show');

    // 7. REMOVE_EXPRESSION tears down root attribute cleanly
    vm.runInContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
    assert.equal(dom.docEl.hasAttribute('data-ag-cs-native-ctx-ring'), false);
  } finally {
    dom.cleanup();
  }
});

test('v2.38.0 new UI strings and dynamic rules translate across all 4 locale packs', () => {
  const cases = [
    ['Context and quota indicator', '上下文与配额指示器'],
    ['Context Window', '上下文窗口'],
    ['Instructions and tools', '指令与工具'],
    ['Hide snow', '隐藏积雪'],
    ['Hide Seasonal Touches', '隐藏季节特效'],
    ['Context window 33% full', '上下文窗口已使用 33%'],
    ['Context window about 45% full, compacted since the last response', '上下文窗口已使用约 45%（上次回复后已压缩）'],
    ['33% used', '已用 33%'],
    ['33% of the context window used', '已使用上下文窗口的 33%'],
    ['12.4K of 200K tokens', '12.4K / 200K tokens'],
  ];

  const zhPack = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'locales/zh-CN.json'), 'utf8'));
  assert.equal(zhPack.agyVersion, '2.38.0');
  const zhTr = i18nCore.createDomTranslator(() => zhPack);
  zhTr.setLanguage('zh-CN', null);
  for (const [src, expected] of cases) {
    assert.equal(zhTr.t(src), expected, `zh-CN should translate "${src}"`);
  }

  for (const lang of ['zh-TW', 'yue', 'ja']) {
    const bundle = i18nLocales.resolveLocaleBundle(lang);
    assert.equal(bundle.agyVersion, '2.38.0');
    const tr = i18nCore.createDomTranslator(() => bundle);
    tr.setLanguage(lang, null);
    for (const [src] of cases) {
      const out = tr.t(src);
      assert.notEqual(out, src, `${lang} should translate "${src}"`);
    }
  }
});

test('v2.38.0 native model-selector-icon avoids duplicate sparkle trigger and cleans legacy .ag-cs-periodic-trigger', () => {
  const dom = createMiniDom();
  try {
    const inputBox = dom.makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
    const card = dom.makeEl('div', { className: 'surface-composer-card' });
    const footer = dom.makeEl('div', { className: 'agy-composer-footer', attrs: { 'data-ag-cs-has-periodic': '1' } });
    const legacySparkle = dom.makeEl('button', { className: 'ag-cs-periodic-trigger' });
    const modelWrap = dom.makeEl('div', { className: 'no-focus-agent-input' });
    const modelBtn = dom.makeEl('button', { attrs: { 'data-testid': 'model-selector-trigger' } });
    const nativeIcon = dom.makeEl('img', { attrs: { 'data-testid': 'model-selector-icon', 'data-icon': '' } });
    const label = dom.makeEl('span', { text: 'Gemini 4 Neon' });
    modelBtn.append(nativeIcon, label);
    modelWrap.appendChild(modelBtn);
    footer.append(legacySparkle, modelWrap);
    card.appendChild(footer);
    inputBox.appendChild(card);
    dom.body.appendChild(inputBox);

    vm.runInNewContext(
      cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, periodicSelector: true, mascot: 'off', homeLayout: 'off' }),
      dom.sandbox
    );

    assert.equal(footer.querySelector('.ag-cs-periodic-trigger'), null, 'legacy sparkle trigger removed on inject');
    assert.equal(footer.hasAttribute('data-ag-cs-has-periodic'), false, 'legacy data-ag-cs-has-periodic attr cleaned');
    assert.ok(modelBtn.querySelector('[data-testid="model-selector-icon"]'), 'native v2.38.0 model brand icon preserved');

    dom.sandbox.window.__agClaudeStudio.openPeriodicSelector(null, modelBtn);
    assert.equal(dom.sandbox.window.__agClaudeStudio.getState().hasPeriodicSelector, true);
    assert.equal(footer.getAttribute('data-ag-cs-periodic-open'), '1');
    assert.equal(modelBtn.getAttribute('data-ag-cs-periodic-open'), '1');

    dom.sandbox.window.__agClaudeStudio.openPeriodicSelector(null, modelBtn);
    assert.equal(dom.sandbox.window.__agClaudeStudio.getState().hasPeriodicSelector, false);
    assert.equal(footer.hasAttribute('data-ag-cs-periodic-open'), false);
    assert.equal(modelBtn.hasAttribute('data-ag-cs-periodic-open'), false);
  } finally {
    dom.cleanup();
  }
});
