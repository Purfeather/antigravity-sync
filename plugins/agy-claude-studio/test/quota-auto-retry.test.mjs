import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');
const quotaRetryCore = require('../src/quota-retry-core.js');
const i18nLocales = require('../src/i18n-locales.js');
const i18nCore = require('../src/i18n-core.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── 1. Duration Parsing Across All 5 Locales & Edge Cases ───────────────────

test('parseResetDurationMs parses EN, zh-CN, zh-TW, yue, and ja bare durations accurately', () => {
  const S = 1000;
  const M = 60 * S;
  const H = 60 * M;
  const D = 24 * H;
  const W = 7 * D;

  const cases = [
    ['1d 2h 3m 4s', 1 * D + 2 * H + 3 * M + 4 * S],
    ['45m', 45 * M],
    ['30s', 30 * S],
    ['2 hours 15 minutes', 2 * H + 15 * M],
    ['1 hr 5 min', 1 * H + 5 * M],
    ['in 12 seconds', 12 * S],
    ['1 day, 4 hrs and 30 mins', 1 * D + 4 * H + 30 * M],
    ['1 week 2 days', 1 * W + 2 * D],
    ['1.5h', 90 * M],
    ['03:20', 3 * M + 20 * S],
    ['01:12:05', 1 * H + 12 * M + 5 * S],
    ['less than a minute', 1 * M],
    ['< 1m', 1 * M],
    ['1天2小时3分4秒', 1 * D + 2 * H + 3 * M + 4 * S],
    ['3 分 20 秒', 3 * M + 20 * S],
    ['2 小時 10 分', 2 * H + 10 * M],
    ['2個鐘15分', 2 * H + 15 * M],
    ['2日3個鐘', 2 * D + 3 * H],
    ['1時間30分45秒', 1 * H + 30 * M + 45 * S],
    ['3分20秒', 3 * M + 20 * S],
    ['1分未満', 1 * M],
  ];

  for (const [input, expected] of cases) {
    assert.equal(quotaRetryCore.parseResetDurationMs(input), expected, `Failed bare parse for: ${input}`);
  }
});

test('parseResetDurationMs parses full Antigravity quota banners without misreading 5-hour limit window', () => {
  const S = 1000;
  const M = 60 * S;
  const H = 60 * M;
  const D = 24 * H;

  const banners = [
    [
      'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3m 20s.',
      3 * M + 20 * S,
    ],
    ['You have hit your 5-hour limit, it refreshes in 1h 12m.', 1 * H + 12 * M],
    [
      'You have hit your 5-hour limit, it refreshes in 1h 12m. If on a supported paid plan, you can use AI credits in the interim or upgrade to a higher tier.',
      1 * H + 12 * M,
    ],
    ['You have hit your weekly limit, it refreshes in 2d 3h.', 2 * D + 3 * H],
    [
      'You have hit your weekly limit, the 5-hour limit does not currently apply. Your weekly limit will fully refresh in 6 days, 22 hours.',
      6 * D + 22 * H,
    ],
    ['You have used all of your 5-hour limit, it will fully refresh in 45m.', 45 * M],
    ['个人配额已用尽，请升级订阅以提升额度上限。将于 3 分 20 秒后重置。', 3 * M + 20 * S],
    ['5 小时额度已用尽，将于 1 小时 12 分钟后重置。', 1 * H + 12 * M],
    ['本周额度已用尽，当前不适用 5 小时额度限制。本周额度将于 2天3小时后完全重置。', 2 * D + 3 * H],
    ['5 小時額度已用盡，將於 1 小時 12 分鐘後重設。', 1 * H + 12 * M],
    ['5 個鐘額度用晒，1個鐘12分鐘後會重設。', 1 * H + 12 * M],
    ['今個禮拜額度用晒，暫時唔適用 5 個鐘額度限制。今個禮拜額度會喺 2日3個鐘後完全重設。', 2 * D + 3 * H],
    ['5時間上限に達しました。1時間12分後にリセットされます。', 1 * H + 12 * M],
    [
      '個人クォータの上限に達しました。上限を引き上げるにはサブスクリプションをアップグレードしてください。3分20秒後にリセットされます。',
      3 * M + 20 * S,
    ],
  ];

  for (const [text, expected] of banners) {
    assert.equal(quotaRetryCore.parseResetDurationMs(text), expected, `Banner parse mismatch for: ${text}`);
    assert.equal(quotaRetryCore.isQuotaExhaustedText(text), true, `Expected quota-exhausted=true for: ${text}`);
  }
});

test('parseResetDurationMs works seamlessly on actual i18n-core translated quota strings for all locales', () => {
  const sources = [
    ['Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3m 20s.', 200_000],
    ['You have hit your 5-hour limit, it refreshes in 1h 12m.', 4_320_000],
    ['You have hit your weekly limit, it refreshes in 2d 3h.', 183_600_000],
    [
      'You have hit your weekly limit, the 5-hour limit does not currently apply. Your weekly limit will fully refresh in 6 days, 22 hours.',
      597_600_000,
    ],
  ];

  const translator = i18nCore.createDomTranslator(i18nLocales.resolveLocaleBundle);
  for (const lang of ['zh-CN', 'zh-TW', 'yue', 'ja']) {
    translator.setLanguage(lang);
    for (const [src, expectedMs] of sources) {
      const translated = translator.t(src) || src;
      assert.notEqual(translated, src, `[${lang}] expected localized translation for: ${src}`);
      assert.equal(
        quotaRetryCore.isQuotaExhaustedText(translated),
        true,
        `[${lang}] isQuotaExhaustedText failed on: ${translated}`
      );
      assert.equal(
        quotaRetryCore.parseResetDurationMs(translated),
        expectedMs,
        `[${lang}] parseResetDurationMs failed on: ${translated}`
      );
    }
  }
});

test('parseResetDurationMs and isQuotaExhaustedText reject invalid, zero, negative, huge, and non-exhausted inputs', () => {
  for (const bad of ['', null, undefined, '0s', '-5m', 'Resets in 0s.', '999 days', '5mo', '500ms', 'hello 3m world', 'Network error. Please retry.']) {
    assert.equal(quotaRetryCore.parseResetDurationMs(bad), null, `Expected null for invalid input: ${String(bad)}`);
  }

  for (const nonExhausted of [
    'You have used some of your 5-hour limit, it will fully refresh in 3h.',
    'You have used some of your weekly limit, it will fully refresh in 2d 4h.',
    '5 小时额度已使用一部分，将于 3 小时后重置。',
    '本周额度已使用一部分，将于 2 天后重置。',
    'Your quota for this model is running low.',
    'Network connection lost. Please try again.',
  ]) {
    assert.equal(quotaRetryCore.isQuotaExhaustedText(nonExhausted), false, `False positive on: ${nonExhausted}`);
  }
});

// ── 2. Safety Buffer, Target Reconciliation, Clamp & 5-Locale Formatting ────

test('safety buffer, reconciliation, 32-bit timeout clamp, and 5-locale countdown formatting behave properly', () => {
  const now = 1_700_000_000_000;
  const target = quotaRetryCore.computeTargetAt(now, 200_000);
  assert.equal(target, now + 200_000 + quotaRetryCore.DEFAULT_SAFETY_BUFFER_MS);

  // Minor drift (<= 15s) keeps target stable (no jitter)
  assert.equal(quotaRetryCore.reconcileTargetAt(target, now + 3000, 194_000), target);
  // Longer coarse estimate keeps target stable
  assert.equal(quotaRetryCore.reconcileTargetAt(target, now + 3000, 210_000), target);
  // Significantly shorter host countdown (> 15s shorter) gently tightens target
  const tightened = quotaRetryCore.reconcileTargetAt(target, now + 10_000, 120_000);
  assert.equal(tightened, now + 10_000 + 120_000 + quotaRetryCore.DEFAULT_SAFETY_BUFFER_MS);

  // 32-bit setTimeout clamp
  assert.equal(quotaRetryCore.clampTimeoutDelay(9_999_999_999), 2147483647);
  assert.equal(quotaRetryCore.clampTimeoutDelay(-50), 0);

  // Countdown formatting
  assert.equal(quotaRetryCore.formatCountdown(200_000, 'zh-CN'), '03:20');
  assert.equal(quotaRetryCore.formatCountdown(100, 'en'), '00:01');
  assert.equal(quotaRetryCore.formatCountdown(0, 'en'), '00:00');
  assert.equal(quotaRetryCore.formatCountdown(4_325_000, 'zh-CN'), '1小时12分05秒');
  assert.equal(quotaRetryCore.formatCountdown(4_325_000, 'zh-TW'), '1小時12分05秒');
  assert.equal(quotaRetryCore.formatCountdown(4_325_000, 'yue'), '1個鐘12分05秒');
  assert.equal(quotaRetryCore.formatCountdown(4_325_000, 'en'), '1h 12m 05s');
  assert.equal(quotaRetryCore.formatCountdown(4_325_000, 'ja'), '1時間12分05秒');
  assert.equal(quotaRetryCore.formatCountdown(183_600_000, 'en'), '2d 3h 00m');
  assert.equal(quotaRetryCore.formatCountdown(183_600_000, 'zh-CN'), '2天3小时00分');

  // 5-locale UI strings from i18n-locales.js
  const expectedIdle = {
    'zh-CN': '额度恢复后自动重试',
    'zh-TW': '額度恢復後自動重試',
    yue: '額度恢復後自動重試',
    en: 'Auto-retry when quota resets',
    ja: 'クォータ回復後に自動再試行',
  };
  for (const [lang, idle] of Object.entries(expectedIdle)) {
    const ui = i18nLocales.getUiStrings(lang);
    const strings = quotaRetryCore.getQuotaRetryStrings(lang, ui);
    assert.equal(strings.idle, idle, `Idle label mismatch for ${lang}`);
    const armed = strings.armed(200_000);
    assert.ok(armed.includes('03:20'), `Armed string should contain 03:20 for ${lang}, got: ${armed}`);
  }
});

// ── 3. Full Runtime DOM Simulation Helper (Fake Clock + Fake Timers) ────────

function createSimulatedRuntimeEnv({
  language = 'zh-CN',
  cascadeId = '11111111-1111-4111-8111-111111111111',
  initialNow = 1_700_000_000_000,
  onExecCommand = null,
  hasFocus = true,
} = {}) {
  let fakeNow = initialNow;
  let nextTimerId = 1;
  let docHasFocus = Boolean(hasFocus);
  const timers = new Map(); // id -> { fn, delay, nextAt, isInterval }
  const docListeners = new Map();
  const execCommands = [];

  function addTimer(fn, delay, isInterval) {
    const id = nextTimerId++;
    const ms = Math.max(0, Number(delay) || 0);
    timers.set(id, { id, fn, delay: ms, nextAt: fakeNow + ms, isInterval });
    return id;
  }

  function removeTimer(id) {
    timers.delete(id);
  }

  function countActiveIntervals() {
    let n = 0;
    for (const t of timers.values()) {
      if (t.isInterval && t.delay === 1000) n += 1;
    }
    return n;
  }

  function advanceMs(ms) {
    const endAt = fakeNow + ms;
    let guard = 0;
    while (guard < 5000) {
      guard += 1;
      let next = null;
      for (const t of timers.values()) {
        if (t.nextAt <= endAt && (!next || t.nextAt < next.nextAt)) {
          next = t;
        }
      }
      if (!next) break;
      fakeNow = next.nextAt;
      if (next.isInterval) {
        next.nextAt = fakeNow + Math.max(1, next.delay);
      } else {
        timers.delete(next.id);
      }
      next.fn();
    }
    fakeNow = endAt;
  }

  function matchesSingleSelector(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    const s = sel.trim();
    if (!s) return false;
    if (s.includes(' ')) {
      const parts = s.split(/\s+/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (!matchesSingleSelector(el, last)) return false;
      let anc = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        let found = false;
        while (anc) {
          if (matchesSingleSelector(anc, parts[i])) {
            found = true;
            anc = anc.parentElement;
            break;
          }
          anc = anc.parentElement;
        }
        if (!found) return false;
      }
      return true;
    }
    let rem = s;
    const tagM = rem.match(/^([a-zA-Z0-9_-]+)/);
    if (tagM) {
      if (el.tagName !== tagM[1].toUpperCase()) return false;
      rem = rem.slice(tagM[0].length);
    }
    while (rem.length) {
      if (rem[0] === '#') {
        const m = rem.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.id !== m[1]) return false;
        rem = rem.slice(m[0].length);
      } else if (rem[0] === '.') {
        const m = rem.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        rem = rem.slice(m[0].length);
      } else if (rem[0] === '[') {
        const m = rem.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/);
        if (!m) return false;
        const val = el.getAttribute(m[1]);
        if (m[2] !== undefined ? val !== m[2] : val === null) return false;
        rem = rem.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchesSelector(el, selectorList) {
    return String(selectorList || '')
      .split(',')
      .some((part) => matchesSingleSelector(el, part));
  }

  function makeEl(tag, { id = '', className = '', attrs = {}, text = '' } = {}) {
    const classes = new Set((className || '').split(/\s+/).filter(Boolean));
    const attrMap = new Map(Object.entries(attrs));
    const listeners = new Map();
    const style = {
      display: '',
      visibility: '',
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    };
    let textVal = text;

    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id,
      type: attrs.type || '',
      checked: false,
      disabled: false,
      clicks: 0,
      innerHTML: '',
      style,
      children: [],
      parentElement: null,
      get parentNode() { return this.parentElement; },
      get childNodes() { return this.children; },
      get childElementCount() { return this.children.length; },
      get firstChild() { return this.children[0] || null; },
      get lastElementChild() { return this.children[this.children.length - 1] || null; },
      focus() { doc.activeElement = this; },
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
      },
      get textContent() {
        if (this.children.length === 0) return textVal;
        return (textVal ? textVal + ' ' : '') + this.children.map((c) => c.textContent).join(' ');
      },
      set textContent(v) {
        textVal = String(v ?? '');
      },
      get className() { return Array.from(classes).join(' '); },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add(...cs) { for (const c of cs) classes.add(c); },
        remove(...cs) { for (const c of cs) classes.delete(c); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) { classes.delete(c); return false; }
            classes.add(c); return true;
          }
          if (force) classes.add(c); else classes.delete(c);
          return Boolean(force);
        },
      },
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === doc.documentElement) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
        if (k === 'disabled') this.disabled = true;
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k === 'class') return this.className || null;
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      hasAttribute(k) {
        return this.getAttribute(k) !== null;
      },
      removeAttribute(k) {
        attrMap.delete(k);
        if (k === 'disabled') this.disabled = false;
      },
      appendChild(child) {
        if (child.parentElement) {
          const i = child.parentElement.children.indexOf(child);
          if (i >= 0) child.parentElement.children.splice(i, 1);
        }
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      insertBefore(child, ref) {
        if (!ref) return this.appendChild(child);
        if (child.parentElement) {
          const i = child.parentElement.children.indexOf(child);
          if (i >= 0) child.parentElement.children.splice(i, 1);
        }
        const idx = this.children.indexOf(ref);
        child.parentElement = this;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      remove() {
        if (!this.parentElement) return;
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
        this.parentElement = null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.children) {
            if (matchesSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const isEventInstance = Boolean(ev && typeof ev.preventDefault === 'function');
        const event = isEventInstance
          ? ev
          : {
              target: this,
              stopped: false,
              prevented: false,
              defaultPrevented: false,
              stopPropagation() { this.stopped = true; },
              stopImmediatePropagation() { this.stopped = true; },
              preventDefault() { this.prevented = true; this.defaultPrevented = true; },
              ...ev,
            };
        if (isEventInstance) event.target = this;
        const type = event.type;
        // Capture listeners on document first
        for (const fn of Array.from(docListeners.get(type) || [])) {
          fn(event);
          if (event.stopped) return !(event.prevented || event.defaultPrevented);
        }
        for (const fn of Array.from(listeners.get(type) || [])) {
          fn(event);
        }
        return !(event.prevented || event.defaultPrevented);
      },
      click() {
        this.clicks += 1;
        this.dispatchEvent({ type: 'click', button: 0 });
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 320, height: 40, right: 320, bottom: 40 };
      },
    };
    return el;
  }

  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  const appRoot = makeEl('div', { id: 'root' });
  body.appendChild(appRoot);
  html.appendChild(head);
  html.appendChild(body);

  let currentStoreCascadeId = cascadeId;
  const storeSubs = new Set();
  const mockStore = {
    getState() {
      return {
        conversation: { convoState: { type: 'active', cascadeId: currentStoreCascadeId } },
      };
    },
    dispatch() {},
    subscribe(fn) {
      storeSubs.add(fn);
      return () => storeSubs.delete(fn);
    },
  };
  appRoot['__reactContainer$mock'] = {
    current: {
      memoizedProps: { value: { store: mockStore } },
      child: null,
      sibling: null,
      return: null,
    },
  };

  const doc = {
    documentElement: html,
    head,
    body,
    activeElement: body,
    hidden: false,
    readyState: 'complete',
    hasFocus: () => docHasFocus,
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ''), parentElement: null }),
    getElementById: (id) => html.querySelector('#' + id),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    execCommand(cmd, _ui, val) {
      execCommands.push({ cmd, val, activeElement: doc.activeElement });
      if (typeof onExecCommand === 'function') {
        return Boolean(onExecCommand(cmd, val, doc.activeElement));
      }
      return false;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  class FakeInputEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.data = init.data ?? null;
      this.inputType = init.inputType || '';
      this.defaultPrevented = false;
      this.prevented = false;
      this.stopped = false;
    }
    preventDefault() {
      this.defaultPrevented = true;
      this.prevented = true;
    }
    stopPropagation() {
      this.stopped = true;
    }
    stopImmediatePropagation() {
      this.stopped = true;
    }
  }

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(fakeNow);
      else super(...args);
    }
    static now() {
      return fakeNow;
    }
  }

  const sandbox = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    WeakMap,
    WeakSet,
    RegExp,
    JSON,
    Promise,
    Error,
    TypeError,
    Date: FakeDate,
    InputEvent: FakeInputEvent,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: (fn, ms) => addTimer(fn, ms, false),
    clearTimeout: (id) => removeTimer(id),
    setInterval: (fn, ms) => addTimer(fn, ms, true),
    clearInterval: (id) => removeTimer(id),
    requestAnimationFrame: (fn) => addTimer(() => fn(fakeNow), 16, false),
    cancelAnimationFrame: (id) => removeTimer(id),
    performance: { now: () => fakeNow },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
    location: { pathname: `/c/${cascadeId}`, href: `https://local.antigravity/c/${cascadeId}`, protocol: 'https:' },
    document: doc,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);

  function inject(cfgOverride = {}) {
    const expr = cdp.buildInjectExpression({
      language,
      homeRipple: false,
      mascot: 'off',
      smoothCaret: false,
      usageStatsEnabled: false,
      pollIntervalMs: 60_000,
      ...cfgOverride,
    });
    vm.runInContext(expr, ctx);
    advanceMs(60);
  }

  function remove() {
    vm.runInContext(cdp.REMOVE_EXPRESSION, ctx);
  }

  function setStoreCascadeId(nextId) {
    currentStoreCascadeId = nextId;
    sandbox.location.pathname = `/c/${nextId}`;
    for (const fn of Array.from(storeSubs)) fn();
  }

  function triggerSync() {
    sandbox.window.__agClaudeStudio?.refreshConfig?.({ language: sandbox.window.__agClaudeStudio?.getConfig?.()?.language || language });
    advanceMs(60);
  }

  return {
    ctx,
    sandbox,
    doc,
    body,
    makeEl,
    inject,
    remove,
    advanceMs,
    countActiveIntervals,
    setStoreCascadeId,
    setHasFocus: (v) => { docHasFocus = Boolean(v); },
    triggerSync,
    execCommands,
    getNow: () => fakeNow,
  };
}

