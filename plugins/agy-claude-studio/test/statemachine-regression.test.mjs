import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');
const aiTranslateCore = require('../src/ai-translate-core.js');
const quotaRetryCore = require('../src/quota-retry-core.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cs-sm-'));
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(turns = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i += 1) {
    p = p.then(() => {});
  }
  return p;
}

// ── Shared Full Runtime DOM Simulation Harness (Fake Clock + Fake Timers) ───

function createSimulatedRuntimeEnv({
  language = 'zh-CN',
  cascadeId = '11111111-1111-4111-8111-111111111111',
  initialNow = 1_700_000_000_000,
  onExecCommand = null,
  hasFocus = true,
  extraConfig = {},
  fetchImpl = null,
  bindingImpl = null,
} = {}) {
  let fakeNow = initialNow;
  let nextTimerId = 1;
  let docHasFocus = Boolean(hasFocus);
  const timers = new Map();
  const docListeners = new Map();
  const execCommands = [];
  const storageMap = new Map();
  const sessionMap = new Map();
  const sessionSetCalls = [];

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

  function matchesSingleSelector(el, sel, scopeRoot = null) {
    if (!el || el.nodeType !== 1) return false;
    let s = sel.trim();
    if (!s) return false;
    if (s.startsWith(':scope >')) {
      if (!scopeRoot || el.parentElement !== scopeRoot) return false;
      s = s.slice(':scope >'.length).trim();
    }
    if (s.includes('>')) {
      const parts = s.split('>').map((p) => p.trim()).filter(Boolean);
      const last = parts[parts.length - 1];
      if (!matchesSingleSelector(el, last, scopeRoot)) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        if (!cur || !matchesSingleSelector(cur, parts[i], scopeRoot)) return false;
        cur = cur.parentElement;
      }
      return true;
    }
    if (s.includes(' ')) {
      const parts = s.split(/\s+/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (!matchesSingleSelector(el, last, scopeRoot)) return false;
      let anc = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        let found = false;
        while (anc) {
          if (matchesSingleSelector(anc, parts[i], scopeRoot)) {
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

  function matchesSelector(el, selector, scopeRoot = null) {
    return String(selector || '')
      .split(',')
      .some((part) => matchesSingleSelector(el, part, scopeRoot));
  }

  function collectAll(root, selector, out = [], scopeRoot = root) {
    for (const ch of root.children) {
      if (ch.nodeType === 1) {
        if (matchesSelector(ch, selector, scopeRoot)) out.push(ch);
        collectAll(ch, selector, out, scopeRoot);
      }
    }
    return out;
  }

  function makeTextNode(text = '') {
    return {
      nodeType: 3,
      nodeValue: String(text),
      get textContent() { return this.nodeValue; },
      set textContent(v) { this.nodeValue = String(v ?? ''); },
      parentElement: null,
      get parentNode() { return this.parentElement; },
      children: [],
      childNodes: [],
      get isConnected() {
        let cur = this.parentElement;
        while (cur) {
          if (cur === doc.documentElement) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      remove() {
        if (this.parentElement) {
          const i = this.parentElement.childNodes.indexOf(this);
          if (i >= 0) this.parentElement.childNodes.splice(i, 1);
          this.parentElement = null;
        }
      },
    };
  }

  function makeEl(tag, { className = '', id = '', text = '', attrs = {}, style = {} } = {}) {
    const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const listeners = new Map();
    const classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    let textVal = String(text || '');
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id,
      type: attrs.type || '',
      checked: false,
      disabled: false,
      hidden: false,
      clicks: 0,
      innerHTML: '',
      style: { ...style },
      children: [],
      childNodes: [],
      parentElement: null,
      get parentNode() { return this.parentElement; },
      get childElementCount() { return this.children.length; },
      get firstChild() { return this.childNodes[0] || this.children[0] || null; },
      get lastElementChild() { return this.children[this.children.length - 1] || null; },
      focus() { doc.activeElement = this; },
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
      },
      get previousElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx > 0 ? this.parentElement.children[idx - 1] : null;
      },
      get textContent() {
        if (this.childNodes.length === 0) return textVal;
        return (textVal ? textVal : '') + this.childNodes.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        textVal = String(v ?? '');
        for (const ch of this.childNodes) ch.parentElement = null;
        this.childNodes = [];
        this.children = [];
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
          const ci = child.parentElement.childNodes.indexOf(child);
          if (ci >= 0) child.parentElement.childNodes.splice(ci, 1);
          const ei = child.parentElement.children.indexOf(child);
          if (ei >= 0) child.parentElement.children.splice(ei, 1);
        }
        child.parentElement = this;
        this.childNodes.push(child);
        if (child.nodeType === 1) this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) {
          this.appendChild(typeof n === 'string' ? makeTextNode(n) : n);
        }
      },
      insertBefore(child, ref) {
        if (!ref) return this.appendChild(child);
        if (child.parentElement) {
          const ci = child.parentElement.childNodes.indexOf(child);
          if (ci >= 0) child.parentElement.childNodes.splice(ci, 1);
          const ei = child.parentElement.children.indexOf(child);
          if (ei >= 0) child.parentElement.children.splice(ei, 1);
        }
        child.parentElement = this;
        const cIdx = this.childNodes.indexOf(ref);
        if (cIdx >= 0) this.childNodes.splice(cIdx, 0, child);
        else this.childNodes.push(child);
        if (child.nodeType === 1) {
          const eIdx = this.children.indexOf(ref);
          if (eIdx >= 0) this.children.splice(eIdx, 0, child);
          else this.children.push(child);
        }
        return child;
      },
      remove() {
        if (this.parentElement) {
          const ci = this.parentElement.childNodes.indexOf(this);
          if (ci >= 0) this.parentElement.childNodes.splice(ci, 1);
          const ei = this.parentElement.children.indexOf(this);
          if (ei >= 0) this.parentElement.children.splice(ei, 1);
          this.parentElement = null;
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      closest(selector) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(selector) {
        return collectAll(this, selector, [], this);
      },
      querySelector(selector) {
        return collectAll(this, selector, [], this)[0] || null;
      },
      getElementsByTagName(t) {
        const up = String(t || '').toUpperCase();
        const out = [];
        const walk = (n) => {
          for (const ch of n.children) {
            if (ch.tagName === up) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const event = ev || {};
        if (!event.target) event.target = this;
        if (typeof event.stopPropagation !== 'function') event.stopPropagation = () => { event._stopped = true; };
        if (typeof event.preventDefault !== 'function') event.preventDefault = () => { event.defaultPrevented = true; };
        if (docListeners.has(event.type)) {
          for (const fn of Array.from(docListeners.get(event.type))) {
            if (fn._capture) fn(event);
          }
        }
        if (listeners.has(event.type)) {
          for (const fn of Array.from(listeners.get(event.type))) fn(event);
        }
        if (!event._stopped && docListeners.has(event.type)) {
          for (const fn of Array.from(docListeners.get(event.type))) {
            if (!fn._capture) fn(event);
          }
        }
        return !event.defaultPrevented;
      },
      click() {
        if (this.disabled) return;
        this.clicks += 1;
        this.dispatchEvent({ type: 'click', target: this });
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 100, height: 24, right: 100, bottom: 24 };
      },
    };
    return el;
  }

  const documentElement = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  let activeStoreCid = cascadeId;
  const fakeStore = {
    getState: () => ({
      activeConversationId: activeStoreCid,
      conversations: activeStoreCid ? { [activeStoreCid]: { id: activeStoreCid } } : {},
    }),
    subscribe: () => () => {},
  };

  const doc = {
    readyState: 'complete',
    documentElement,
    head,
    body,
    activeElement: null,
    hasFocus: () => docHasFocus,
    createElement: (t) => makeEl(t),
    createTextNode: (t) => makeTextNode(t),
    createRange: () => ({
      selectNodeContents() {},
      collapse() {},
    }),
    getElementById: (id) => collectAll(documentElement, `#${id}`)[0] || null,
    querySelectorAll: (sel) => collectAll(documentElement, sel, [], documentElement),
    querySelector: (sel) => collectAll(documentElement, sel, [], documentElement)[0] || null,
    addEventListener(type, fn, capture) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      fn._capture = Boolean(capture);
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    execCommand(cmd, _ui, val) {
      execCommands.push({ cmd, val, activeElement: doc.activeElement });
      if (typeof onExecCommand === 'function') {
        return Boolean(onExecCommand(cmd, val, doc.activeElement));
      }
      return false;
    },
  };

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(fakeNow);
      else super(...args);
    }
    static now() { return fakeNow; }
  }

  class FakeInputEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.data = init.data ?? null;
      this.inputType = init.inputType || '';
      this.defaultPrevented = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this._stopped = true; }
  }

  class FakeKeyboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.key = init.key || '';
      this.code = init.code || '';
      this.keyCode = init.keyCode || 0;
      this.which = init.which || 0;
      this.shiftKey = Boolean(init.shiftKey);
      this.isComposing = Boolean(init.isComposing);
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this._stopped = true; }
  }

  const sandbox = {
    Date: FakeDate,
    InputEvent: FakeInputEvent,
    KeyboardEvent: FakeKeyboardEvent,
    AbortController,
    performance: { now: () => fakeNow },
    console,
    setTimeout: (fn, ms) => addTimer(fn, ms, false),
    clearTimeout: (id) => removeTimer(id),
    setInterval: (fn, ms) => addTimer(fn, ms, true),
    clearInterval: (id) => removeTimer(id),
    requestAnimationFrame: (fn) => addTimer(fn, 16, false),
    cancelAnimationFrame: (id) => removeTimer(id),
    document: doc,
    location: { pathname: `/conversation/${cascadeId}`, href: `http://localhost/conversation/${cascadeId}` },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
    sessionStorage: {
      getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
      setItem: (k, v) => {
        sessionSetCalls.push({ key: k, value: String(v) });
        sessionMap.set(k, String(v));
      },
      removeItem: (k) => sessionMap.delete(k),
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle: (el) => ({
      display: el?.style?.display || 'block',
      visibility: el?.style?.visibility || 'visible',
      color: 'rgb(240, 238, 230)',
      backgroundColor: 'rgb(24, 24, 24)',
    }),
    getSelection: () => ({
      removeAllRanges() {},
      addRange() {},
    }),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    fetch: fetchImpl || (async () => { throw new Error('unexpected_fetch'); }),
    __REDUX_STORE__: fakeStore,
    innerWidth: 1400,
    innerHeight: 900,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (typeof bindingImpl === 'function') {
    sandbox.__agClaudeStudioSetting = bindingImpl;
  }

  function inject(cfgOverrides = {}) {
    const cfg = {
      ...cdp.DEFAULT_CONFIG,
      language,
      mascot: 'none',
      homeRipple: 'off',
      quotaAutoRetry: true,
      ...extraConfig,
      ...cfgOverrides,
    };
    const expr = cdp.buildInjectExpression(cfg);
    vm.runInNewContext(expr, sandbox, { filename: 'ui-runtime-sm.js' });
  }

  function remove() {
    vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox, { filename: 'remove-sm.js' });
  }

  function triggerSync() {
    sandbox.window.__agClaudeStudio?.refreshConfig?.();
  }

  return {
    sandbox,
    doc,
    body,
    makeEl,
    makeTextNode,
    inject,
    remove,
    triggerSync,
    advanceMs,
    countActiveIntervals,
    execCommands,
    sessionMap,
    sessionSetCalls,
    getNow: () => fakeNow,
    setStoreCascadeId: (id) => { activeStoreCid = id; },
    setDocFocus: (v) => { docHasFocus = Boolean(v); },
  };
}

