import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const cdp = require('../src/cdp');
const i18nLocales = require('../src/i18n-locales');

function createPassiveQuotaSandbox({
  cascadeId = '99999999-9999-4999-8999-999999999999',
  modelLabel = 'Gemini 4 Neon (High)',
  initialStoreState,
  onManualQuotaFetch,
}) {
  const timers = new Set();
  const intervals = new Map();
  let nextIntervalId = 1;
  const storeSubscribers = new Set();
  let currentStoreState = initialStoreState;
  let fakeNow = 1_796_200_000_000;

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(fakeNow);
      else super(...args);
    }
    static now() {
      return fakeNow;
    }
  }

  function matchesSelector(el, sel) {
    return sel.split(',').some((raw) => {
      const part = raw.trim();
      if (!part) return false;
      const tokens = part.split(/\s+/);
      const last = tokens[tokens.length - 1];
      if (!matchSimple(el, last)) return false;
      if (tokens.length === 1) return true;
      let p = el.parentElement;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (p && !matchSimple(p, tokens[i])) p = p.parentElement;
        if (!p) return false;
        p = p.parentElement;
      }
      return true;
    });
  }

  function matchSimple(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    let rest = sel.replace(/^:scope\s*>\s*/, '');
    const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const re = /(#[^.#[\]]+|\.[^.#[\]]+|\[\s*([^=\]]+)(?:="([^"]*)")?\s*\])/g;
    let m;
    while ((m = re.exec(rest))) {
      const tok = m[1];
      if (tok.startsWith('#')) {
        if (el.id !== tok.slice(1).replace(/\\\./g, '.')) return false;
      } else if (tok.startsWith('.')) {
        if (!el.classList.contains(tok.slice(1))) return false;
      } else if (tok.startsWith('[')) {
        const attr = m[2].trim();
        const val = m[3];
        if (!el.hasAttribute(attr)) return false;
        if (val !== undefined && el.getAttribute(attr) !== val) return false;
      }
    }
    return true;
  }

  function makeEl(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const listeners = new Map();
    const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
    let _text = opts.text || '';
    let _innerHtml = '';
    const styleStore = {};

    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      id: opts.id || '',
      children: [],
      get childNodes() { return this.children; },
      parentElement: null,
      get parentNode() { return this.parentElement; },
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === html) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      style: new Proxy(styleStore, {
        set(t, k, v) { t[k] = String(v); return true; },
        get(t, k) {
          if (k === 'setProperty') return (p, v) => { t[p] = String(v); };
          if (k === 'removeProperty') return (p) => { delete t[p]; };
          if (k === 'getPropertyValue') return (p) => t[p] || '';
          return t[k] || '';
        },
      }),
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      get className() { return Array.from(classes).join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k === 'class') return this.className || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      setAttribute(k, v) {
        if (k === 'id') this.id = String(v);
        else if (k === 'class') this.className = String(v);
        else attrs.set(k, String(v));
      },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) {
        if (k === 'id') return Boolean(this.id);
        if (k === 'class') return classes.size > 0;
        return attrs.has(k);
      },
      get textContent() {
        return this.children.length ? this.children.map((c) => c.textContent).join('') : _text;
      },
      set textContent(v) { _text = String(v ?? ''); _innerHtml = _text; this.children = []; },
      get innerHTML() { return _innerHtml || this.textContent; },
      set innerHTML(v) {
        _innerHtml = String(v ?? '');
        _text = _innerHtml.replace(/<[^>]+>/g, '');
        this.children = [];
        const tagRe = /<(button|div|span|svg|circle|em|strong|small)([^>]*)>([\s\S]*?)<\/\1>/gi;
        let m;
        while ((m = tagRe.exec(_innerHtml))) {
          const child = makeEl(m[1]);
          const attrStr = m[2] || '';
          const aRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
          let am;
          while ((am = aRe.exec(attrStr))) child.setAttribute(am[1], am[2]);
          const inner = m[3] || '';
          if (/<[a-zA-Z]/.test(inner)) child.innerHTML = inner;
          else child.textContent = inner;
          this.appendChild(child);
        }
      },
      appendChild(c) {
        if (c.parentElement) {
          const i = c.parentElement.children.indexOf(c);
          if (i >= 0) c.parentElement.children.splice(i, 1);
        }
        c.parentElement = this;
        this.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (c.parentElement) {
          const i = c.parentElement.children.indexOf(c);
          if (i >= 0) c.parentElement.children.splice(i, 1);
        }
        c.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, c);
        else this.children.push(c);
        return c;
      },
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      remove() {
        if (!this.parentElement) return;
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
        this.parentElement = null;
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      matches(sel) { return matchesSelector(this, sel); },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      querySelector(sel) {
        for (const c of this.children) {
          if (matchesSelector(c, sel)) return c;
          const deep = c.querySelector(sel);
          if (deep) return deep;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (matchesSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      removeEventListener(ev, fn) {
        const a = listeners.get(ev);
        if (a) {
          const i = a.indexOf(fn);
          if (i >= 0) a.splice(i, 1);
        }
      },
      dispatch(evName, extra = {}) {
        const ev = { type: evName, target: this, stopPropagation() {}, preventDefault() {}, ...extra };
        for (const fn of [...(listeners.get(evName) || [])]) fn(ev);
      },
      getBoundingClientRect: () => ({ left: 600, top: 680, right: 640, bottom: 704, width: 40, height: 24 }),
    };
    return el;
  }

  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body', { className: 'theme-dark' });
  html.append(head, body);

  const convView = makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': cascadeId } });
  const inputBox = makeEl('div', { id: 'antigravity.agentSidePanelInputBox', attrs: { 'data-testid': 'agent-input-box' } });
  const card = makeEl('div', { className: 'surface-composer-card' });
  const editor = makeEl('div', { attrs: { contenteditable: 'true', 'data-lexical-editor': 'true' } });
  const footer = makeEl('div', { className: 'agy-composer-footer' });
  const modelBtn = makeEl('button', {
    attrs: { 'data-testid': 'model-selector-trigger', 'aria-label': `Select model, current: ${modelLabel}` },
    text: modelLabel,
  });
  footer.appendChild(modelBtn);
  card.append(editor, footer);
  inputBox.appendChild(card);
  convView.appendChild(inputBox);
  body.appendChild(convView);

  const mockTraj = {
    trajectory: {
      steps: [
        { status: 3, step: { case: 'userInput', value: { query: 'Check quota passively' } } },
        { status: 3, step: { case: 'plannerResponse', value: { response: 'Done' } } },
      ],
      generatorMetadata: [
        {
          metadata: {
            value: {
              modelDisplayName: modelLabel,
              usage: { inputTokens: '4000', cacheReadTokens: '20000', outputTokens: '500' },
              chatStartMetadata: {
                contextWindowMetadata: { estimatedTokensUsed: 24500, maxContextTokens: 256000 },
              },
            },
          },
        },
      ],
    },
  };

  let quotaRpcCalls = 0;
  const store = {
    getState: () => currentStoreState,
    subscribe: (fn) => {
      storeSubscribers.add(fn);
      return () => storeSubscribers.delete(fn);
    },
  };

  inputBox.__reactFiber$test = {
    memoizedProps: {
      cascadeId,
      store,
    },
    dependencies: {
      firstContext: {
        memoizedValue: {
          async getCascadeTrajectory() {
            return mockTraj;
          },
          async retrieveUserQuotaSummary(req) {
            quotaRpcCalls += 1;
            if (typeof onManualQuotaFetch === 'function') {
              return onManualQuotaFetch(req, quotaRpcCalls);
            }
            return {
              groups: [
                {
                  displayName: 'Gemini',
                  buckets: [{ bucketId: 'b5h', window: '5h', remaining: { case: 'remainingFraction', value: 0.77 } }],
                },
              ],
            };
          },
        },
      },
    },
    return: null,
  };

  const doc = {
    documentElement: html,
    head,
    body,
    hidden: false,
    readyState: 'complete',
    visibilityState: 'visible',
    createElement: (t) => makeEl(t),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    document: doc,
    electronNative: {},
    location: { pathname: `/c/${cascadeId}` },
    navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => { const id = setTimeout(() => fn(fakeNow), 2); timers.add(id); return id; },
    cancelAnimationFrame: (id) => { timers.delete(id); clearTimeout(id); },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms) => {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id);
    },
    performance: { now: () => fakeNow },
    Math,
    Date: FakeDate,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Uint8Array,
    Float32Array,
    Intl,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  return {
    sandbox,
    body,
    card,
    footer,
    modelBtn,
    getQuotaRpcCalls: () => quotaRpcCalls,
    getIntervals: () => intervals,
    getActiveTimersCount: () => timers.size,
    getStoreSubscribersCount: () => storeSubscribers.size,
    advanceTimeMs(deltaMs) {
      fakeNow += deltaMs;
    },
    fireAllIntervals() {
      for (const entry of intervals.values()) entry.fn();
    },
    setStoreState(nextState) {
      currentStoreState = nextState;
      for (const fn of [...storeSubscribers]) fn();
    },
    cleanup() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

test('passive quota reads live v2.37.0 modelQuotaApi.queries and userStatus with zero automatic 25s polling', async () => {
  const futureSec = BigInt(1_796_205_377);
  const env = createPassiveQuotaSandbox({
    initialStoreState: {
      cascadeTrajectorySummaries: {
        '99999999-9999-4999-8999-999999999999': { stepCount: 2, lastModifiedTime: '2026-12-02T10:00:00Z' },
      },
      modelQuotaApi: { queries: {} },
      userStatus: {
        cascadeModelConfigData: {
          clientModelConfigs: [
            {
              label: 'Gemini 4 Neon (High)',
              modelId: 'gemini-4-neon-high',
              disabled: false,
              quotaInfo: { remainingFraction: 0.8808, resetTime: { seconds: futureSec, nanos: 0 } },
            },
          ],
        },
      },
      credits: { useAICredits: false, availableCredits: 0, minimumCreditAmountForUsage: 50 },
    },
  });

  try {
    const res = vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        mascot: 'off',
        usageStatsEnabled: true,
        inlineStats: true,
        ringMode: 'quota',
        hudBottomBar: true,
      }),
      env.sandbox,
    );
    assert.equal(res?.status, 'ok');
    await new Promise((r) => setTimeout(r, 80));

    // 1. Cold modelQuotaApi.queries ({}) passively reads userStatus.clientModelConfigs (88%) with ZERO RPC calls
    assert.equal(env.getQuotaRpcCalls(), 0, 'Initial mount must not call retrieveUserQuotaSummary');
    const ringBtn = env.footer.querySelector('.ag-cs-context-ring');
    const botBar = env.card.querySelector('.ag-cs-hud-bottom-bar');
    assert.equal(ringBtn?.getAttribute('data-ring-mode'), 'quota');
    assert.equal(ringBtn?.querySelector('span')?.textContent, '88%');
    assert.ok(botBar?.innerHTML.includes('88%'), `Expected bottom HUD bar to show 88%, got ${botBar?.innerHTML}`);
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'userStatus');

    // 2. Zero 25s automatic polling: advance clock well past 25s / 120s / 300s, fire pollTimer, open popover & periodic selector
    for (const stepMs of [30_000, 90_000, 200_000]) {
      env.advanceTimeMs(stepMs);
      env.fireAllIntervals();
      await new Promise((r) => setTimeout(r, 30));
    }
    ringBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    let pop = env.body.querySelector('.ag-cs-ctx-popover');
    assert.ok(pop, 'Expected context popover to open');
    assert.equal(pop.querySelector('.is-active')?.getAttribute('data-ctx-tab'), 'quotas');
    assert.ok(pop.innerHTML.includes('本地缓存'), 'Expected Local cache indicator in quotas tab');

    env.sandbox.window.__agClaudeStudio.refreshConfig({
      ...cdp.DEFAULT_CONFIG,
      language: 'zh-CN',
      mascot: 'off',
      usageStatsEnabled: true,
      inlineStats: true,
      ringMode: 'quota-used',
      hudBottomBar: true,
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(ringBtn?.querySelector('span')?.textContent, '12%');
    assert.equal(env.getQuotaRpcCalls(), 0, 'Advancing time >300s, polling ticks, config refresh, and opening quotas tab must make 0 RPC calls');

    // 3. When host natively populates store.modelQuotaApi.queries (`all` key), UI passively updates with 0 RPC calls
    env.setStoreState({
      cascadeTrajectorySummaries: {
        '99999999-9999-4999-8999-999999999999': { stepCount: 2, lastModifiedTime: '2026-12-02T10:05:00Z' },
      },
      modelQuotaApi: {
        queries: {
          all: {
            status: 'fulfilled',
            endpointName: 'getModelQuota',
            startedTimeStamp: 1_796_200_320_000,
            fulfilledTimeStamp: 1_796_200_320_250,
            data: {
              groups: [
                {
                  displayName: 'Gemini',
                  buckets: [
                    {
                      bucketId: 'b5h',
                      window: '5h',
                      disabled: false,
                      remaining: { case: 'remainingFraction', value: 0.64 },
                      resetTime: { seconds: futureSec, nanos: 0 },
                    },
                  ],
                },
              ],
              isInitialized: true,
            },
          },
        },
      },
      userStatus: {
        cascadeModelConfigData: {
          clientModelConfigs: [
            {
              label: 'Gemini 4 Neon (High)',
              modelId: 'gemini-4-neon-high',
              disabled: false,
              quotaInfo: { remainingFraction: 0.8808, resetTime: { seconds: futureSec, nanos: 0 } },
            },
          ],
        },
      },
    });
    await new Promise((r) => setTimeout(r, 220));

    assert.equal(env.getQuotaRpcCalls(), 0, 'Host store modelQuotaApi update must be read passively with 0 RPC calls');
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'modelQuotaApi');
    assert.equal(ringBtn?.querySelector('span')?.textContent, '36%', 'quota-used ring should reflect 100 - 64 = 36%');
    assert.ok(botBar?.innerHTML.includes('64%'), `Expected bottom HUD bar to update to 64%, got ${botBar?.innerHTML}`);
    pop = env.body.querySelector('.ag-cs-ctx-popover');
    assert.ok(pop?.innerHTML.includes('64.0%'), 'Open quotas popover should reactively show updated host 64.0%');

    // Clean teardown removes intervals, store subscription, and popover
    vm.runInNewContext(cdp.REMOVE_EXPRESSION, env.sandbox);
    assert.equal(env.getIntervals().size, 0, 'All intervals must be cleared on remove');
    assert.equal(env.getStoreSubscribersCount(), 0, 'Redux store subscription must be unsubscribed on remove');
    assert.equal(env.body.querySelector('.ag-cs-ctx-popover'), null, 'Popover must be removed on teardown');
  } finally {
    env.cleanup();
  }
});