function buildConversationWithQuotaBanner(env, {
  cascadeId = '11111111-1111-4111-8111-111111111111',
  bannerText = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3m 20s.',
  retryLabel = 'Retry',
} = {}) {
  const view = env.makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': cascadeId } });
  const banner = env.makeEl('div', { className: 'quota-error-banner' });
  const msg = env.makeEl('p', { text: bannerText });
  const actions = env.makeEl('div', { className: 'banner-actions' });
  const upgradeBtn = env.makeEl('button', { text: 'Upgrade' });
  const retryBtn = env.makeEl('button', { text: retryLabel });
  actions.appendChild(upgradeBtn);
  actions.appendChild(retryBtn);
  banner.appendChild(msg);
  banner.appendChild(actions);

  const inputBox = env.makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
  const editor = env.makeEl('div', { attrs: { contenteditable: 'true' } });
  const sendBtn = env.makeEl('button', { attrs: { type: 'submit', 'aria-label': 'Send message' }, text: 'Send' });
  inputBox.appendChild(editor);
  inputBox.appendChild(sendBtn);

  view.appendChild(banner);
  view.appendChild(inputBox);
  env.body.appendChild(view);

  return { view, banner, msg, actions, upgradeBtn, retryBtn, inputBox, editor, sendBtn };
}