function buildThoughtBlock(env, { triggerText = 'Thought for 3s', thoughtText = 'Analyzing the architecture carefully.' } = {}) {
  const wrap = env.makeEl('div', { className: 'thought-container' });
  const triggerBtn = env.makeEl('button', {
    attrs: { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' },
    text: triggerText,
  });
  const scrollWrap = env.makeEl('div', { className: 'overflow-y-auto' });
  const mdRoot = env.makeEl('div', { attrs: { 'data-markdown-root': '1' } });
  const p = env.makeEl('p', { text: thoughtText });
  mdRoot.appendChild(p);
  scrollWrap.appendChild(mdRoot);
  wrap.appendChild(triggerBtn);
  wrap.appendChild(scrollWrap);
  env.body.appendChild(wrap);
  return { wrap, triggerBtn, scrollWrap, mdRoot, p };
}

function buildTypeABanner(env, view, { bannerText = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1m.' } = {}) {
  const banner = env.makeEl('div', { className: 'quota-error-banner' });
  const msg = env.makeEl('div', { text: bannerText });
  const actions = env.makeEl('div', { className: 'quota-actions' });
  const retryBtn = env.makeEl('button', { text: 'Retry' });
  const upgradeBtn = env.makeEl('button', { text: 'Upgrade' });
  actions.appendChild(retryBtn);
  actions.appendChild(upgradeBtn);
  banner.appendChild(msg);
  banner.appendChild(actions);
  view.appendChild(banner);
  return { banner, msg, actions, retryBtn, upgradeBtn };
}

function buildTypeAConversation(env, {
  cascadeId = '11111111-1111-4111-8111-111111111111',
  bannerText = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1m.',
} = {}) {
  const view = env.makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': cascadeId } });
  const stepRows = env.makeEl('div', { attrs: { 'data-step-rows': 'true' } });
  view.appendChild(stepRows);
  const { banner, msg, actions, retryBtn, upgradeBtn } = buildTypeABanner(env, view, { bannerText });
  env.body.appendChild(view);
  return { view, stepRows, banner, msg, actions, retryBtn, upgradeBtn };
}

function buildTypeBConversation(env, {
  cascadeId = '11111111-1111-4111-8111-111111111111',
  bodyText = "Your plan's baseline quota will refresh on 2026/12/3 17:01:00. To continue using this model now, enable AI Credit overages.",
} = {}) {
  const view = env.makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': cascadeId } });
  const stepRows = env.makeEl('div', { attrs: { 'data-step-rows': 'true' } });
  view.appendChild(stepRows);

  const card = env.makeEl('div', { className: 'floating-quota-card' });
  const header = env.makeEl('div', { className: 'quota-card-header' });
  header.appendChild(env.makeEl('span', { text: '已达到基础模型配额上限' }));
  const closeBtn = env.makeEl('button', { attrs: { 'aria-label': 'Close' }, text: '×' });
  header.appendChild(closeBtn);
  const bodyEl = env.makeEl('p', { text: bodyText });
  const actionRow = env.makeEl('div', { className: 'quota-card-actions' });
  const viewPlansBtn = env.makeEl('button', { text: 'View plans' });
  const enableOveragesBtn = env.makeEl('button', { text: 'Enable overages' });
  actionRow.appendChild(viewPlansBtn);
  actionRow.appendChild(enableOveragesBtn);
  card.appendChild(header);
  card.appendChild(bodyEl);
  card.appendChild(actionRow);

  const inputBox = env.makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
  const composerCard = env.makeEl('div', { className: 'surface-composer-card' });
  const editor = env.makeEl('div', {
    attrs: { 'data-lexical-editor': 'true', contenteditable: 'true' },
  });
  const sendBtn = env.makeEl('button', {
    attrs: { 'data-testid': 'send-button', type: 'submit', 'aria-label': 'Send' },
    style: { display: 'none' },
  });
  const voiceBtn = env.makeEl('button', {
    attrs: { 'data-testid': 'voice-start-button', 'aria-label': 'Voice' },
  });
  composerCard.appendChild(editor);
  composerCard.appendChild(voiceBtn);
  composerCard.appendChild(sendBtn);
  inputBox.appendChild(composerCard);

  view.appendChild(card);
  view.appendChild(inputBox);
  env.body.appendChild(view);

  return { view, stepRows, card, closeBtn, bodyEl, actionRow, inputBox, composerCard, editor, sendBtn, voiceBtn };
}

// ── B1: Thought Translation Cancellation, Gen Guard & Cache Consistency ─────

test('B1: ai-translate-core inFlightRequests.delete verifies === task under concurrent force:true', async () => {
  const dir = makeTempDir();
  aiTranslateCore.clearTranslateCache();
  try {
    const dA = createDeferred();
    const dB = createDeferred();
    let fetchCalls = 0;

    const fetchImpl = async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return dA.promise;
      if (fetchCalls === 2) return dB.promise;
      throw new Error(`Unexpected 3rd fetch call #${fetchCalls}`);
    };

    // Start Task A (force: false)
    const pA = aiTranslateCore.translateText({
      text: 'Concurrent in-flight guard test',
      targetLang: 'zh-CN',
      pluginDataDir: dir,
      env: {},
      fetchImpl,
    });
    // Start Task B (force: true) which overwrites inFlightRequests[cacheKey]
    const pB = aiTranslateCore.translateText({
      text: 'Concurrent in-flight guard test',
      targetLang: 'zh-CN',
      force: true,
      pluginDataDir: dir,
      env: {},
      fetchImpl,
    });

    assert.equal(fetchCalls, 2);

    // Task A settles first with failure (so cache is NOT populated, exercising inFlightRequests directly).
    // Its finally MUST NOT delete Task B from inFlightRequests.
    dA.resolve({ ok: false, status: 500, json: async () => ({}) });
    const resA = await pA;
    assert.equal(resA.ok, false);

    // Task C (force: false) arrives while Task B is still pending -> MUST join Task B (no 3rd fetch).
    const pC = aiTranslateCore.translateText({
      text: 'Concurrent in-flight guard test',
      targetLang: 'zh-CN',
      pluginDataDir: dir,
      env: {},
      fetchImpl,
    });
    assert.equal(fetchCalls, 2, 'Task C must deduplicate onto Task B without starting a 3rd fetch');

    dB.resolve({
      ok: true,
      status: 200,
      json: async () => [[['并发保护测试', 'Concurrent in-flight guard test', null, null, 1]]],
    });
    const [resB, resC] = await Promise.all([pB, pC]);
    assert.equal(resB.ok, true);
    assert.equal(resB.translatedText, '并发保护测试');
    assert.equal(resC.translatedText, '并发保护测试');
  } finally {
    aiTranslateCore.clearTranslateCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B1: teardown or hot-disable during pending bridge request cancels silently without Google GTX fallback, cache write, or DOM mount', async () => {
  for (const mode of ['disable-thought', 'disable-prerelease', 'destroy', 'backend-disabled']) {
    let fetchCalls = 0;
    const bridgeRequests = [];
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      extraConfig: { receivePrerelease: true, thoughtTranslate: true, thoughtAutoTranslate: false },
      fetchImpl: async () => {
        fetchCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => [[['不应出现的译文', 'orig', null, null, 1]]],
        };
      },
      bindingImpl: (raw) => {
        const msg = JSON.parse(raw);
        if (msg.action === 'translateText') {
          bridgeRequests.push(msg);
        }
      },
    });
    const dom = buildThoughtBlock(env);
    env.inject();

    const trBtn = env.doc.querySelector('.ag-cs-thought-tr-btn');
    assert.ok(trBtn, `[${mode}] thought translate button must mount`);

    trBtn.click();
    await flushMicrotasks();
    assert.equal(bridgeRequests.length, 1, `[${mode}] bridge request should be dispatched`);
    assert.equal(fetchCalls, 0);

    if (mode === 'disable-thought') {
      env.sandbox.window.__agClaudeStudio.refreshConfig({ thoughtTranslate: false });
    } else if (mode === 'disable-prerelease') {
      env.sandbox.window.__agClaudeStudio.refreshConfig({ receivePrerelease: false });
    } else if (mode === 'destroy') {
      env.sandbox.window.__agClaudeStudio.destroy();
    } else if (mode === 'backend-disabled') {
      env.sandbox.window.__agClaudeStudio.onAiTranslateResult({
        requestId: bridgeRequests[0].requestId,
        ok: false,
        translatedText: '',
        error: 'thought_translate_disabled',
      });
    }

    await flushMicrotasks(12);
    env.advanceMs(300);
    await flushMicrotasks(8);

    assert.equal(fetchCalls, 0, `[${mode}] MUST NEVER fall back to Google GTX on cancellation/disable`);
    assert.equal(env.doc.querySelectorAll('.ag-cs-thought-tr-box').length, 0, `[${mode}] must not mount translation box`);
    assert.equal(dom.mdRoot.classList.contains('ag-cs-thought-orig-hidden'), false, `[${mode}] must not hide original thought`);
    assert.equal(env.sessionSetCalls.length, 0, `[${mode}] must not write stale translation to sessionStorage`);
    if (mode !== 'destroy') {
      env.remove();
    }
  }
});