test('manual quota refresh works on explicit user click, enforces 180s cooldown with gentle feedback, and deduplicates concurrent clicks', async () => {
  let pendingResolve = null;
  const responses = [
    {
      groups: [
        {
          displayName: 'Gemini',
          buckets: [{ bucketId: 'b5h', window: '5h', remaining: { case: 'remainingFraction', value: 0.55 } }],
        },
      ],
    },
    {
      groups: [
        {
          displayName: 'Gemini',
          buckets: [{ bucketId: 'b5h', window: '5h', remaining: { case: 'remainingFraction', value: 0.49 } }],
        },
      ],
    },
  ];

  const env = createPassiveQuotaSandbox({
    initialStoreState: {
      cascadeTrajectorySummaries: {
        '99999999-9999-4999-8999-999999999999': { stepCount: 2, lastModifiedTime: '2026-12-02T10:00:00Z' },
      },
      modelQuotaApi: { queries: {} },
      userStatus: {},
    },
    onManualQuotaFetch(_req, callNum) {
      if (callNum === 1) {
        return new Promise((resolve) => {
          pendingResolve = () => resolve(responses[0]);
        });
      }
      return Promise.resolve(responses[1]);
    },
  });

  try {
    const res = vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        mascot: 'off',
        usageStatsEnabled: true,
        inlineStats: true,
        ringMode: 'quota',
        hudBottomBar: true,
      }),
      env.sandbox,
    );
    assert.equal(res?.status, 'ok');
    await new Promise((r) => setTimeout(r, 70));

    // Cold empty host store: 0 RPCs, clean passive empty state in quotas tab
    assert.equal(env.getQuotaRpcCalls(), 0);
    const ringBtn = env.footer.querySelector('.ag-cs-context-ring');
    ringBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 40));

    let pop = env.body.querySelector('.ag-cs-ctx-popover');
    assert.ok(pop?.innerHTML.includes('暂无本地配额缓存'), 'Cold store must show gentle passive empty hint');
    assert.equal(env.getQuotaRpcCalls(), 0);

    // 1. Explicit click + concurrent double-click while RPC is in-flight -> deduplicated to 1 RPC
    const manualBtn = pop.querySelector('button[data-ctx-act="refresh-quota"]');
    assert.ok(manualBtn, 'Expected manual quota refresh button in quotas tab');
    manualBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    pop.querySelector('button[data-ctx-act="refresh-quota"]')?.dispatch('click');
    assert.equal(env.getQuotaRpcCalls(), 1, 'Concurrent clicks while in-flight must deduplicate into 1 RPC');
    assert.ok(typeof pendingResolve === 'function');
    pendingResolve();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(env.getQuotaRpcCalls(), 1);
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'manual');
    assert.ok(pop.innerHTML.includes('55.0%'), 'Manual refresh must render 55.0% quota');
    assert.ok(pop.innerHTML.includes('已手动刷新'), 'Expected manual source label after refresh');
    assert.ok(
      pop.querySelector('button[data-ctx-act="refresh-quota"]')?.classList.contains('is-cooldown'),
      'Manual refresh button should enter cooldown state immediately after refresh',
    );
    assert.equal(ringBtn?.querySelector('span')?.textContent, '55%');

    // 2. Clicking within 180s cooldown (+10s) makes 0 RPC calls and displays gentle cooldown feedback
    env.advanceTimeMs(10_000);
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(env.getQuotaRpcCalls(), 1, 'Click at +10s must be blocked by 180s cooldown');
    const hint = pop.querySelector('.ag-cs-ctx-quota-hint');
    assert.ok(hint, 'Expected gentle cooldown feedback element');
    assert.equal(hint.getAttribute('data-kind'), 'cooldown');
    assert.ok(hint.textContent.includes('2分50秒'), `Expected ~2m50s wait text, got: ${hint.textContent}`);

    // 3. Top-bar refresh button at +179s ALSO respects 180s cooldown (0 extra quota RPCs)
    env.advanceTimeMs(169_000); // total 179s
    pop.querySelector('button[data-ctx-act="refresh"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.getQuotaRpcCalls(), 1, 'Top-bar refresh at +179s must still obey 180s cooldown');
    assert.equal(
      pop.querySelector('button[data-ctx-act="refresh"]')?.getAttribute('data-action-state'),
      'cooldown',
    );

    // 4. Advancing past 180s (+2s -> total 181s) allows a fresh manual refresh
    env.advanceTimeMs(2_000);
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(env.getQuotaRpcCalls(), 2, 'Manual refresh after 180s cooldown must succeed');
    assert.ok(pop.innerHTML.includes('49.0%'), 'Second manual refresh must render updated 49.0% quota');
    assert.equal(ringBtn?.querySelector('span')?.textContent, '49%');

    vm.runInNewContext(cdp.REMOVE_EXPRESSION, env.sandbox);
  } finally {
    env.cleanup();
  }
});