// ── 4. Runtime E2E Behavior & Cancellation Tests ────────────────────────────

test('mounts checkbox beside native Retry button without moving it, runs 0 timers while unchecked, ticks live, and clicks Retry once on expiry', () => {
  const env = createSimulatedRuntimeEnv({ language: 'zh-CN' });
  const dom = buildConversationWithQuotaBanner(env, {
    bannerText: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 10s.',
  });

  // Also add a non-quota error banner and a partial-usage notice to ensure zero false mounts
  const normalErr = env.makeEl('div', { className: 'normal-error' });
  normalErr.appendChild(env.makeEl('p', { text: 'Network connection failed. Please retry.' }));
  normalErr.appendChild(env.makeEl('button', { text: 'Retry' }));
  dom.view.appendChild(normalErr);

  const partialNotice = env.makeEl('div', { className: 'partial-usage' });
  partialNotice.appendChild(env.makeEl('p', { text: 'You have used some of your 5-hour limit, it will fully refresh in 2h.' }));
  partialNotice.appendChild(env.makeEl('button', { text: 'Retry' }));
  dom.view.appendChild(partialNotice);

  env.inject();

  // Mounted ONLY once as Claude-style card directly after native banner (native retryBtn untouched!)
  const wraps = env.doc.querySelectorAll('.ag-cs-quota-retry-wrap');
  assert.equal(wraps.length, 1);
  const wrap = wraps[0];
  const chatCard = env.doc.querySelector('.ag-cs-quota-chat-card[data-ag-cs-quota-mode="retry"]');
  assert.ok(chatCard);
  const statusEl = chatCard.querySelector('.ag-cs-quota-chat-status');
  assert.equal(wrap.getAttribute('data-ag-no-i18n'), '1');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
  assert.equal(dom.retryBtn.parentElement, dom.actions);
  assert.equal(dom.banner.nextSibling, chatCard);
  assert.equal(dom.banner.getAttribute('data-ag-cs-quota-typea-hidden'), '1');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动重试');

  // ZERO active 1s countdown timers while unchecked
  assert.equal(env.countActiveIntervals(), 0);

  // Check the box -> arms for 10s + 60s buffer = 70s (01:10); checkbox text stays fixed while status line above shows clock + countdown
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动重试');
  assert.ok(statusEl.textContent.includes('自动重试') && statusEl.textContent.includes('01:10'));
  assert.equal(env.countActiveIntervals(), 1);

  // Advance 5 seconds -> countdown ticks to 01:05, Retry not yet clicked
  env.advanceMs(5000);
  assert.equal(dom.retryBtn.clicks, 0);
  assert.ok(statusEl.textContent.includes('01:05'));

  // Switch language live to English -> countdown updates in English
  env.sandbox.window.__agClaudeStudio.refreshConfig({ language: 'en' });
  env.advanceMs(100);
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, 'Auto-retry when limits reset');
  assert.ok(statusEl.textContent.includes('Auto-retrying at'));

  // Advance past expiry (65.5s more) -> clicks Retry ONCE and enters verifying; removing banner completes & stops timer
  env.advanceMs(65_500);
  assert.equal(dom.retryBtn.clicks, 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');
  dom.banner.remove();
  env.advanceMs(13_000);
  assert.equal(input.checked, false);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, 'Auto-retry when limits reset');
  assert.equal(env.countActiveIntervals(), 0);

  // Advancing further NEVER double-fires
  env.advanceMs(30_000);
  assert.equal(dom.retryBtn.clicks, 1);

  env.remove();
});

test('reconciles armed countdown without jitter when host banner text updates to a significantly shorter duration', () => {
  const env = createSimulatedRuntimeEnv({ language: 'en' });
  const dom = buildConversationWithQuotaBanner(env, {
    bannerText: 'You have hit your 5-hour limit, it refreshes in 2m.',
  });
  env.inject();

  const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
  const statusEl = env.doc.querySelector('.ag-cs-quota-chat-status');
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });
  // Initial target: 120s + 60s buffer = 180s -> 03:00
  assert.ok(statusEl.textContent.includes('03:00'));

  // After 5s, host updates text to 1m (60s + 60s = 120s vs remaining 175s -> >15s shorter -> tightens!)
  env.advanceMs(5000);
  dom.msg.textContent = 'You have hit your 5-hour limit, it refreshes in 1m.';
  env.triggerSync();
  assert.ok(statusEl.textContent.includes('02:00'));

  // Minor jitter (+3s) must NOT push target backwards or jitter countdown
  dom.msg.textContent = 'You have hit your 5-hour limit, it refreshes in 1m 3s.';
  env.triggerSync();
  assert.ok(statusEl.textContent.includes('02:00'));

  // Fires right after tightened 120s mark
  env.advanceMs(120_500);
  assert.equal(dom.retryBtn.clicks, 1);
  dom.banner.remove();
  env.advanceMs(13_000);
  assert.equal(env.countActiveIntervals(), 0);

  env.remove();
});