test('B1: in-flight Google GTX fallback resolving after hot-disable or teardown+re-enable is discarded without cache/sessionStorage/DOM pollution', async () => {
  for (const reenable of [false, true]) {
    const gtxDeferred = createDeferred();
    let capturedSignal = null;
    let fetchCalls = 0;

    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      extraConfig: { receivePrerelease: true, thoughtTranslate: true, thoughtAutoTranslate: false },
      fetchImpl: async (_url, opts) => {
        fetchCalls += 1;
        capturedSignal = opts?.signal || null;
        // Intentionally ignore abort signal to verify gen/enabled checks after await
        return gtxDeferred.promise;
      },
    });
    const dom = buildThoughtBlock(env);
    env.inject();

    const trBtn = env.doc.querySelector('.ag-cs-thought-tr-btn');
    assert.ok(trBtn);
    trBtn.click();
    await flushMicrotasks();
    assert.equal(fetchCalls, 1);

    // Hot-disable (and optionally re-enable quickly to bump thoughtTranslateGen)
    env.sandbox.window.__agClaudeStudio.refreshConfig({ thoughtTranslate: false });
    assert.equal(capturedSignal?.aborted, true, 'teardown must abort in-flight GTX AbortController');
    if (reenable) {
      env.sandbox.window.__agClaudeStudio.refreshConfig({ thoughtTranslate: true });
    }

    // Old gen-0 GTX request now resolves late
    gtxDeferred.resolve({
      ok: true,
      status: 200,
      json: async () => [[['过期代际译文', 'Analyzing the architecture carefully.', null, null, 1]]],
    });
    await flushMicrotasks(12);
    env.advanceMs(300);
    await flushMicrotasks(8);

    assert.equal(env.doc.querySelectorAll('.ag-cs-thought-tr-box').length, 0, `[reenable=${reenable}] stale gen must not mount box`);
    assert.equal(dom.mdRoot.classList.contains('ag-cs-thought-orig-hidden'), false, `[reenable=${reenable}] stale gen must not hide original`);
    assert.equal(env.sessionSetCalls.length, 0, `[reenable=${reenable}] stale gen must not persist to sessionStorage`);
    assert.equal(env.sandbox.window.__agClaudeStudio.getThoughtTranslateSummary().cacheSize, 0);
    env.remove();
  }
});