test('all 5 locales provide passive quota empty, source, and cooldown messages', () => {
  for (const lang of ['zh-CN', 'zh-TW', 'yue', 'en', 'ja']) {
    const ui = i18nLocales.getUiStrings(lang);
    assert.ok(ui.quotaPassiveEmpty, `${lang} missing quotaPassiveEmpty`);
    assert.ok(ui.quotaManualRefreshBtn, `${lang} missing quotaManualRefreshBtn`);
    assert.ok(ui.quotaManualRefreshTitle, `${lang} missing quotaManualRefreshTitle`);
    assert.ok(ui.quotaSourceHost, `${lang} missing quotaSourceHost`);
    assert.ok(ui.quotaSourceManual, `${lang} missing quotaSourceManual`);
    assert.ok(ui.quotaRefreshingLabel, `${lang} missing quotaRefreshingLabel`);
    assert.ok(ui.quotaRefreshUnavailable, `${lang} missing quotaRefreshUnavailable`);
    assert.equal(typeof ui.quotaCooldownMsg, 'function', `${lang} missing quotaCooldownMsg`);
    assert.equal(typeof ui.quotaCooldownShort, 'function', `${lang} missing quotaCooldownShort`);
    assert.ok(ui.quotaCooldownMsg('2m').includes('2m'));
    assert.ok(ui.quotaCooldownShort('2m').includes('2m'));
  }
});