test('auto-cancels cleanly on uncheck, manual Retry click, manual composer send (Enter & Send button), banner removal, conversation switch, disabled Retry, and teardown', () => {
  // Case A: Uncheck
  {
    const env = createSimulatedRuntimeEnv({ language: 'en' });
    const dom = buildConversationWithQuotaBanner(env, { bannerText: 'Individual quota reached. Resets in 10s.' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);

    input.checked = false;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
    env.remove();
  }

  // Case B: Manual Retry click
  {
    const env = createSimulatedRuntimeEnv({ language: 'en' });
    const dom = buildConversationWithQuotaBanner(env, { bannerText: 'Individual quota reached. Resets in 10s.' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.retryBtn.click(); // manual click (clicks becomes 1)
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 1, 'Must not fire a second auto-click after manual Retry');
    env.remove();
  }

  // Case C: Manual composer send via Enter key
  {
    const env = createSimulatedRuntimeEnv({ language: 'en' });
    const dom = buildConversationWithQuotaBanner(env, { bannerText: 'Individual quota reached. Resets in 10s.' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.editor.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, isComposing: false });
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
    env.remove();
  }

  // Case D: Manual composer send via Send button click
  {
    const env = createSimulatedRuntimeEnv({ language: 'en' });
    const dom = buildConversationWithQuotaBanner(env, { bannerText: 'Individual quota reached. Resets in 10s.' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.sendBtn.click();
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
    env.remove();
  }

  // Case E: Quota banner removed from DOM
  {
    const env = createSimulatedRuntimeEnv({ language: 'en' });
    const dom = buildConversationWithQuotaBanner(env, { bannerText: 'Individual quota reached. Resets in 10s.' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.banner.remove();
    env.advanceMs(2000);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
    env.remove();
  }

  // Case F: Conversation switch (Redux store & view cascadeId change)
  {
    const env = createSimulatedRuntimeEnv({
      language: 'en',
      cascadeId: '11111111-1111-4111-8111-111111111111',
    });
    const dom = buildConversationWithQuotaBanner(env, {
      cascadeId: '11111111-1111-4111-8111-111111111111',
      bannerText: 'Individual quota reached. Resets in 10s.',
    });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);

    // Switch to another conversation via Redux store (or next 1s tick)
    env.setStoreCascadeId('22222222-2222-4222-8222-222222222222');
    env.advanceMs(1200);
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
    env.remove();
  }

  // Case F2: Reused conversation-view mutating data-cascade-id
  {
    const env = createSimulatedRuntimeEnv({
      language: 'en',
      cascadeId: '11111111-1111-4111-8111-111111111111',
    });
    const dom = buildConversationWithQuotaBanner(env, {
      cascadeId: '11111111-1111-4111-8111-111111111111',
      bannerText: 'Individual quota reached. Resets in 10s.',
    });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);

    dom.view.setAttribute('data-cascade-id', '33333333-3333-4333-8333-333333333333');
    env.advanceMs(1200);
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
    env.remove();
  }

  // Case G: Disabled Retry button at expiry does not click
  {
    const env = createSimulatedRuntimeEnv({ language: 'en' });
    const dom = buildConversationWithQuotaBanner(env, { bannerText: 'Individual quota reached. Resets in 5s.' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.retryBtn.disabled = true;
    env.advanceMs(67_000);
    assert.equal(dom.retryBtn.clicks, 0);
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.remove();
  }

  // Case H: Runtime destroy & REMOVE_EXPRESSION leave zero DOM nodes, zero globals, zero timers
  {
    const env = createSimulatedRuntimeEnv({ language: 'ja' });
    const dom = buildConversationWithQuotaBanner(env, {
      bannerText: '5時間上限に達しました。10秒後にリセットされます。',
      retryLabel: '再試行',
    });
    env.inject();
    const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
    assert.ok(wrap);
    assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, 'クォータ回復後に自動再試行');

    const input = wrap.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);

    env.remove();
    assert.equal(env.countActiveIntervals(), 0);
    assert.equal(env.doc.querySelectorAll('.ag-cs-quota-retry-wrap').length, 0);
    assert.equal(env.sandbox.globalThis.__agCsQuotaRetryCore, undefined);
    env.advanceMs(25_000);
    assert.equal(dom.retryBtn.clicks, 0);
  }
});

// ── 5. Packaging, REMOVE_EXPRESSION, and CSS Hygiene Checks ─────────────────

test('cdp.js registers quota-retry-core.js in RUNTIME_PARTS and REMOVE_EXPRESSION, and style.css follows zero-:has() rules', () => {
  assert.ok(cdp.RUNTIME_PARTS.includes('quota-retry-core.js'));
  assert.ok(cdp.RUNTIME_PARTS.indexOf('quota-retry-core.js') < cdp.RUNTIME_PARTS.indexOf('ui-runtime.js'));
  assert.ok(cdp.REMOVE_EXPRESSION.includes('__agCsQuotaRetryCore'));
  assert.ok(cdp.REMOVE_EXPRESSION.includes('.ag-cs-quota-retry-wrap'));

  const css = cdp.readCss();
  const sectionIdx = css.indexOf('/* ── Quota Exhausted Banner Auto-Retry Checkbox');
  assert.ok(sectionIdx >= 0, 'Quota Auto-Retry CSS section exists');
  const sectionCss = css.slice(sectionIdx);
  assert.ok(!sectionCss.includes(':has('), 'Quota Auto-Retry CSS must not use :has()');
  assert.ok(!sectionCss.includes('scrollbar-width'), 'Quota Auto-Retry CSS must not use scrollbar-width');
  assert.ok(sectionCss.includes('var(--primary-foreground, #ffffff)'), 'Checkbox checkmark should use --primary-foreground');
});

test('extractBannerTextWithoutOwnNodes joins adjacent React JSX text nodes without inserting spaces', () => {
  const span = {
    nodeType: 1,
    childNodes: [
      { nodeType: 3, textContent: 'Quota exhausted. Resets in ' },
      { nodeType: 3, textContent: '03' },
      { nodeType: 3, textContent: ':' },
      { nodeType: 3, textContent: '20' },
    ],
  };
  const extracted = quotaRetryCore.extractBannerTextWithoutOwnNodes(span);
  assert.equal(extracted, 'Quota exhausted. Resets in 03:20');
  assert.equal(quotaRetryCore.parseResetDurationMs(extracted), 200_000);
});

// ── 6. Quota Auto-Continue v2: Absolute Timestamps, Locales, Type B, Backoff ──

test('parseResetTargetMs and parseResetDurationMs parse absolute local timestamps across all formats and bounds', () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime(); // 2026-12-03 17:00:00 local
  const targetSec = new Date(2026, 11, 3, 17, 57, 20, 0).getTime(); // +57m20s
  const targetMin = new Date(2026, 11, 3, 17, 57, 0, 0).getTime(); // +57m00s
  const diffSec = targetSec - now;
  const diffMin = targetMin - now;

  const exactSecCases = [
    '2026/12/3 17:57:20',
    '2026-12-03 17:57:20',
    '2026年12月3日 17:57:20',
    '2026年12月3日17时57分20秒',
    '将在 2026/12/3 17:57:20 刷新',
    '将于 2026/12/3 17:57:20 刷新',
    "Your plan's baseline quota will refresh on 2026/12/3 17:57:20. To continue using this model now, enable AI Credit overages.",
    '你当前套餐的基础配额将于 2026/12/3 17:57:20 刷新。如需立即继续使用此模型，请开启 AI 额度超额计费。',
    '你目前方案的基礎配額將於 2026/12/3 17:57:20 刷新。如需立即繼續使用此模型，請開啟 AI 額度超额計費。',
    '你目前方案嘅基礎配額將會喺 2026/12/3 17:57:20 刷新。如果想即刻繼續用呢個模型，請開啟 AI 額度超額計費。',
    '現在のプランの基本クォータは 2026/12/3 17:57:20 にリセットされます。今すぐこのモデルを引き続き使用するには、AI クレジットの超過利用を有効にしてください。',
    'Dec 3, 2026, 5:57:20 PM',
    'December 3, 2026 at 5:57:20 PM',
    '3 Dec 2026, 17:57:20',
    '12/3/2026, 5:57:20 PM',
    "Your plan's baseline quota will refresh on Dec 3, 2026, 5:57:20 PM. To continue using this model now, enable AI Credit overages.",
    "Your plan's baseline quota will refresh on 12/3/2026, 5:57:20 PM. To continue using this model now, enable AI Credit overages.",
  ];

  for (const input of exactSecCases) {
    assert.equal(quotaRetryCore.parseResetTargetMs(input, now), targetSec, `Target mismatch for: ${input}`);
    assert.equal(quotaRetryCore.parseResetDurationMs(input, now), diffSec, `Duration mismatch for: ${input}`);
  }

  for (const input of ['2026/12/03 17:57', '2026-12-03 17:57', '2026年12月3日 17:57', 'Your quota refreshes at 5:57 PM.']) {
    assert.equal(quotaRetryCore.parseResetTargetMs(input, now), targetMin, `Minute target mismatch for: ${input}`);
    assert.equal(quotaRetryCore.parseResetDurationMs(input, now), diffMin, `Minute duration mismatch for: ${input}`);
  }

  // "at 5:57 PM" rolls over to next day when 5:57 PM has already passed today
  const lateNow = new Date(2026, 11, 3, 18, 10, 0, 0).getTime();
  const nextDayTarget = new Date(2026, 11, 4, 17, 57, 0, 0).getTime();
  assert.equal(quotaRetryCore.parseResetTargetMs('Quota resets at 5:57 PM.', lateNow), nextDayTarget);
  assert.equal(quotaRetryCore.parseResetDurationMs('Quota resets at 5:57 PM.', lateNow), nextDayTarget - lateNow);

  // Relative durations also work through parseResetTargetMs
  assert.equal(
    quotaRetryCore.parseResetTargetMs('错误 个人配额已用尽，请升级订阅以提升额度上限。将于 1小时23分钟56秒后重置。', now),
    now + (1 * 3600 + 23 * 60 + 56) * 1000
  );

  // Small past grace (10s past) is accepted cleanly without false negatives
  const justPassedNow = targetSec + 10_000;
  assert.equal(quotaRetryCore.parseResetTargetMs('2026/12/3 17:57:20', justPassedNow), targetSec);
  assert.equal(quotaRetryCore.parseResetDurationMs('2026/12/3 17:57:20', justPassedNow), quotaRetryCore.MIN_DURATION_MS);

  // Stale past dates, far-future dates (>14d), invalid calendar dates, and bare dates without time return null
  for (const bad of [
    '2026/12/3 16:50:00', // 10 minutes in the past (> PAST_GRACE_MS)
    '2020/01/01 00:00:00',
    '2026/12/30 17:57:20', // 27 days ahead (> MAX_DURATION_MS)
    '2026/02/30 17:57:20', // invalid calendar date
    '2026/12/3 25:99:00', // invalid clock time
    'Error ID: 2026-12-03', // bare date without time
  ]) {
    assert.equal(quotaRetryCore.parseResetTargetMs(bad, now), null, `Expected null target for: ${bad}`);
    assert.equal(quotaRetryCore.parseResetDurationMs(bad, now), null, `Expected null duration for: ${bad}`);
  }
});

test('baseline quota refresh i18n rule translates across zh-CN, zh-TW, yue, ja and parses seamlessly in both EN and translated forms', () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  const expectedTarget = new Date(2026, 11, 3, 17, 57, 20, 0).getTime();
  const src =
    "Your plan's baseline quota will refresh on 2026/12/3 17:57:20. To continue using this model now, enable AI Credit overages.";

  assert.equal(quotaRetryCore.isQuotaExhaustedText(src), true);
  assert.equal(quotaRetryCore.parseResetTargetMs(src, now), expectedTarget);

  const expectedTranslations = {
    'zh-CN': '你当前套餐的基础配额将于 2026/12/3 17:57:20 刷新。如需立即继续使用此模型，请开启 AI 额度超额计费。',
    'zh-TW': '你目前方案的基礎配額將於 2026/12/3 17:57:20 刷新。如需立即繼續使用此模型，請開啟 AI 額度超額計費。',
    yue: '你目前方案嘅基礎配額將會喺 2026/12/3 17:57:20 刷新。如果想即刻繼續用呢個模型，請開啟 AI 額度超額計費。',
    ja: '現在のプランの基本クォータは 2026/12/3 17:57:20 にリセットされます。今すぐこのモデルを引き続き使用するには、AI クレジットの超過利用を有効にしてください。',
  };

  const translator = i18nCore.createDomTranslator(i18nLocales.resolveLocaleBundle);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'manifest.json'), 'utf8'));

  for (const [lang, expected] of Object.entries(expectedTranslations)) {
    translator.setLanguage(lang);
    const actual = translator.t(src);
    assert.equal(actual, expected, `[${lang}] translation mismatch`);
    assert.equal(quotaRetryCore.isQuotaExhaustedText(actual), true, `[${lang}] isQuotaExhaustedText failed`);
    assert.equal(quotaRetryCore.parseResetTargetMs(actual, now), expectedTarget, `[${lang}] parseResetTargetMs failed`);

    // Verify generated locale pack JSON also includes the rule and matches manifest metadata
    const packText = fs.readFileSync(path.join(ROOT, 'locales', `${lang}.json`), 'utf8');
    const pack = JSON.parse(packText);
    assert.equal(pack.rules.length, manifest.locales[lang].ruleCount, `[${lang}] manifest ruleCount mismatch`);
    assert.ok(
      pack.rules.some(([pattern]) => pattern.includes("baseline quota will refresh on")),
      `[${lang}] locale pack JSON missing baseline quota rule`
    );
  }
});