test('B1: drainThoughtAutoQueue finally does not clobber thoughtAutoActive across teardown->re-enable and cache eviction syncs UI state', async () => {
  // Part 1: Cross-gen auto-translate serialization check
  {
    const gtxDeferreds = [];
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      extraConfig: { receivePrerelease: true, thoughtTranslate: true, thoughtAutoTranslate: true },
      fetchImpl: async () => {
        const d = createDeferred();
        gtxDeferreds.push(d);
        return d.promise;
      },
    });
    buildThoughtBlock(env, { thoughtText: 'First thought block for auto translation.' });
    buildThoughtBlock(env, { thoughtText: 'Second thought block waiting in queue.' });
    env.inject();

    // Advance past THOUGHT_AUTO_STABLE_MS (1800ms) + queue timer (280ms) so item 1 starts under gen 0
    env.advanceMs(2500);
    await flushMicrotasks();
    assert.equal(gtxDeferreds.length, 1, 'Gen 0 should serialize and start only 1 auto-translate request');

    // Teardown -> immediately re-enable (gen bumps) -> advance stability so gen 1 starts item 1
    env.sandbox.window.__agClaudeStudio.refreshConfig({ thoughtTranslate: false });
    env.sandbox.window.__agClaudeStudio.refreshConfig({ thoughtTranslate: true, thoughtAutoTranslate: true });
    env.advanceMs(2500);
    await flushMicrotasks();
    assert.equal(gtxDeferreds.length, 2, 'Gen 1 should start its own serialized request #2');

    // Now settle stale gen-0 promise WHILE gen-1 request #2 is still in-flight
    gtxDeferreds[0].resolve({
      ok: true,
      status: 200,
      json: async () => [[['过期译文', 'orig', null, null, 1]]],
    });
    await flushMicrotasks(12);
    // Advance past 260ms auto-queue drain delay: if stale finally had cleared thoughtAutoActive,
    // a 3rd concurrent request would be launched while #2 is still in-flight!
    env.advanceMs(500);
    await flushMicrotasks(8);
    assert.equal(gtxDeferreds.length, 2, 'Stale gen-0 finally must NOT clear gen-1 thoughtAutoActive or launch concurrent #3');

    // Complete gen-1 request #2 cleanly -> now #3 can start for the second block
    gtxDeferreds[1].resolve({
      ok: true,
      status: 200,
      json: async () => [[['第一段译文', 'orig', null, null, 1]]],
    });
    await flushMicrotasks(12);
    env.advanceMs(600);
    await flushMicrotasks(8);
    assert.equal(gtxDeferreds.length, 3, 'After gen-1 request #2 completes, serialized request #3 should start');
    env.remove();
  }

  // Part 2: Evicting oldest thoughtTranslateCache key also evicts thoughtTranslateUiState key
  {
    const runtimeSrc = fs.readFileSync(path.join(ROOT, 'src', 'ui-runtime.js'), 'utf8');
    const fnMatch = runtimeSrc.match(/function setThoughtTranslateCache\([\s\S]*?\n  \}/);
    assert.ok(fnMatch, 'setThoughtTranslateCache must exist in ui-runtime.js');
    const thoughtTranslateCache = new Map();
    const thoughtTranslateUiState = new Map();
    const THOUGHT_TR_CACHE_LIMIT = 3;
    const schedulePersistThoughtTranslateCache = () => {};
    const setThoughtTranslateCache = new Function(
      'thoughtTranslateCache',
      'thoughtTranslateUiState',
      'THOUGHT_TR_CACHE_LIMIT',
      'schedulePersistThoughtTranslateCache',
      `${fnMatch[0]}; return setThoughtTranslateCache;`
    )(thoughtTranslateCache, thoughtTranslateUiState, THOUGHT_TR_CACHE_LIMIT, schedulePersistThoughtTranslateCache);

    for (let i = 1; i <= 4; i += 1) {
      const k = `zh-CN::k${i}`;
      setThoughtTranslateCache(k, { translatedText: `t${i}` });
      thoughtTranslateUiState.set(k, { translated: true, visible: true, bilingual: false });
    }
    assert.equal(thoughtTranslateCache.size, 3);
    assert.equal(thoughtTranslateCache.has('zh-CN::k1'), false);
    assert.equal(thoughtTranslateUiState.has('zh-CN::k1'), false, 'Evicted cache key must also be removed from thoughtTranslateUiState');
    assert.equal(thoughtTranslateUiState.has('zh-CN::k4'), true);
  }
});