test('style.css keeps turns/sub/tool/quota lists in vertical column rule detached from .ag-cs-ctx-sec-head', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'style.css'), 'utf8');
  // 1. .ag-cs-ctx-turns-list, .ag-cs-ctx-sub-list, .ag-cs-ctx-tool-list, .ag-cs-ctx-quota-list share flex-direction: column
  const listRule = css.match(
    /\.ag-cs-ctx-turns-list,\s*\.ag-cs-ctx-sub-list,\s*\.ag-cs-ctx-tool-list,\s*\.ag-cs-ctx-quota-list\s*\{([^}]+)\}/,
  );
  assert.ok(listRule, 'Expected combined vertical list rule for turns/sub/tool/quota lists');
  assert.match(listRule[1], /flex-direction:\s*column/);

  // 2. None of the 3 list selectors may be attached to .ag-cs-ctx-sec-head
  const secHeadMatch = css.match(/([^{}]*\.ag-cs-ctx-sec-head[^{}]*)\{([^}]+)\}/);
  assert.ok(secHeadMatch, 'Expected standalone .ag-cs-ctx-sec-head rule');
  const secHeadSelector = secHeadMatch[1];
  assert.doesNotMatch(secHeadSelector, /\.ag-cs-ctx-turns-list/);
  assert.doesNotMatch(secHeadSelector, /\.ag-cs-ctx-sub-list/);
  assert.doesNotMatch(secHeadSelector, /\.ag-cs-ctx-tool-list/);
  assert.match(secHeadMatch[2], /justify-content:\s*space-between/);
});