test('5-locale Claude-style resume prompts and Type B labels match specification', () => {
  const expectedPrompts = {
    'zh-CN':
      '刚才任务执行中途触及模型配额上限而暂停，目前配额已恢复。请接着之前中断的进度继续完成剩余工作，不要重复已完成的部分。',
    'zh-TW':
      '剛才任務執行中途觸及模型配額上限而暫停，目前配額已恢復。請接著之前中斷的進度繼續完成剩餘工作，不要重複已完成的部分。',
    yue: '啱啱執行任務中途撞到模型配額上限而暫停咗，而家配額已經恢復。請接住之前中斷嘅進度繼續完成剩餘工作，唔好重複已經做完嘅部分。',
    en: 'The previous task was paused due to a model quota limit. Quota has now reset—please pick up right where you left off without repeating completed work.',
    ja: '先ほどのタスクはモデルのクォータ上限により一時停止されましたが、クォータが回復しました。完了済みの作業は繰り返さず、中断した箇所からそのまま続行してください。',
  };

  for (const [lang, expectedPrompt] of Object.entries(expectedPrompts)) {
    assert.equal(quotaRetryCore.getQuotaResumePrompt(lang), expectedPrompt, `Prompt mismatch for ${lang}`);
    const strings = quotaRetryCore.getQuotaRetryStrings(lang, null, 'continue');
    assert.equal(strings.resumePrompt, expectedPrompt);
    assert.ok(strings.idle.length > 0);
    assert.ok(strings.verifying.length > 0);
    const armed = strings.armed(35_000);
    assert.ok(armed.includes('00:35'), `[${lang}] armed label missing countdown: ${armed}`);
    const backoff = strings.backoff(2, 30_000, 4);
    assert.ok(backoff.includes('2/4') && backoff.includes('00:30'), `[${lang}] backoff label mismatch: ${backoff}`);
  }

  // Exact zh-CN Type B copy assertions
  const zh = quotaRetryCore.getQuotaRetryStrings('zh-CN', null, 'continue');
  assert.equal(zh.idle, '额度恢复后自动继续');
  assert.equal(zh.armed(65_000), '将于 01:05 后自动继续');
  assert.equal(zh.backoff(2, 30_000, 4), '第 2/4 次尝试 · 00:30 后自动继续');
  assert.equal(zh.backoff(4, 300_000, 4), '第 4/4 次尝试 · 05:00 后自动继续');
});

test('pure 3-step backoff state machine transitions through +1m/+5m/+30m, re-anchors on later resetAt, and stops after 3rd attempt', () => {
  assert.deepEqual(Array.from(quotaRetryCore.RETRY_BACKOFF_OFFSETS_MS), [60_000, 300_000, 1_800_000]);

  const resetAt = 1_700_000_060_000;
  let st = quotaRetryCore.armBackoff(resetAt, resetAt - 60_000);
  assert.equal(st.status, 'armed');
  assert.equal(st.attemptIndex, 0);
  assert.equal(st.maxAttempts, 3);
  assert.equal(st.targetAt, resetAt + 60_000);

  // Attempt 1 fires at resetAt + 1m -> verifying until +72s -> fails -> Attempt 2 at resetAt + 5m
  st = quotaRetryCore.markBackoffFired(st, resetAt + 60_000);
  assert.equal(st.status, 'verifying');
  assert.equal(st.verifyUntil, resetAt + 60_000 + quotaRetryCore.VERIFY_WINDOW_MS);

  st = quotaRetryCore.advanceBackoffAfterFailure(st, resetAt + 72_000);
  assert.equal(st.status, 'armed');
  assert.equal(st.attemptIndex, 1);
  assert.equal(st.targetAt, resetAt + 300_000);

  // Attempt 2 fires at resetAt + 5m -> fails -> Attempt 3 at resetAt + 30m
  st = quotaRetryCore.markBackoffFired(st, resetAt + 300_000);
  st = quotaRetryCore.advanceBackoffAfterFailure(st, resetAt + 312_000);
  assert.equal(st.status, 'armed');
  assert.equal(st.attemptIndex, 2);
  assert.equal(st.targetAt, resetAt + 1_800_000);

  // Attempt 3 fires -> fails -> exhausted (never schedules attempt 4)
  st = quotaRetryCore.markBackoffFired(st, resetAt + 1_800_000);
  st = quotaRetryCore.advanceBackoffAfterFailure(st, resetAt + 1_812_000);
  assert.equal(st.status, 'exhausted');
  assert.equal(st.targetAt, 0);

  // Re-anchoring: minor drift (< 30s) does NOT re-anchor; genuinely later resetAt (>= 30s) resets to attempt 1 (newResetAt + 1m)
  let mid = quotaRetryCore.armBackoff(resetAt, resetAt - 60_000);
  mid = quotaRetryCore.markBackoffFired(mid, resetAt + 60_000);
  mid = quotaRetryCore.advanceBackoffAfterFailure(mid, resetAt + 72_000); // attempt 2/3
  const minor = quotaRetryCore.reanchorBackoffIfLater(mid, resetAt + 10_000, resetAt + 73_000);
  assert.equal(minor.reanchored, false);
  assert.equal(minor.state.attemptIndex, 1);

  const laterResetAt = resetAt + 600_000; // +10 minutes
  const reanchored = quotaRetryCore.reanchorBackoffIfLater(mid, laterResetAt, resetAt + 73_000);
  assert.equal(reanchored.reanchored, true);
  assert.equal(reanchored.state.status, 'armed');
  assert.equal(reanchored.state.attemptIndex, 0);
  assert.equal(reanchored.state.resetAt, laterResetAt);
  assert.equal(reanchored.state.targetAt, laterResetAt + 60_000);

  const done = quotaRetryCore.completeBackoff(reanchored.state);
  assert.equal(done.status, 'completed');
  const idle = quotaRetryCore.disarmBackoff(done);
  assert.equal(idle.status, 'idle');
  assert.equal(idle.targetAt, 0);
});

function buildTypeBConversation(env, {
  cascadeId = '11111111-1111-4111-8111-111111111111',
  headerText = '已达到基础模型配额上限',
  bodyText = "Your plan's baseline quota will refresh on 2026/12/3 17:01:00. To continue using this model now, enable AI Credit overages.",
  viewPlansLabel = '查看套餐',
  overagesLabel = '允许超额',
  insideInputBox = false,
} = {}) {
  const view = env.makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': cascadeId } });

  const stepRows = env.makeEl('div', { attrs: { 'data-step-rows': 'true' } });
  const initialErrStep = env.makeEl('div', {
    text: '错误 个人配额已用尽，请升级订阅以提升额度上限。将于 1小时23分钟56秒后重置。 错误 ID：abc-123',
  });
  stepRows.appendChild(initialErrStep);
  view.appendChild(stepRows);

  const card = env.makeEl('div', { className: 'floating-quota-card' });
  const headerRow = env.makeEl('div', { className: 'quota-card-header' });
  const titleEl = env.makeEl('span', { text: headerText });
  const closeBtn = env.makeEl('button', { attrs: { 'aria-label': 'Close' }, text: '×' });
  headerRow.appendChild(titleEl);
  headerRow.appendChild(closeBtn);
  const bodyEl = env.makeEl('p', { text: bodyText });
  const actionRow = env.makeEl('div', { className: 'quota-card-actions' });
  const plansBtn = env.makeEl('button', { text: viewPlansLabel });
  const overagesBtn = env.makeEl('button', { text: overagesLabel });
  actionRow.appendChild(plansBtn);
  actionRow.appendChild(overagesBtn);
  card.appendChild(headerRow);
  card.appendChild(bodyEl);
  card.appendChild(actionRow);

  const inputBox = env.makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
  const composerCard = env.makeEl('div', { className: 'surface-composer-card' });
  const editor = env.makeEl('div', { attrs: { 'data-lexical-editor': 'true', contenteditable: 'true' } });
  const voiceBtn = env.makeEl('button', { attrs: { 'data-testid': 'voice-start-button', 'aria-label': 'Voice input' } });
  const sendBtn = env.makeEl('button', { attrs: { type: 'submit', 'aria-label': 'Send message' }, text: 'Send' });
  // Antigravity hides Send button and shows voice-start-button while editor is empty
  sendBtn.style.display = 'none';
  composerCard.appendChild(editor);
  composerCard.appendChild(voiceBtn);
  composerCard.appendChild(sendBtn);

  if (insideInputBox) {
    inputBox.appendChild(card);
    inputBox.appendChild(composerCard);
    view.appendChild(inputBox);
  } else {
    inputBox.appendChild(composerCard);
    view.appendChild(card);
    view.appendChild(inputBox);
  }
  env.body.appendChild(view);

  return {
    view,
    stepRows,
    card,
    titleEl,
    closeBtn,
    bodyEl,
    actionRow,
    plansBtn,
    overagesBtn,
    inputBox,
    composerCard,
    editor,
    voiceBtn,
    sendBtn,
  };
}