// ── B2: Quota Auto-Retry v2 Type A Unmount/Remount 3-Step Backoff ───────────

test('B2: Type A banner unmount & remount during verifying preserves full +1m/+5m/+30m 3-step backoff ladder', () => {
  const env = createSimulatedRuntimeEnv({ language: 'zh-CN' });
  const dom = buildTypeAConversation(env);
  env.inject();

  const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
  const statusEl = env.doc.querySelector('.ag-cs-quota-chat-status');
  const input = wrap.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Attempt 1 fires at T = resetAt + 1m (120s)
  env.advanceMs(120_000);
  assert.equal(dom.retryBtn.clicks, 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

  // Host immediately unmounts old error banner + retryBtn; sync runs while detached
  dom.banner.remove();
  env.triggerSync();
  assert.equal(env.countActiveIntervals(), 1, 'Verifying Type A entry must survive sync when old banner unmounts');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

  // 2s later, host mounts a brand-new Type A banner + Retry button
  env.advanceMs(2000);
  const b2 = buildTypeABanner(env, dom.view);
  env.triggerSync();

  assert.equal(env.doc.querySelectorAll('.ag-cs-quota-retry-wrap').length, 1, 'Must adopt existing entry without duplicating widget');
  assert.equal(env.doc.querySelectorAll('.ag-cs-quota-chat-card').length, 1);
  assert.equal(b2.banner.getAttribute('data-ag-cs-quota-typea-hidden'), '1');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.equal(input.checked, true);
  assert.ok(statusEl.textContent.startsWith('第 2/3 次尝试 · '), `Expected Attempt 2/3, got: ${statusEl.textContent}`);

  // Attempt 2 fires at resetAt + 5m (~238s remaining) on the NEW retryBtn (b2.retryBtn)
  env.advanceMs(240_000);
  assert.equal(dom.retryBtn.clicks, 1, 'Old detached retryBtn must not be clicked again');
  assert.equal(b2.retryBtn.clicks, 1, 'Adopted new retryBtn2 must fire on Attempt 2');
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'verifying');

  // Host unmounts b2 and mounts b3 -> adopts and advances to Attempt 3/3 (+30m)
  b2.banner.remove();
  env.triggerSync();
  assert.equal(env.countActiveIntervals(), 1);
  env.advanceMs(2000);
  const b3 = buildTypeABanner(env, dom.view);
  env.triggerSync();

  assert.equal(env.doc.querySelectorAll('.ag-cs-quota-chat-card').length, 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
  assert.ok(statusEl.textContent.startsWith('第 3/3 次尝试 · '), `Expected Attempt 3/3, got: ${statusEl.textContent}`);

  // Attempt 3 fires at resetAt + 30m (~1496s remaining) on b3.retryBtn
  env.advanceMs(1_500_000);
  assert.equal(b3.retryBtn.clicks, 1, 'Adopted new retryBtn3 must fire on Attempt 3');

  // Host unmounts b3 and mounts b4 -> exhausts cleanly after 3rd attempt
  b3.banner.remove();
  env.advanceMs(2000);
  const b4 = buildTypeABanner(env, dom.view);
  env.triggerSync();

  assert.equal(env.doc.querySelectorAll('.ag-cs-quota-chat-card').length, 1);
  assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'idle');
  assert.equal(input.checked, false);
  assert.equal(env.countActiveIntervals(), 0);

  // Never fires a 4th time
  env.advanceMs(1_800_000);
  assert.equal(b4.retryBtn.clicks, 0);
  env.remove();
});