test('manual refresh handles sync throw without lockup, preserves prior snapshot on readFailed/empty, discards post-teardown response, and yields to newer host userStatus', async () => {
  const futureSec = BigInt(1_796_205_377);
  let mode = 'sync-throw';
  let deferredResolve = null;

  const initialConfigs = [
    {
      label: 'Gemini 4 Neon (High)',
      modelId: 'gemini-4-neon-high',
      disabled: false,
      quotaInfo: { remainingFraction: 0.82, resetTime: { seconds: futureSec, nanos: 0 } },
    },
  ];

  const env = createPassiveQuotaSandbox({
    initialStoreState: {
      cascadeTrajectorySummaries: {
        '99999999-9999-4999-8999-999999999999': { stepCount: 2, lastModifiedTime: '2026-12-02T10:00:00Z' },
      },
      modelQuotaApi: { queries: {} },
      // Nested state.userStatus.userStatus with BigInt resetTime
      userStatus: {
        userStatus: {
          userTier: { name: 'AI Pro' },
          cascadeModelConfigData: { clientModelConfigs: initialConfigs },
        },
      },
    },
    onManualQuotaFetch() {
      if (mode === 'sync-throw') {
        throw new Error('sync transport boom');
      }
      if (mode === 'read-failed') {
        return Promise.resolve({
          readFailed: true,
          groups: [{ displayName: 'Gemini', buckets: [{ window: '5h', remaining: { case: 'remainingFraction', value: 0.01 } }] }],
        });
      }
      if (mode === 'empty-groups') {
        return Promise.resolve({ groups: [] });
      }
      if (mode === 'valid-manual') {
        return Promise.resolve({
          groups: [
            {
              displayName: 'Gemini',
              buckets: [{ bucketId: 'b5h', window: '5h', remaining: { case: 'remainingFraction', value: 0.58 } }],
            },
          ],
        });
      }
      if (mode === 'deferred') {
        return new Promise((resolve) => {
          deferredResolve = resolve;
        });
      }
      return Promise.resolve({ groups: [] });
    },
  });

  try {
    const res = vm.runInNewContext(
      cdp.buildInjectExpression({
        ...cdp.DEFAULT_CONFIG,
        language: 'zh-CN',
        mascot: 'off',
        usageStatsEnabled: true,
        inlineStats: true,
        ringMode: 'quota',
        hudBottomBar: true,
      }),
      env.sandbox,
    );
    assert.equal(res?.status, 'ok');
    await new Promise((r) => setTimeout(r, 70));

    // Nested state.userStatus.userStatus read passively -> 82%
    const ringBtn = env.footer.querySelector('.ag-cs-context-ring');
    assert.equal(ringBtn?.querySelector('span')?.textContent, '82%');
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'userStatus');

    ringBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    const pop = env.body.querySelector('.ag-cs-ctx-popover');
    assert.ok(pop);

    // 1. Synchronous throw must NOT lock up button; preserves 82% snapshot and shows error feedback
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.getQuotaRpcCalls(), 1);
    assert.ok(!pop.innerHTML.includes('正在刷新…'), 'Sync throw must clear quotaFetchPromise and not lock button in Refreshing state');
    assert.ok(pop.innerHTML.includes('82.0%'), 'Prior valid snapshot must be preserved on sync throw');
    assert.ok(pop.querySelector('.ag-cs-ctx-quota-hint'), 'Expected failure feedback hint after sync throw');

    // 2. After cooldown, readFailed: true preserves prior 82% snapshot and shows failure feedback
    env.advanceTimeMs(181_000);
    mode = 'read-failed';
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.getQuotaRpcCalls(), 2);
    assert.ok(pop.innerHTML.includes('82.0%'), 'readFailed response must preserve prior 82% snapshot');
    assert.ok(!pop.innerHTML.includes('1.0%'), 'readFailed response data must not overwrite cached quota');
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'userStatus');

    // 3. After cooldown, empty groups preserves prior 82% snapshot and shows unavailable feedback
    env.advanceTimeMs(181_000);
    mode = 'empty-groups';
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.getQuotaRpcCalls(), 3);
    assert.ok(pop.innerHTML.includes('82.0%'), 'Empty groups response must preserve prior 82% snapshot');
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'userStatus');
    assert.ok(pop.querySelector('.ag-cs-ctx-quota-hint'), 'Expected unavailable feedback hint on empty groups');

    // 4. After cooldown, valid manual refresh updates to 58%, then a newer host userStatus push cleanly supersedes it
    env.advanceTimeMs(181_000);
    mode = 'valid-manual';
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(env.getQuotaRpcCalls(), 4);
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'manual');
    assert.equal(ringBtn?.querySelector('span')?.textContent, '58%');

    // Host pushes updated clientModelConfigs (new array reference -> 71%)
    env.setStoreState({
      cascadeTrajectorySummaries: {
        '99999999-9999-4999-8999-999999999999': { stepCount: 2, lastModifiedTime: '2026-12-02T10:15:00Z' },
      },
      modelQuotaApi: { queries: {} },
      userStatus: {
        userStatus: {
          userTier: { name: 'AI Ultra' },
          cascadeModelConfigData: {
            clientModelConfigs: [
              {
                label: 'Gemini 4 Neon (High)',
                modelId: 'gemini-4-neon-high',
                disabled: false,
                quotaInfo: { remainingFraction: 0.71, resetTime: { seconds: futureSec, nanos: 0 } },
              },
            ],
          },
        },
      },
    });
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(env.sandbox.window.__agClaudeStudio.getState().quotaSource, 'userStatus', 'Newer host userStatus must supersede older manual snapshot');
    assert.equal(ringBtn?.querySelector('span')?.textContent, '71%');

    // 5. Post-teardown discard: start deferred manual fetch, tear down mid-flight, then resolve -> must not throw or resurrect popover
    env.advanceTimeMs(181_000);
    mode = 'deferred';
    pop.querySelector('button[data-ctx-act="refresh-quota"]').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(env.getQuotaRpcCalls(), 5);
    assert.equal(typeof deferredResolve, 'function');

    vm.runInNewContext(cdp.REMOVE_EXPRESSION, env.sandbox);
    assert.equal(env.body.querySelector('.ag-cs-ctx-popover'), null);

    deferredResolve({
      groups: [{ displayName: 'Gemini', buckets: [{ window: '5h', remaining: { case: 'remainingFraction', value: 0.33 } }] }],
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.body.querySelector('.ag-cs-ctx-popover'), null, 'Late post-teardown response must be discarded cleanly');
  } finally {
    env.cleanup();
  }
});