test('Type B detector matches floating quota card (outside or inside agent-input-box above composer) while strictly excluding prose, messages, step rows, code, and composer', () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  const env = createSimulatedRuntimeEnv({ language: 'zh-CN', initialNow: now });
  const dom = buildTypeBConversation(env, { insideInputBox: true });

  // Add false-positive traps inside agent-response, user-message, pre/code, OPT_OUT prose, and composer card
  const makeFakeCard = () => {
    const c = env.makeEl('div', { className: 'fake-card' });
    c.appendChild(env.makeEl('p', { text: "Baseline model quota limit reached. Your plan's baseline quota will refresh on 2026/12/3 17:01:00." }));
    const row = env.makeEl('div');
    row.appendChild(env.makeEl('button', { text: 'View plans' }));
    row.appendChild(env.makeEl('button', { text: 'Enable overages' }));
    c.appendChild(row);
    return c;
  };

  const agentResp = env.makeEl('div', { attrs: { 'data-testid': 'agent-response' } });
  agentResp.appendChild(makeFakeCard());
  const userMsg = env.makeEl('div', { attrs: { 'data-testid': 'user-message' } });
  userMsg.appendChild(makeFakeCard());
  const preBlock = env.makeEl('pre');
  preBlock.appendChild(makeFakeCard());
  const codeBlock = env.makeEl('code');
  codeBlock.appendChild(makeFakeCard());
  const optOutProse = env.makeEl('div', { className: 'planner-response-text' });
  optOutProse.appendChild(makeFakeCard());
  dom.composerCard.appendChild(makeFakeCard());
  dom.view.appendChild(agentResp);
  dom.view.appendChild(userMsg);
  dom.view.appendChild(preBlock);
  dom.view.appendChild(codeBlock);
  dom.view.appendChild(optOutProse);

  const hits = quotaRetryCore.findQuotaLimitCards(dom.view, { nowMs: now });
  assert.equal(hits.length, 1, 'Should detect ONLY the real Type B floating quota card');
  assert.equal(hits[0].card, dom.card);
  assert.equal(hits[0].actionRow, dom.actionRow);
  assert.equal(hits[0].closeBtn, dom.closeBtn);
  assert.equal(hits[0].resetAt, new Date(2026, 11, 3, 17, 1, 0, 0).getTime());
});

test('Type B runtime happy path: mounts bottom-left unchecked, inserts via execCommand (not textContent), waits microtask/rAF for Send swap, and completes on agent-loading', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  const insertedTexts = [];
  let dom;

  const env = createSimulatedRuntimeEnv({
    language: 'zh-CN',
    initialNow: now,
    onExecCommand(cmd, val, activeEl) {
      if (cmd === 'insertText' && activeEl === dom.editor) {
        insertedTexts.push(val);
        // Simulate real Lexical async microtask committing DOM text & swapping voice button -> Send button
        Promise.resolve().then(() => {
          dom.editor.appendChild(env.makeEl('p', { text: val }));
          dom.voiceBtn.style.display = 'none';
          dom.sendBtn.style.display = '';
        });
        return true;
      }
      return false;
    },
  });
  dom = buildTypeBConversation(env);

  let directTextContentMutations = 0;
  const origDesc = Object.getOwnPropertyDescriptor(dom.editor, 'textContent');
  Object.defineProperty(dom.editor, 'textContent', {
    get() { return origDesc.get.call(this); },
    set(v) { directTextContentMutations += 1; origDesc.set.call(this, v); },
    configurable: true,
  });

  env.inject();

  const wraps = env.doc.querySelectorAll('.ag-cs-quota-retry-wrap');
  assert.equal(wraps.length, 1);
  const wrap = wraps[0];
  const chatCard = env.doc.querySelector('.ag-cs-quota-chat-card');
  assert.ok(chatCard, 'Type B must mount standalone Claude in-chat quota card');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry-mode'), 'continue');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
  assert.equal(chatCard.contains(wrap), true, 'Type B checkbox must mount inside in-chat Claude card');
  assert.equal(dom.actionRow.contains(wrap), false, 'Type B checkbox must NOT clutter bottom slim banner actionRow');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动继续');
  const statusEl = chatCard.querySelector('.ag-cs-quota-chat-status');
  assert.equal(statusEl.hasAttribute('hidden'), true);
  assert.equal(env.countActiveIntervals(), 0);

  // Arm checkbox -> 60s + 60s = 120s -> 02:00; checkbox text stays fixed while status line above shows clock + countdown
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动继续');
  assert.equal(statusEl.hasAttribute('hidden'), false);
  assert.equal(statusEl.textContent, '将于 17:02 自动继续 · 剩余 02:00');
  assert.equal(env.countActiveIntervals(), 1);

  // Advance to resetAt + 1m (120s) -> triggers Lexical execCommand('insertText')
  env.advanceMs(120_000);
  assert.equal(insertedTexts.length, 1);
  assert.equal(insertedTexts[0], quotaRetryCore.getQuotaResumePrompt('zh-CN'));
  assert.equal(directTextContentMutations, 0, 'Must NEVER mutate editor.textContent directly');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');
  assert.equal(dom.sendBtn.clicks, 0, 'Send must wait for microtask/rAF commit');

  // Flush microtask + rAF -> Send button is now visible and clicked once
  await Promise.resolve();
  await Promise.resolve();
  env.advanceMs(50);
  assert.equal(dom.sendBtn.clicks, 1);

  // Host dismisses floating quota card and enters streaming/loading state:
  // must stay in verifying during the 0-4500ms transient loading guard, then complete cleanly once >= 4500ms.
  dom.card.remove();
  const loadingEl = env.makeEl('div', { attrs: { 'data-testid': 'agent-loading' }, text: 'Working...' });
  dom.view.appendChild(loadingEl);
  env.advanceMs(1200);
  assert.equal(env.countActiveIntervals(), 1, 'Transient agent-loading at 1.2s must stay verifying');

  env.advanceMs(4000);
  assert.equal(env.countActiveIntervals(), 0);
  assert.equal(dom.sendBtn.clicks, 1);

  // Advancing further NEVER re-fires
  env.advanceMs(600_000);
  assert.equal(dom.sendBtn.clicks, 1);
  env.remove();
});

test('Type B runtime 3-step backoff ladder (+1m, +5m, +30m) stops cleanly after 3rd attempt and re-anchors on later resetAt', async () => {
  // Part A: Full 3-step backoff ladder when quota card keeps staying visible
  {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    let dom;
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      onExecCommand(cmd, val, activeEl) {
        if (cmd === 'insertText' && activeEl === dom.editor) {
          Promise.resolve().then(() => {
            dom.editor.children = [];
            dom.editor.appendChild(env.makeEl('p', { text: val }));
            dom.sendBtn.style.display = '';
          });
          return true;
        }
        return false;
      },
    });
    dom = buildTypeBConversation(env);
    // Simulate host clearing editor when Send is clicked
    dom.sendBtn.addEventListener('click', () => {
      dom.editor.children = [];
      dom.sendBtn.style.display = 'none';
    });

    env.inject();
    const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
    const input = wrap.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    const fireAndFlush = async (advanceBeforeFireMs) => {
      env.advanceMs(advanceBeforeFireMs);
      await Promise.resolve();
      await Promise.resolve();
      env.advanceMs(50);
    };

    // Attempt 1 at resetAt + 1m (T = 120s)
    await fireAndFlush(120_000);
    assert.equal(dom.sendBtn.clicks, 1);
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

    // Verification window expires (12s) while card is still visible -> arms Attempt 2/3 at resetAt + 5m
    const chatStatus = env.doc.querySelector('.ag-cs-quota-chat-status');
    env.advanceMs(12_500);
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
    assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动继续');
    assert.ok(chatStatus.textContent.startsWith('第 2/3 次尝试 · '));

    // Attempt 2 fires at resetAt + 5m (remaining ~227.5s)
    await fireAndFlush(228_000);
    assert.equal(dom.sendBtn.clicks, 2);

    // Verification window expires -> arms Attempt 3/3 at resetAt + 30m
    env.advanceMs(12_500);
    assert.ok(chatStatus.textContent.startsWith('第 3/3 次尝试 · '));

    // Attempt 3 fires at resetAt + 30m (remaining ~1487.5s)
    await fireAndFlush(1_488_000);
    assert.equal(dom.sendBtn.clicks, 3);

    // Verification window expires -> stops cleanly after 3rd attempt
    env.advanceMs(12_500);
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);

    // Advancing another 30 minutes NEVER fires a 4th time
    env.advanceMs(1_800_000);
    assert.equal(dom.sendBtn.clicks, 3);
    env.remove();
  }

  // Part B: Re-anchoring when server returns a genuinely later resetAt
  {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    let dom;
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      onExecCommand(cmd, val, activeEl) {
        if (cmd === 'insertText' && activeEl === dom.editor) {
          Promise.resolve().then(() => {
            dom.editor.appendChild(env.makeEl('p', { text: val }));
            dom.sendBtn.style.display = '';
          });
          return true;
        }
        return false;
      },
    });
    dom = buildTypeBConversation(env);
    dom.sendBtn.addEventListener('click', () => {
      dom.editor.children = [];
      dom.sendBtn.style.display = 'none';
    });

    env.inject();
    const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
    const input = wrap.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    // Attempt 1 fires at 17:02:00 (resetAt 17:01:00 + 1m)
    env.advanceMs(120_000);
    await Promise.resolve();
    await Promise.resolve();
    env.advanceMs(50);
    assert.equal(dom.sendBtn.clicks, 1);

    // Server updates card to a genuinely later resetAt (17:11:00 = +10m later)
    dom.bodyEl.textContent =
      "Your plan's baseline quota will refresh on 2026/12/3 17:11:00. To continue using this model now, enable AI Credit overages.";
    env.advanceMs(1200);

    // Must re-anchor to attempt 1/3 for 17:12:00 instead of firing at 17:06:00
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
    assert.ok(env.doc.querySelector('.ag-cs-quota-chat-status').textContent.startsWith('将于 17:12 '));
    env.advanceMs(300_000);
    assert.equal(dom.sendBtn.clicks, 1, 'Must NOT hammer at +5m after re-anchoring to +10m');
    env.remove();
  }
});