test('B2: Type A detached error-step failure honors awaitingCardUntil grace (adopts remounted banner and expires cleanly when absent)', () => {
  // Subtest 1: Error step arrives while detached -> armed Attempt 2/3 survives grace -> adopts new banner -> fires Attempt 2
  {
    const env = createSimulatedRuntimeEnv({ language: 'zh-CN' });
    const dom = buildTypeAConversation(env);
    env.inject();

    const wrap = env.doc.querySelector('.ag-cs-quota-retry-wrap');
    const statusEl = env.doc.querySelector('.ag-cs-quota-chat-status');
    const input = wrap.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    assert.equal(dom.retryBtn.clicks, 1);

    // Old banner unmounts AND new quota error step arrives BEFORE replacement banner renders
    dom.banner.remove();
    dom.stepRows.appendChild(env.makeEl('div', { text: '错误 个人配额已用尽，请升级订阅以提升额度上限。' }));

    // Tick sees hasNewErrorStep -> advances to armed Attempt 2/3 with awaitingCardUntil grace
    env.advanceMs(1000);
    env.triggerSync();
    assert.equal(env.countActiveIntervals(), 1, 'Detached armed Type A within awaitingCardUntil grace must survive sync');
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
    assert.ok(statusEl.textContent.startsWith('第 2/3 次尝试 · '));

    // Replacement banner arrives 3s later -> adopted seamlessly keeping Attempt 2/3
    env.advanceMs(3000);
    const b2 = buildTypeABanner(env, dom.view);
    env.triggerSync();
    assert.equal(env.doc.querySelectorAll('.ag-cs-quota-chat-card').length, 1);
    assert.equal(wrap.getAttribute('data-ag-cs-quota-retry'), 'armed');
    assert.ok(statusEl.textContent.startsWith('第 2/3 次尝试 · '));

    // Fires Attempt 2 at +5m
    env.advanceMs(240_000);
    assert.equal(b2.retryBtn.clicks, 1);
    env.remove();
  }

  // Subtest 2: If no replacement banner arrives before awaitingCardUntil (8s) expires, entry is cleaned up cleanly
  {
    const env = createSimulatedRuntimeEnv({ language: 'zh-CN' });
    const dom = buildTypeAConversation(env);
    env.inject();

    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    dom.banner.remove();
    dom.stepRows.appendChild(env.makeEl('div', { text: '错误 个人配额已用尽，请升级订阅以提升额度上限。' }));

    env.advanceMs(1000);
    assert.equal(env.countActiveIntervals(), 1);

    // Advance past 8s grace with no replacement banner
    env.advanceMs(9000);
    assert.equal(env.countActiveIntervals(), 0, 'Expired awaitingCardUntil must clean up detached Type A entry');
    assert.equal(env.doc.querySelectorAll('.ag-cs-quota-chat-card').length, 0);
    env.remove();
  }
});