test('Type B cancellation guards: non-empty draft, IME composition, close button click, uncheck, manual send, conversation switch, and hot disable', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();

  // Guard 1: Non-empty user draft at fire time -> disarms without clobbering draft
  {
    const env = createSimulatedRuntimeEnv({
      language: 'en',
      initialNow: now,
      onExecCommand: () => { throw new Error('Must never insert over user draft'); },
    });
    const dom = buildTypeBConversation(env);
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.editor.appendChild(env.makeEl('p', { text: 'My unfinished draft' }));
    env.advanceMs(121_000);
    assert.equal(dom.editor.textContent.trim(), 'My unfinished draft');
    assert.equal(dom.sendBtn.clicks, 0);
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.remove();
  }

  // Guard 2: Active IME composition at fire time -> disarms safely
  {
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      onExecCommand: () => { throw new Error('Must never insert during IME composition'); },
    });
    const dom = buildTypeBConversation(env);
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    dom.editor.dispatchEvent({ type: 'compositionstart' });
    env.advanceMs(121_000);
    assert.equal(dom.sendBtn.clicks, 0);
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.remove();
  }

  // Guard 3: Clicking card's × close button cancels immediately
  {
    const env = createSimulatedRuntimeEnv({ language: 'zh-CN', initialNow: now });
    const dom = buildTypeBConversation(env);
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);

    dom.closeBtn.click();
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.advanceMs(70_000);
    assert.equal(dom.sendBtn.clicks, 0);
    env.remove();
  }

  // Guard 4: Unchecking checkbox, conversation switch, and hot cfg.quotaAutoRetry=false disable
  {
    const env = createSimulatedRuntimeEnv({
      language: 'en',
      initialNow: now,
      cascadeId: '11111111-1111-4111-8111-111111111111',
    });
    const dom = buildTypeBConversation(env, { cascadeId: '11111111-1111-4111-8111-111111111111' });
    env.inject();
    const input = env.doc.querySelector('.ag-cs-quota-retry-input');

    // Uncheck
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);
    input.checked = false;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 0);

    // Re-arm then switch conversation
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);
    env.setStoreCascadeId('22222222-2222-4222-8222-222222222222');
    env.advanceMs(1200);
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);

    // Hot disable cfg.quotaAutoRetry=false removes widget cleanly
    env.sandbox.window.__agClaudeStudio.refreshConfig({ quotaAutoRetry: false });
    env.advanceMs(60);
    assert.equal(env.doc.querySelectorAll('.ag-cs-quota-retry-wrap').length, 0);
    assert.equal(env.countActiveIntervals(), 0);
    env.remove();
  }
});

// ── 7. XHigh Audit Regressions: Verification Guard, Detached Card Race, UTC, Cantonese & Close ──

test('P0: transient agent-loading + sr-only agent-response at 100ms stays verifying and advances to Attempt 2/4 (+30s) when RESOURCE_EXHAUSTED arrives at 800ms', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  let dom;
  const env = createSimulatedRuntimeEnv({
    language: 'zh-CN',
    initialNow: now,
    onExecCommand(cmd, val, activeEl) {
      if (cmd === 'insertText' && activeEl === dom.editor) {
        Promise.resolve().then(() => {
          dom.editor.children = [];
          dom.editor.appendChild(env.makeEl('p', { text: val }));
          dom.voiceBtn.style.display = 'none';
          dom.sendBtn.style.display = '';
        });
        return true;
      }
      return false;
    },
  });
  dom = buildTypeBConversation(env);
  dom.sendBtn.setAttribute('data-testid', 'send-button');
  dom.sendBtn.addEventListener('click', () => {
    dom.editor.children = [];
    dom.sendBtn.style.display = 'none';
    dom.voiceBtn.style.display = '';
  });

  env.inject();
  const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Fire Attempt 1 at resetAt + 1m (T = 120s)
  env.advanceMs(120_000);
  await Promise.resolve();
  await Promise.resolve();
  env.advanceMs(50);
  assert.equal(dom.sendBtn.clicks, 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

  // At +100ms, Antigravity immediately mounts agent-loading and a new agent-response with sr-only working heading + timer
  env.advanceMs(50);
  const loadingEl = env.makeEl('div', { attrs: { 'data-testid': 'agent-loading' } });
  const pendingResp = env.makeEl('div', { attrs: { 'data-testid': 'agent-response' } });
  const srOnly = env.makeEl('h6', { className: 'sr-only', text: '智能体正在工作' });
  const workedFor = env.makeEl('div', { attrs: { 'data-testid': 'worked-for-collapsible' }, text: 'Worked for 1s' });
  pendingResp.appendChild(srOnly);
  pendingResp.appendChild(workedFor);
  dom.view.appendChild(loadingEl);
  dom.view.appendChild(pendingResp);

  // Trigger sync & tick at ~700ms: MUST remain verifying (never prematurely disarmed!)
  env.triggerSync();
  env.advanceMs(600);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');
  assert.equal(env.countActiveIntervals(), 1);

  // At ~800ms, server returns RESOURCE_EXHAUSTED as a new quota error step
  const nextErrStep = env.makeEl('div', {
    text: '错误 个人配额已用尽，请升级订阅以提升额度上限。',
  });
  dom.stepRows.appendChild(nextErrStep);
  env.advanceMs(1000);

  // Must advance cleanly to Attempt 2/3 (+5m from resetAt)
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(input.checked, true);
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动继续');
  const statusEl = env.doc.querySelector('.ag-cs-quota-chat-status');
  assert.ok(
    statusEl && statusEl.textContent.startsWith('第 2/3 次尝试 · '),
    `Expected Attempt 2/3 status, got: ${statusEl?.textContent}`
  );
  assert.equal(env.countActiveIntervals(), 1);
  env.remove();
});

test('P0: sustained input-cancel-button with dismissed card and no error step completes only after 4500ms', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  let dom;
  const env = createSimulatedRuntimeEnv({
    language: 'zh-CN',
    initialNow: now,
    onExecCommand(cmd, val, activeEl) {
      if (cmd === 'insertText' && activeEl === dom.editor) {
        Promise.resolve().then(() => {
          dom.editor.appendChild(env.makeEl('p', { text: val }));
          dom.sendBtn.style.display = '';
        });
        return true;
      }
      return false;
    },
  });
  dom = buildTypeBConversation(env);
  env.inject();

  const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Fire Attempt 1 at T = 120s
  env.advanceMs(120_000);
  await Promise.resolve();
  await Promise.resolve();
  env.advanceMs(50);
  assert.equal(dom.sendBtn.clicks, 1);

  // Card disappears and host renders real [data-testid="input-cancel-button"]
  dom.card.remove();
  const cancelBtn = env.makeEl('button', { attrs: { 'data-testid': 'input-cancel-button', 'aria-label': 'Cancel' } });
  dom.composerCard.appendChild(cancelBtn);

  // At +3500ms (< 4500ms): MUST still be verifying
  env.advanceMs(3500);
  assert.equal(env.countActiveIntervals(), 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

  // Once >= 4500ms elapsed with dismissed card and no error step: completes & disarms cleanly
  env.advanceMs(1500);
  assert.equal(env.countActiveIntervals(), 0);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
  assert.equal(dom.sendBtn.clicks, 1);

  env.advanceMs(600_000);
  assert.equal(dom.sendBtn.clicks, 1);
  env.remove();
});

test('P0: real substantive output (thinking-collapsible-trigger or non-error .select-text) completes immediately before 4500ms', async () => {
  for (const kind of ['thinking', 'select-text']) {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    let dom;
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      onExecCommand(cmd, val, activeEl) {
        if (cmd === 'insertText' && activeEl === dom.editor) {
          Promise.resolve().then(() => {
            dom.editor.appendChild(env.makeEl('p', { text: val }));
            dom.sendBtn.style.display = '';
          });
          return true;
        }
        return false;
      },
    });
    dom = buildTypeBConversation(env);
    env.inject();

    const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
    const input = wrap.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    await Promise.resolve();
    await Promise.resolve();
    env.advanceMs(50);
    assert.equal(dom.sendBtn.clicks, 1);

    // Mount new agent-response with substantive output at +200ms (well under 4500ms)
    const resp = env.makeEl('div', { attrs: { 'data-testid': 'agent-response' } });
    resp.appendChild(env.makeEl('h6', { className: 'sr-only', text: '智能体正在工作' }));
    if (kind === 'thinking') {
      resp.appendChild(env.makeEl('button', { attrs: { 'data-testid': 'thinking-collapsible-trigger' }, text: 'Thought for 1s' }));
    } else {
      resp.appendChild(env.makeEl('div', { className: 'text-base leading-relaxed select-text', text: '好的，我继续完成剩余修改。' }));
    }
    dom.view.appendChild(resp);

    // Trigger immediate evaluation at ~250ms -> must complete immediately
    env.advanceMs(200);
    env.triggerSync();
    assert.equal(env.countActiveIntervals(), 0, `[${kind}] should complete immediately on real output`);
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
    assert.equal(input.checked, false);
    env.remove();
  }
});