// ── B3: Quota Type B Pre-Submit Editor Verification & Safe Rollback ─────────

test('B3: Type B aborts auto-submit and preserves user draft when user edits composer during async wait window', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  let dom;
  const enterEvents = [];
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
  dom.editor.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') enterEvents.push(ev);
  });
  env.inject();

  const input = env.doc.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Fire at T = 120s -> execCommand queues microtask insert
  env.advanceMs(120_000);
  await flushMicrotasks(2);

  // Before rAF/attemptSubmit fires, user types into the editor
  dom.editor.textContent = '';
  dom.editor.appendChild(env.makeEl('p', { text: '请继续，另外顺便帮我检查一下性能' }));

  env.advanceMs(500);
  await flushMicrotasks(4);

  assert.equal(dom.sendBtn.clicks, 0, 'Must NOT click Send when user edited draft during wait window');
  assert.equal(enterEvents.length, 0, 'Must NOT dispatch Enter when user edited draft');
  assert.equal(dom.editor.textContent, '请继续，另外顺便帮我检查一下性能', 'Must preserve user draft untouched');
  assert.equal(input.checked, false);
  assert.equal(env.countActiveIntervals(), 0);
  assert.equal(env.execCommands.some((c) => c.cmd === 'delete'), false, 'Must NOT delete user draft');
  env.remove();
});

test('B3: Type B aborts auto-submit when user inserts Lexical @mention or /btw slash token during wait window', async () => {
  for (const mode of ['lexical-btw-recipe', 'dom-decorator']) {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    let dom;
    let lexNodes = [];
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      onExecCommand(cmd, val, activeEl) {
        if (cmd === 'insertText' && activeEl === dom.editor) {
          Promise.resolve().then(() => {
            dom.editor.appendChild(env.makeEl('p', { text: val }));
            lexNodes = [{ type: 'text', text: val }];
            dom.sendBtn.style.display = '';
          });
          return true;
        }
        return false;
      },
    });
    dom = buildTypeBConversation(env);
    if (mode === 'lexical-btw-recipe') {
      dom.editor.__lexicalEditor = {
        getEditorState: () => ({
          toJSON: () => ({
            root: {
              type: 'root',
              children: [{ type: 'paragraph', children: lexNodes }],
            },
          }),
        }),
      };
    }
    env.inject();

    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    await flushMicrotasks(2);

    if (mode === 'lexical-btw-recipe') {
      // Simulate real Antigravity /btw slash token: contextScopeItemMention + trigger: '@' + recipe uri file:///btw
      lexNodes.push({
        type: 'contextScopeItemMention',
        trigger: '@',
        value: 'btw',
        data: { recipe: { uri: 'file:///btw' } },
      });
    } else {
      dom.editor.appendChild(env.makeEl('span', { attrs: { 'data-lexical-decorator': 'true' }, text: '/btw' }));
    }

    env.advanceMs(500);
    await flushMicrotasks(4);

    assert.equal(dom.sendBtn.clicks, 0, `[${mode}] must NOT submit when user inserted mention/slash token`);
    assert.equal(input.checked, false);
    assert.equal(env.execCommands.some((c) => c.cmd === 'delete'), false);
    env.remove();
  }
});

test('B3: Type B aborts without re-inserting or submitting when user clears committed prompt during retry window', async () => {
  const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
  let dom;
  let beforeInputCount = 0;
  const enterEvents = [];
  const env = createSimulatedRuntimeEnv({
    language: 'zh-CN',
    initialNow: now,
    onExecCommand(cmd, val, activeEl) {
      if (cmd === 'insertText' && activeEl === dom.editor) {
        Promise.resolve().then(() => {
          dom.editor.appendChild(env.makeEl('p', { text: val }));
          // Keep sendBtn hidden initially so attemptSubmit observes prompt and schedules 50ms retry
        });
        return true;
      }
      return false;
    },
  });
  dom = buildTypeBConversation(env);
  dom.editor.addEventListener('beforeinput', () => { beforeInputCount += 1; });
  dom.editor.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') enterEvents.push(ev);
  });
  env.inject();

  const input = env.doc.querySelector('.ag-cs-quota-retry-input');
  input.checked = true;
  input.dispatchEvent({ type: 'change' });

  // Fire at T = 120s, flush microtask + 16ms rAF so prompt is observed and 50ms retry is scheduled
  env.advanceMs(120_000);
  await flushMicrotasks(3);
  env.advanceMs(20);
  assert.equal(dom.editor.textContent, quotaRetryCore.getQuotaResumePrompt('zh-CN'));

  // User explicitly clears editor during 50ms retry wait
  dom.editor.textContent = '';

  env.advanceMs(600);
  await flushMicrotasks(4);

  assert.equal(dom.sendBtn.clicks, 0, 'Must NOT click Send after user cleared prompt');
  assert.equal(enterEvents.length, 0, 'Must NOT dispatch Enter after user cleared prompt');
  assert.equal(beforeInputCount, 0, 'Must NOT re-insert prompt via beforeinput after user cleared it');
  assert.equal(dom.editor.textContent, '');
  assert.equal(input.checked, false);
  env.remove();
});

test('B3: Enter fallback verifies unchanged prompt, and failure rollback clears editor ONLY when content still matches inserted prompt', async () => {
  // Subtest 1: Enter fallback blocked when user edits before final retry
  {
    const now = new Date(2026, 11, 3, 17, 0, 0, 0).getTime();
    let dom;
    const enterEvents = [];
    const env = createSimulatedRuntimeEnv({
      language: 'zh-CN',
      initialNow: now,
      onExecCommand(cmd, val, activeEl) {
        if (cmd === 'insertText' && activeEl === dom.editor) {
          Promise.resolve().then(() => {
            dom.editor.appendChild(env.makeEl('p', { text: val }));
          });
          return true;
        }
        return false;
      },
    });
    dom = buildTypeBConversation(env);
    dom.editor.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') enterEvents.push(ev);
    });
    env.inject();

    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    await flushMicrotasks(3);
    env.advanceMs(20); // rAF observed prompt, scheduled 50ms retry (sendBtn remains hidden)

    // User modifies draft before retries finish
    dom.editor.textContent = '';
    dom.editor.appendChild(env.makeEl('p', { text: '我自己写了一段新内容' }));

    env.advanceMs(600);
    await flushMicrotasks(4);

    assert.equal(enterEvents.length, 0, 'Enter fallback must NOT fire on modified user draft');
    assert.equal(dom.editor.textContent, '我自己写了一段新内容');
    assert.equal(env.execCommands.some((c) => c.cmd === 'delete'), false);
    env.remove();
  }

  // Subtest 2: Undeliverable submission rolls back inserted prompt ONLY when unchanged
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
          });
          return true;
        }
        if (cmd === 'delete' && activeEl === dom.editor) {
          dom.editor.textContent = '';
          return true;
        }
        return cmd === 'selectAll';
      },
    });
    dom = buildTypeBConversation(env);
    // Remove dispatchEvent to force the undeliverable-submission rollback branch
    dom.editor.dispatchEvent = null;
    env.inject();

    const input = env.doc.querySelector('.ag-cs-quota-retry-input');
    input.checked = true;
    input.dispatchEvent({ type: 'change' });

    env.advanceMs(120_000);
    await flushMicrotasks(3);
    env.advanceMs(600);
    await flushMicrotasks(4);

    assert.equal(env.execCommands.some((c) => c.cmd === 'delete'), true, 'Unchanged prompt must be rolled back on undeliverable failure');
    assert.equal(dom.editor.textContent, '');
    assert.equal(input.checked, false);
    env.remove();
  }
});