test('P1: detached old card + error step arriving before replacement card preserves Attempt 2/3 and adopts replacement card seamlessly', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  let dom;
  const env = createSimulatedRuntimeEnv({
    language: 'zh-CN',
    initialNow: now,
    onExecCommand(cmd, val, activeEl) {
      if (cmd === 'insertText' && activeEl === dom.editor) {
        Promise.resolve().then(() => {
          dom.editor.children = [];
          dom.editor.appendChild(env.makeEl('p', { text: val }));
          dom.sendBtn.style.display = '';
        });
        return true;
      }
      return false;
    },
  });
  dom = buildTypeBConversation(env);
  dom.sendBtn.addEventListener('click', () => {
    dom.editor.children = [];
    dom.sendBtn.style.display = 'none';
  });

  env.inject();
  const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Fire Attempt 1 at T = 120s
  env.advanceMs(120_000);
  await Promise.resolve();
  await Promise.resolve();
  env.advanceMs(50);
  assert.equal(dom.sendBtn.clicks, 1);

  // Race: old card unmounts AND new quota error step arrives BEFORE replacement card renders
  dom.card.remove();
  const nextErrStep = env.makeEl('div', {
    text: '错误 个人配额已用尽，请升级订阅以提升额度上限。',
  });
  dom.stepRows.appendChild(nextErrStep);

  // Tick evaluates failure while detached -> transitions to armed Attempt 2/3 with awaitingCardUntil grace
  env.advanceMs(1000);
  // Sync runs while replacement card still hasn't mounted -> MUST NOT discard entry!
  env.triggerSync();
  assert.equal(env.countActiveIntervals(), 1, 'Detached armed entry within grace window must survive sync');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动继续');
  const statusEl = env.doc.querySelector('.ag-cs-quota-chat-status');
  assert.ok(statusEl && statusEl.textContent.startsWith('第 2/3 次尝试 · '));

  // One frame later, replacement floating card mounts with fresh DOM nodes
  const newCard = env.makeEl('div', { className: 'floating-quota-card' });
  const newHeader = env.makeEl('div', { className: 'quota-card-header' });
  newHeader.appendChild(env.makeEl('span', { text: '已达到基础模型配额上限' }));
  newHeader.appendChild(env.makeEl('button', { attrs: { 'aria-label': 'Close banner' }, text: '×' }));
  const newBody = env.makeEl('p', {
    text: "Your plan's baseline quota will refresh on 2026/12/3 17:01:00. To continue using this model now, enable AI Credit overages.",
  });
  const newActionRow = env.makeEl('div', { className: 'quota-card-actions' });
  newActionRow.appendChild(env.makeEl('button', { text: '查看套餐' }));
  newActionRow.appendChild(env.makeEl('button', { text: '允许超额' }));
  newCard.appendChild(newHeader);
  newCard.appendChild(newBody);
  newCard.appendChild(newActionRow);
  dom.view.appendChild(newCard);

  env.triggerSync();

  // Replacement card must seamlessly adopt the existing in-chat card & keep Attempt 2/3 (no duplicate widget, no reset to idle)
  assert.equal(env.doc.querySelectorAll('.ag-cs-quota-retry-wrap').length, 1);
  assert.equal(env.doc.querySelectorAll('.ag-cs-quota-chat-card').length, 1);
  assert.equal(newActionRow.querySelector('.ag-cs-quota-retry-wrap'), null);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(input.checked, true);
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动继续');
  assert.ok(env.doc.querySelector('.ag-cs-quota-chat-status').textContent.startsWith('第 2/3 次尝试 · '));

  // Advance to Attempt 2 (+5m from resetAt, ~239s remaining) -> fires second attempt cleanly!
  env.advanceMs(240_000);
  await Promise.resolve();
  await Promise.resolve();
  env.advanceMs(50);
  assert.equal(dom.sendBtn.clicks, 2);
  env.remove();
});

test('P1: ISO timestamps with explicit timezone validate in UTC (DST spring-forward gap accepted, invalid calendar date rejected)', () => {
  // 2026-03-08T02:30:00Z falls inside US DST spring-forward local gap (02:00->03:00 in America/New_York & America/Los_Angeles)
  const dstNow = Date.parse('2026-03-08T02:00:00Z');
  const dstExpected = Date.parse('2026-03-08T02:30:00Z');
  assert.equal(
    quotaRetryCore.parseAbsoluteTimestampMs('Quota refreshes at 2026-03-08T02:30:00Z.', dstNow),
    dstExpected
  );
  assert.equal(
    quotaRetryCore.parseResetTargetMs('Your quota will refresh on 2026-03-08T02:30:00+00:00.', dstNow),
    dstExpected
  );

  // Invalid calendar dates like Feb 30 must still be rejected in UTC
  const febNow = Date.parse('2026-02-28T10:00:00Z');
  assert.equal(quotaRetryCore.parseAbsoluteTimestampMs('2026-02-30T10:00:00Z', febNow), null);
  assert.equal(quotaRetryCore.parseResetTargetMs('2026-02-30T10:00:00Z', febNow), null);
});

test('P2: Cantonese 發送 click cancels armed retry, Close banner/Dismiss notification match close button, and blurred execCommand falls back to beforeinput once', async () => {
  // 1. QUOTA_CLOSE_BUTTON_RE relaxation
  const env0 = createSimulatedRuntimeEnv({ language: 'yue' });
  const closeBannerBtn = env0.makeEl('button', { attrs: { 'aria-label': 'Close banner' } });
  const dismissNotifBtn = env0.makeEl('button', { attrs: { 'aria-label': 'Dismiss notification' } });
  const falsePositiveBtn = env0.makeEl('button', { attrs: { 'aria-label': 'Closed issues' } });
  const xmlBtn = env0.makeEl('button', { text: 'xml' });
  assert.equal(quotaRetryCore.isQuotaCardCloseButton(closeBannerBtn), true);
  assert.equal(quotaRetryCore.isQuotaCardCloseButton(dismissNotifBtn), true);
  assert.equal(quotaRetryCore.isQuotaCardCloseButton(falsePositiveBtn), false);
  assert.equal(quotaRetryCore.isQuotaCardCloseButton(xmlBtn), false);

  // 2. Cantonese 發送 manual click cancels armed quota continue
  {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    const env = createSimulatedRuntimeEnv({ language: 'yue', initialNow: now });
    const dom = buildTypeBConversation(env);
    // Replace Send button attributes with Cantonese 發送 (no type="submit" or English send)
    dom.sendBtn.removeAttribute('type');
    dom.sendBtn.setAttribute('aria-label', '發送訊息');
    dom.sendBtn.textContent = '發送';
    dom.sendBtn.style.display = '';
    env.inject();

    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });
    assert.equal(env.countActiveIntervals(), 1);

    dom.sendBtn.click();
    assert.equal(input.checked, false);
    assert.equal(env.countActiveIntervals(), 0);
    env.remove();
  }

  // 3. Blurred window where execCommand returns true silently -> falls back to InputEvent('beforeinput') once without double insert
  {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    const beforeInputPayloads = [];
    let dom;
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      hasFocus: false,
      onExecCommand(cmd) {
        // Simulate Chromium blurred window returning true without touching editor or firing beforeinput
        return cmd === 'insertText';
      },
    });
    dom = buildTypeBConversation(env);
    dom.editor.addEventListener('beforeinput', (ev) => {
      if (ev.inputType === 'insertText' && ev.data) {
        beforeInputPayloads.push(ev.data);
        ev.preventDefault();
        Promise.resolve().then(() => {
          dom.editor.appendChild(env.makeEl('p', { text: ev.data }));
          dom.voiceBtn.style.display = 'none';
          dom.sendBtn.style.display = '';
        });
      }
    });
    env.inject();

    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    await Promise.resolve();
    await Promise.resolve();
    env.advanceMs(50);

    assert.equal(beforeInputPayloads.length, 1, 'Should fall back to beforeinput exactly once');
    assert.equal(beforeInputPayloads[0], quotaRetryCore.getQuotaResumePrompt('zh-CN'));
    assert.equal(dom.sendBtn.clicks, 1);
    env.remove();
  }
});

test('Type A native Retry banner runs the same 3-step backoff ladder (+1m, +5m, +30m) and stops cleanly after 3rd attempt', () => {
  const env = createSimulatedRuntimeEnv({ language: 'zh-CN' });
  const dom = buildConversationWithQuotaBanner(env, {
    bannerText: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1m.',
  });
  env.inject();

  const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
  const statusEl = env.doc.querySelector('.ag-cs-quota-chat-status');
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Attempt 1 fires at resetAt + 1m (120s)
  env.advanceMs(120_000);
  assert.equal(dom.retryBtn.clicks, 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

  // Still visible after 12s verify window -> arms Attempt 2/3 at resetAt + 5m
  env.advanceMs(12_500);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(wrap.querySelector('.ag-cs-quota-retry-text').textContent, '额度恢复后自动重试');
  assert.ok(statusEl.textContent.startsWith('第 2/3 次尝试 · '));

  // Attempt 2 fires at resetAt + 5m (~227.5s remaining)
  env.advanceMs(228_000);
  assert.equal(dom.retryBtn.clicks, 2);

  // Still visible after 12s verify window -> arms Attempt 3/3 at resetAt + 30m
  env.advanceMs(12_500);
  assert.ok(statusEl.textContent.startsWith('第 3/3 次尝试 · '));

  // Attempt 3 fires at resetAt + 30m (~1487.5s remaining)
  env.advanceMs(1_488_000);
  assert.equal(dom.retryBtn.clicks, 3);

  // Still visible after 12s verify window -> stops cleanly after 3rd attempt
  env.advanceMs(12_500);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
  assert.equal(input.checked, false);
  assert.equal(env.countActiveIntervals(), 0);

  // Never fires a 4th time
  env.advanceMs(1_800_000);
  assert.equal(dom.retryBtn.clicks, 3);
  env.remove();
});
