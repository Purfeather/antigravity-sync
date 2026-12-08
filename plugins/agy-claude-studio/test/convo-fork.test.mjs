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
const forkCore = require('../src/fork-core.js');
const locales = require('../src/i18n-locales.js');

function createDomSandbox() {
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

  let docEl = null;

  function makeEl(tag, { id = '', className = '', attrs = {}, text = '' } = {}) {
    const classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const attrMap = new Map(Object.entries(attrs));
    const listeners = new Map();
    const styleProps = new Map();
    if (id) attrMap.set('id', id);

    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id,
      children: [],
      parentElement: null,
      _text: text,
      disabled: Boolean(attrMap.has('disabled')),
      get childNodes() {
        return this._text
          ? [{ nodeType: 3, nodeValue: this._text, textContent: this._text }, ...this.children]
          : this.children;
      },
      get childElementCount() {
        return this.children.length;
      },
      get firstElementChild() {
        return this.children[0] || null;
      },
      get lastElementChild() {
        return this.children[this.children.length - 1] || null;
      },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this._text + this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      set innerHTML(html) {
        this._innerHTML = String(html || '');
        this._text = '';
        this.children = [];
      },
      get innerHTML() {
        return this._innerHTML || '';
      },
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add(...cs) {
          for (const c of cs) if (c) classes.add(c);
        },
        remove(...cs) {
          for (const c of cs) classes.delete(c);
        },
        contains(c) {
          return classes.has(c);
        },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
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
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === docEl) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
      },
      get previousElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx > 0 ? this.parentElement.children[idx - 1] || null : null;
      },
      getAttribute(k) {
        if (k === 'disabled' && this.disabled && !attrMap.has('disabled')) return '';
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      getAttributeNames() {
        return Array.from(attrMap.keys());
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'disabled') this.disabled = true;
      },
      removeAttribute(k) {
        attrMap.delete(k);
        if (k === 'disabled') this.disabled = false;
      },
      hasAttribute(k) {
        if (k === 'disabled' && this.disabled) return true;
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
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      click() {
        if (this.disabled) return;
        const ev = { type: 'click', target: this, preventDefault() {}, stopPropagation() {} };
        for (const fn of [...(listeners.get('click') || [])]) fn(ev);
      },
      getBoundingClientRect() {
        return { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 };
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
        const walk = (node) => {
          for (const c of node.children) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
    };
    return el;
  }

  docEl = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body', { className: 'theme-light' });
  const rootEl = makeEl('div', { id: 'root' });
  body.appendChild(rootEl);
  docEl.append(head, body);

  const winListeners = new Map();
  const docListeners = new Map();
  const historyCalls = [];

  const document = {
    documentElement: docEl,
    head,
    body,
    readyState: 'complete',
    hidden: false,
    title: 'Antigravity',
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), remove() {} }),
    getElementById: (id) => docEl.querySelector(`#${id}`),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
  };

  class MockPopStateEvent {
    constructor(type) {
      this.type = type;
    }
  }

  const windowObj = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: {
      href: 'file:///antigravity/index.html',
      protocol: 'file:',
      pathname: '/c/11111111-2222-3333-4444-555555555555',
      search: '?project=proj-a',
      hash: '',
    },
    history: {
      pushState(state, title, url) {
        historyCalls.push({ state, title, url });
        const [p, rest] = String(url || '').split('?');
        windowObj.location.pathname = p;
        windowObj.location.search = rest ? '?' + rest.split('#')[0] : '';
      },
    },
    PopStateEvent: MockPopStateEvent,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    },
    getComputedStyle() {
      return {
        backgroundColor: 'rgb(255, 255, 255)',
        color: 'rgb(24, 24, 27)',
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        getPropertyValue: () => '',
      };
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: {
      _map: new Map(),
      getItem(k) {
        return this._map.has(k) ? this._map.get(k) : null;
      },
      setItem(k, v) {
        this._map.set(k, String(v));
      },
      removeItem(k) {
        this._map.delete(k);
      },
    },
  };

  const timers = new Set();
  const sandbox = {
    window: windowObj,
    document,
    globalThis: null,
    console,
    location: windowObj.location,
    navigator: { userAgent: 'Mozilla/5.0 Windows' },
    performance: { now: () => Date.now() },
    URLSearchParams,
    PopStateEvent: MockPopStateEvent,
    getComputedStyle: windowObj.getComputedStyle.bind(windowObj),
    localStorage: windowObj.localStorage,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb) => {
      const id = setTimeout(() => {
        timers.delete(id);
        cb(Date.now());
      }, 0);
      id.unref?.();
      timers.add(id);
      return id;
    },
    cancelAnimationFrame: (id) => {
      timers.delete(id);
      clearTimeout(id);
    },
    setTimeout: (cb, ms) => {
      const id = setTimeout(() => {
        timers.delete(id);
        cb();
      }, ms);
      id.unref?.();
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
      clearTimeout(id);
    },
    setInterval: (cb, ms) => {
      const id = setInterval(cb, ms);
      id.unref?.();
      timers.add(id);
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
      clearInterval(id);
    },
    cleanup() {
      try {
        windowObj.__agClaudeStudio?.destroy?.();
      } catch {}
      for (const id of timers) {
        clearTimeout(id);
        clearInterval(id);
      }
      timers.clear();
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  return { sandbox, window: windowObj, document, body, rootEl, docEl, makeEl, historyCalls, cleanup: sandbox.cleanup };
}

function buildConversationTurn(dom, {
  responseText = 'Here is the result.',
  steps = null,
  disabled = false,
  isRunning = false,
  isLatest = false,
  withNativeFork = false,
  nativeForkMode = 'label',
  inSubagent = false,
} = {}) {
  const turnWrap = dom.makeEl('div', { className: 'turn-wrap' });
  const respEl = dom.makeEl('div', {
    attrs: { 'data-testid': 'agent-response' },
    text: responseText,
  });
  const fs = dom.makeEl('fieldset', {
    attrs: disabled ? { 'aria-label': 'Response actions', disabled: '' } : { 'aria-label': 'Response actions' },
  });
  const toolbar = dom.makeEl('div', {
    attrs: { 'data-testid': 'cascade-system-message-toolbar' },
  });
  const outerRow = dom.makeEl('div', { className: '-mx-1 flex flex-wrap items-center' });
  const btnRow = dom.makeEl('div', { className: 'flex shrink-0 items-center' });
  const copyBtn = dom.makeEl('button', { attrs: { 'aria-label': 'Copy' } });
  const upBtn = dom.makeEl('button', { attrs: { 'aria-label': 'Good response' } });
  const downBtn = dom.makeEl('button', { attrs: { 'aria-label': 'Bad response' } });
  btnRow.appendChild(copyBtn);
  if (withNativeFork) {
    const nfBtn = dom.makeEl('button', {
      attrs: nativeForkMode === 'label' ? { 'aria-label': 'Fork Conversation' } : {},
    });
    if (nativeForkMode === 'icon') {
      nfBtn.appendChild(dom.makeEl('span', { attrs: { 'data-icon': 'fork_left' } }));
    } else if (nativeForkMode === 'text') {
      nfBtn.appendChild(dom.makeEl('span', { text: 'fork_left' }));
    }
    btnRow.appendChild(nfBtn);
  }
  btnRow.append(upBtn, downBtn);
  outerRow.appendChild(btnRow);
  toolbar.appendChild(outerRow);
  fs.appendChild(toolbar);
  turnWrap.append(respEl, fs);

  if (steps || isRunning || isLatest) {
    toolbar.__reactFiber$test = {
      memoizedProps: {
        ...(steps ? { steps } : {}),
        isRunning,
        isLatest,
      },
      return: null,
    };
  }

  if (inSubagent) {
    const subWrap = dom.makeEl('div', { attrs: { 'data-testid': 'subagent-tab-conversation' } });
    subWrap.appendChild(turnWrap);
    return { wrap: subWrap, respEl, fs, toolbar, btnRow, copyBtn };
  }
  return { wrap: turnWrap, respEl, fs, toolbar, btnRow, copyBtn };
}

test('fork-core: isNativeForkFlagEnabled and hasNativeForkButton detect host fork accurately', () => {
  assert.equal(forkCore.isNativeForkFlagEnabled(null), false);
  assert.equal(forkCore.isNativeForkFlagEnabled({}), false);
  assert.equal(forkCore.isNativeForkFlagEnabled({ get: () => ({ conversationForkingEnabled: false }) }), false);
  assert.equal(
    forkCore.isNativeForkFlagEnabled({ get: (k) => (k === 'conversationView' ? { conversationForkingEnabled: true } : null) }),
    true
  );
  assert.equal(
    forkCore.isNativeForkFlagEnabled({ get: () => { throw new Error('boom'); } }),
    false
  );

  const dom = createDomSandbox();
  const row = dom.makeEl('div');
  const ourBtn = dom.makeEl('button', { className: 'ag-cs-fork-btn', attrs: { 'aria-label': 'Fork conversation from here' } });
  const copyBtn = dom.makeEl('button', { attrs: { 'aria-label': 'Copy' } });
  row.append(copyBtn, ourBtn);
  assert.equal(forkCore.hasNativeForkButton(row), false, 'own .ag-cs-fork-btn must not trigger self-hide');

  const nativeLabelBtn = dom.makeEl('button', { attrs: { 'aria-label': 'Fork Conversation' } });
  row.appendChild(nativeLabelBtn);
  assert.equal(forkCore.hasNativeForkButton(row), true);

  nativeLabelBtn.remove();
  const iconBtn = dom.makeEl('button');
  iconBtn.appendChild(dom.makeEl('span', { attrs: { 'data-icon': 'fork_left' } }));
  row.appendChild(iconBtn);
  assert.equal(forkCore.hasNativeForkButton(row), true);

  iconBtn.remove();
  const jaBtn = dom.makeEl('button', { attrs: { 'aria-label': '会話を分岐' } });
  const optSpan = dom.makeEl('span', { attrs: { 'data-testid': 'fork-target-option' } });
  row.append(jaBtn, optSpan);
  assert.equal(forkCore.hasNativeForkButton(row), true);
});

test('fork-core: extractStepIndexFromSteps, Fiber, and Trajectory fallbacks resolve exact stepIndex', () => {
  assert.equal(forkCore.extractStepIndexFromSteps([]), -1);
  assert.equal(
    forkCore.extractStepIndexFromSteps([
      { metadata: { sourceTrajectoryStepInfo: { stepIndex: 2 } } },
      { metadata: { sourceTrajectoryStepInfo: { stepIndex: 7 } } },
      { metadata: {} },
    ]),
    7
  );
  assert.equal(forkCore.extractStepIndexFromSteps([{ stepIndex: 4 }]), 4);

  const dom = createDomSandbox();
  const cv = dom.makeEl('div', { attrs: { 'data-testid': 'conversation-view' } });
  const r1 = dom.makeEl('div', { attrs: { 'data-testid': 'agent-response' }, text: 'Alpha answer from step 3' });
  const r2 = dom.makeEl('div', { attrs: { 'data-testid': 'agent-response' }, text: 'Beta answer from step 9' });
  const t1 = dom.makeEl('div');
  const t2 = dom.makeEl('div');
  cv.append(r1, t1, r2, t2);
  dom.body.appendChild(cv);

  // 1. Direct mjd.steps on anchor fiber
  t1.__reactFiber$test = {
    memoizedProps: { steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 3 } } }] },
    return: null,
  };
  assert.equal(forkCore.extractStepIndexFromFiber(t1, r1, dom.document), 3);

  // 2. mp.step fallback on response fiber
  const t3 = dom.makeEl('div');
  const r3 = dom.makeEl('div', { attrs: { 'data-testid': 'agent-response' }, text: 'Gamma' });
  r3.__reactFiber$test = {
    memoizedProps: { step: { metadata: { sourceTrajectoryStepInfo: { stepIndex: 12 } } } },
    return: null,
  };
  assert.equal(forkCore.extractStepIndexFromFiber(t3, r3, dom.document), 12);

  // 3. trajectorySteps alignment fallback
  const trajSteps = [
    { step: { case: 'userInput', value: {} }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 0 } } },
    { step: { case: 'plannerResponse', value: { response: 'Alpha answer from step 3' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 3 } } },
    { step: { case: 'userInput', value: {} }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 5 } } },
    { step: { case: 'plannerResponse', value: { response: 'Beta answer from step 9' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 9 } } },
  ];
  t2.__reactFiber$test = { memoizedProps: { trajectorySteps: trajSteps }, return: null };
  assert.equal(forkCore.extractStepIndexFromFiber(t2, r2, dom.document), 9);

  // 4. Trajectory RPC fallback
  assert.equal(
    forkCore.extractStepIndexFromTrajectory({ trajectory: { steps: trajSteps } }, r1, dom.document),
    3
  );
});

test('fork-core: buildForkPayload, extractNewCascadeId, classifyForkError, and navigateToForkedConversation', async () => {
  assert.deepEqual(forkCore.buildForkPayload('cid-12345678', 5), {
    sourceCascadeId: 'cid-12345678',
    targetForkWorkspace: 1,
    forkAtStepIndex: 5,
  });
  assert.deepEqual(forkCore.buildForkPayload('cid-12345678', -1), {
    sourceCascadeId: 'cid-12345678',
    targetForkWorkspace: 1,
  });

  assert.equal(forkCore.extractNewCascadeId({ newCascadeId: 'abc-123' }), 'abc-123');
  assert.equal(forkCore.extractNewCascadeId({ cascadeId: 'def-456' }), 'def-456');
  assert.equal(forkCore.extractNewCascadeId('ghi-789'), 'ghi-789');
  assert.equal(forkCore.extractNewCascadeId(null), '');

  assert.equal(
    forkCore.classifyForkError(new Error('Forking conversations with subagent calls is not supported yet')),
    'subagent'
  );
  assert.equal(forkCore.classifyForkError(new Error('The server returned no conversation to fork into.')), 'no_target');
  assert.equal(forkCore.classifyForkError(Object.assign(new Error('empty'), { code: 'no_target' })), 'no_target');
  assert.equal(forkCore.classifyForkError(new Error('network timeout')), 'generic');

  // 1. Primary TanStack Router navigate
  const navCalls = [];
  const dom = createDomSandbox();
  const ok1 = await forkCore.navigateToForkedConversation({
    router: {
      routesByPath: {},
      async navigate(opts) {
        navCalls.push(opts);
      },
    },
    newCascadeId: 'new-cid-001',
    newProjectId: 'proj-new',
    win: dom.window,
  });
  assert.equal(ok1, true);
  assert.equal(navCalls.length, 1);
  assert.equal(navCalls[0].to, '/c/$cascadeId');
  assert.deepEqual(navCalls[0].params, { cascadeId: 'new-cid-001' });
  assert.deepEqual(navCalls[0].search({ foo: 'bar' }), { foo: 'bar', project: 'proj-new' });

  // 2. Router path fallback when route-id navigate rejects
  const fallbackNavCalls = [];
  const ok2 = await forkCore.navigateToForkedConversation({
    router: {
      routesByPath: {},
      async navigate(opts) {
        fallbackNavCalls.push(opts);
        if (opts.to === '/c/$cascadeId') throw new Error('unknown route');
      },
    },
    newCascadeId: 'new-cid-002',
    win: dom.window,
  });
  assert.equal(ok2, true);
  assert.equal(fallbackNavCalls.length, 2);
  assert.equal(fallbackNavCalls[1].to, '/c/new-cid-002');

  // 3. history.pushState + popstate fallback when router is absent or throws
  let popEvents = 0;
  dom.window.addEventListener('popstate', () => {
    popEvents += 1;
  });
  const ok3 = await forkCore.navigateToForkedConversation({
    router: {
      async navigate() {
        throw new Error('router unavailable');
      },
    },
    newCascadeId: 'new-cid-003',
    newProjectId: 'proj-z',
    win: dom.window,
  });
  assert.equal(ok3, true);
  assert.equal(dom.historyCalls.length, 1);
  assert.equal(dom.historyCalls[0].url, '/c/new-cid-003?project=proj-z');
  assert.equal(popEvents, 1);
});

test('runtime integration: mounts fork button, enforces guards & auto-hide, handles in-flight click + navigation, and cleans up', async () => {
  const dom = createDomSandbox();
  const forkCalls = [];
  const navCalls = [];
  let resolveFork = null;
  let flagEnabled = false;
  let battleMode = false;
  let forkCapable = true;

  const svc = {
    async forkConversation(payload) {
      forkCalls.push(payload);
      return new Promise((resolve) => {
        resolveFork = resolve;
      });
    },
    async getCascadeTrajectory() {
      return { trajectory: { steps: [] } };
    },
  };
  const router = {
    routesByPath: {},
    async navigate(opts) {
      navCalls.push(opts);
    },
  };

  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'source-cid-9999' },
  });
  cv.__reactFiber$test = {
    memoizedProps: { value: svc },
    dependencies: {
      firstContext: {
        memoizedValue: router,
        next: {
          memoizedValue: {
            get: (k) => (k === 'conversationView' ? { conversationForkingEnabled: flagEnabled } : null),
          },
          next: {
            memoizedValue: {
              get isBattleConversation() {
                return battleMode;
              },
              get capabilities() {
                return { fork: forkCapable };
              },
            },
            next: null,
          },
        },
      },
    },
    return: null,
  };

  const completedTurn = buildConversationTurn(dom, {
    responseText: 'Completed answer',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 6 } } }],
  });
  const streamingTurn = buildConversationTurn(dom, {
    responseText: 'Streaming answer',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 8 } } }],
    disabled: true,
    isRunning: true,
    isLatest: true,
  });
  const subagentTurn = buildConversationTurn(dom, {
    responseText: 'Subagent answer',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 2 } } }],
    inSubagent: true,
  });
  const nativeTurn = buildConversationTurn(dom, {
    responseText: 'Native fork already present',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 4 } } }],
    withNativeFork: true,
  });

  cv.append(completedTurn.wrap, streamingTurn.wrap, subagentTurn.wrap, nativeTurn.wrap);
  dom.rootEl.appendChild(cv);

  try {
    const res = vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    assert.equal(res.status, 'ok');

    // Only completedTurn should get .ag-cs-fork-btn, inserted right after Copy button
    const allForkBtns = dom.document.querySelectorAll('.ag-cs-fork-btn');
    assert.equal(allForkBtns.length, 1);
    assert.equal(completedTurn.btnRow.children[0], completedTurn.copyBtn);
    assert.equal(completedTurn.btnRow.children[1], allForkBtns[0]);
    assert.equal(allForkBtns[0].getAttribute('aria-label'), 'Fork conversation');
    assert.equal(allForkBtns[0].getAttribute('title'), 'Fork conversation from here');
    assert.equal(streamingTurn.btnRow.querySelector('.ag-cs-fork-btn'), null);
    assert.equal(subagentTurn.btnRow.querySelector('.ag-cs-fork-btn'), null);
    assert.equal(nativeTurn.btnRow.querySelector('.ag-cs-fork-btn'), null);

    // Language switch updates existing button label and title
    dom.window.__agClaudeStudio.refreshConfig({ language: 'zh-CN' });
    assert.equal(allForkBtns[0].getAttribute('aria-label'), '分支会话');
    assert.equal(allForkBtns[0].getAttribute('title'), '从此回复创建分支会话');

    // Click triggers forkConversation & in-flight lock prevents duplicate calls
    const btn = allForkBtns[0];
    btn.click();
    btn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(forkCalls.length, 1);
    assert.deepEqual({ ...forkCalls[0] }, {
      sourceCascadeId: 'source-cid-9999',
      forkAtStepIndex: 6,
      targetForkWorkspace: 1,
    });
    assert.equal(btn.disabled, true);
    assert.equal(btn.getAttribute('aria-busy'), 'true');
    assert.equal(btn.classList.contains('is-loading'), true);

    resolveFork({ newCascadeId: 'forked-cid-1234', newProjectId: 'proj-forked' });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(btn.disabled, false);
    assert.equal(btn.hasAttribute('aria-busy'), false);
    assert.equal(navCalls.length, 1);
    assert.equal(navCalls[0].params.cascadeId, 'forked-cid-1234');
    assert.ok(dom.document.querySelector('.ag-cs-fork-toast'), 'success toast should be visible');

    // Read-only native flag enabled -> auto-hides our button
    flagEnabled = true;
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0);

    // Reset flag, test battle conversation hide
    flagEnabled = false;
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 1);
    battleMode = true;
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0);

    // Reset battleMode, test capabilities.fork === false hide
    battleMode = false;
    forkCapable = false;
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0);

    // Restore capability, then hot-disable conversationFork
    forkCapable = true;
    dom.window.__agClaudeStudio.refreshConfig({ conversationFork: true });
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 1);
    dom.window.__agClaudeStudio.refreshConfig({ conversationFork: false });
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0);
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-toast').length, 0);

    // Re-enable and run REMOVE_EXPRESSION -> complete teardown
    dom.window.__agClaudeStudio.refreshConfig({ conversationFork: true });
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 1);
    vm.runInNewContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0);
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-toast').length, 0);
    assert.equal(dom.sandbox.__agCsForkCore, undefined);
  } finally {
    dom.cleanup();
  }
});

test('runtime integration: subagent fork error displays localized error toast', async () => {
  const dom = createDomSandbox();
  const svc = {
    async forkConversation() {
      throw new Error('Forking conversation with subagent is not supported');
    },
  };
  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'source-cid-sub' },
  });
  cv.__reactFiber$test = { memoizedProps: { value: svc }, return: null };
  const turn = buildConversationTurn(dom, {
    responseText: 'Subagent invoked earlier',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 10 } } }],
  });
  cv.appendChild(turn.wrap);
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'zh-CN' }), dom.sandbox);
    const btn = dom.document.querySelector('.ag-cs-fork-btn');
    assert.ok(btn);
    btn.click();
    await new Promise((r) => setTimeout(r, 20));
    const toast = dom.document.querySelector('.ag-cs-fork-toast.is-error');
    assert.ok(toast, 'error toast must appear');
    assert.equal(toast.textContent, locales.getUiStrings('zh-CN').forkSubagentUnsupported);
  } finally {
    dom.cleanup();
  }
});

test('runtime integration: falls back to sibling action row and getCascadeTrajectory when toolbar testid or Fiber steps are absent', async () => {
  const dom = createDomSandbox();
  const forkCalls = [];
  const trajCalls = [];
  const svc = {
    async getCascadeTrajectory(req) {
      trajCalls.push(req);
      return {
        trajectory: {
          steps: [
            { step: { case: 'userInput', value: {} }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 1 } } },
            {
              step: { case: 'plannerResponse', value: { response: 'Fallback trajectory reply text' } },
              metadata: { sourceTrajectoryStepInfo: { stepIndex: 4 } },
            },
          ],
        },
      };
    },
    async forkConversation(payload) {
      forkCalls.push(payload);
      return { newCascadeId: 'cid-fallback-nav' };
    },
  };

  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'source-cid-traj' },
  });
  cv.__reactFiber$test = { memoizedProps: { value: svc }, return: null };

  const turn = dom.makeEl('div', { className: 'turn-fallback' });
  const resp = dom.makeEl('div', {
    attrs: { 'data-testid': 'agent-response' },
    text: 'Fallback trajectory reply text',
  });
  const btnRow = dom.makeEl('div', { className: 'flex shrink-0 items-center' });
  btnRow.append(
    dom.makeEl('button', { attrs: { 'aria-label': 'Copy' } }),
    dom.makeEl('button', { attrs: { 'aria-label': 'Good response' } })
  );
  turn.append(resp, btnRow);
  cv.appendChild(turn);
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    const btn = btnRow.querySelector('.ag-cs-fork-btn');
    assert.ok(btn, 'fallback row with 2+ native buttons should receive fork button');
    btn.click();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(trajCalls.length, 1);
    assert.deepEqual({ ...trajCalls[0] }, { cascadeId: 'source-cid-traj' });
    assert.equal(forkCalls.length, 1);
    assert.deepEqual({ ...forkCalls[0] }, {
      sourceCascadeId: 'source-cid-traj',
      forkAtStepIndex: 4,
      targetForkWorkspace: 1,
    });
    assert.equal(dom.historyCalls.at(-1)?.url, '/c/cid-fallback-nav?project=proj-a');
  } finally {
    dom.cleanup();
  }
});

test('regression: partial history text mismatch returns -1 and refuses unindexed fork on historical turns', async () => {
  const dom = createDomSandbox();
  const trajSteps = [
    { step: { case: 'userInput', value: {} }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 0 } } },
    { step: { case: 'plannerResponse', value: { response: 'Early answer one' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 1 } } },
    { step: { case: 'userInput', value: {} }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 2 } } },
    { step: { case: 'plannerResponse', value: { response: 'Latest answer two' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 5 } } },
  ];
  const forkCalls = [];
  const svc = {
    async getCascadeTrajectory() {
      return { trajectory: { steps: trajSteps } };
    },
    async forkConversation(payload) {
      forkCalls.push(payload);
      return { newCascadeId: 'cid-should-not-happen' };
    },
  };

  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'source-cid-partial' },
  });
  cv.__reactFiber$test = { memoizedProps: { value: svc }, return: null };

  // Mount two responses whose text matches NEITHER trajectory step (e.g. virtualized/partial mismatch)
  const histTurn = buildConversationTurn(dom, {
    responseText: 'Unmatched historical snippet A',
    isLatest: false,
  });
  const latestTurn = buildConversationTurn(dom, {
    responseText: 'Latest answer two',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 5 } } }],
    isLatest: true,
  });
  cv.append(histTurn.wrap, latestTurn.wrap);
  dom.rootEl.appendChild(cv);

  // Direct unit check on mismatched trajectory alignment
  assert.equal(
    forkCore.extractStepIndexFromTrajectory({ trajectory: { steps: trajSteps } }, histTurn.respEl, dom.document),
    -1,
    'mismatched partial DOM must return -1 instead of guessing reverse index'
  );

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    const histBtn = histTurn.btnRow.querySelector('.ag-cs-fork-btn');
    assert.ok(histBtn);
    histBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(forkCalls.length, 0, 'historical turn with stepIndex=-1 must NOT invoke forkConversation');
    const toast = dom.document.querySelector('.ag-cs-fork-toast.is-error');
    assert.ok(toast);
    assert.equal(toast.textContent, locales.getUiStrings('en').forkUnavailable);
  } finally {
    dom.cleanup();
  }
});

test('regression: mid-flight state change aborts forkConversation, and forkRequestGen ignores stale RPC', async () => {
  const dom = createDomSandbox();
  let resolveTraj = null;
  let resolveFork = null;
  const forkCalls = [];
  const navCalls = [];
  const svc = {
    async getCascadeTrajectory() {
      return new Promise((r) => {
        resolveTraj = r;
      });
    },
    async forkConversation(payload) {
      forkCalls.push(payload);
      return new Promise((r) => {
        resolveFork = r;
      });
    },
  };
  const router = {
    routesByPath: {},
    async navigate(opts) {
      navCalls.push(opts);
    },
  };

  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'source-cid-midflight' },
  });
  cv.__reactFiber$test = {
    memoizedProps: { value: svc },
    dependencies: { firstContext: { memoizedValue: router, next: null } },
    return: null,
  };

  // Turn 1: no Fiber steps so it hits getCascadeTrajectory; becomes disabled while awaiting trajectory
  const turn1 = buildConversationTurn(dom, {
    responseText: 'Turn without fiber steps',
    isLatest: true,
  });
  const turn2 = buildConversationTurn(dom, {
    responseText: 'Turn with fiber steps',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 11 } } }],
    isLatest: true,
  });
  cv.append(turn1.wrap, turn2.wrap);
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    const btn1 = turn1.btnRow.querySelector('.ag-cs-fork-btn');
    btn1.click();
    await new Promise((r) => setTimeout(r, 10));
    // Mutate conversationId mid-flight before getCascadeTrajectory resolves
    cv.setAttribute('data-cascade-id', 'switched-cid-other');
    resolveTraj({
      trajectory: {
        steps: [
          { step: { case: 'plannerResponse', value: { response: 'Turn without fiber steps' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 3 } } },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(forkCalls.length, 0, 'cascadeId switch during getCascadeTrajectory must abort forkConversation');

    // Now test forkRequestGen across off -> on toggle while forkConversation is in-flight
    const btn2 = turn2.btnRow.querySelector('.ag-cs-fork-btn');
    btn2.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(forkCalls.length, 1);

    // Hot-disable and re-enable while RPC #1 is still pending
    dom.window.__agClaudeStudio.refreshConfig({ conversationFork: false });
    dom.window.__agClaudeStudio.refreshConfig({ conversationFork: true });
    const freshBtn2 = turn2.btnRow.querySelector('.ag-cs-fork-btn');
    assert.ok(freshBtn2);
    assert.equal(freshBtn2.disabled, false, 'fresh button after off->on must not be locked');

    // Resolve stale RPC #1 -> must NOT navigate or show stale toast
    resolveFork({ newCascadeId: 'stale-cid-should-ignore' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(navCalls.length, 0, 'stale RPC must not navigate');
    assert.equal(dom.document.querySelector('.ag-cs-fork-toast'), null, 'stale RPC must not show toast');
  } finally {
    dom.cleanup();
  }
});

test('regression: Battle store state and remoteConversationCapabilities hide button, 5-lang native dedup, and needRouter=false skips DFS', () => {
  // 1. 5-lang native Fork labels & stable host attributes
  const domDedup = createDomSandbox();
  for (const attrs of [
    { 'aria-label': 'Fork Conversation' },
    { 'aria-label': '分支對話' },
    { 'aria-label': '分叉会话' },
    { 'aria-label': 'フォーク' },
    { 'data-tooltip-id': 'fork-r1' },
    { 'data-testid': 'fork-conversation-btn' },
  ]) {
    const row = domDedup.makeEl('div');
    row.appendChild(domDedup.makeEl('button', { attrs }));
    assert.equal(forkCore.hasNativeForkButton(row), true, `must detect native fork for ${JSON.stringify(attrs)}`);
  }

  // 2. needRouter: false avoids #root DFS when svc is already known, and checks __TSR_ROUTER__ before DFS
  const rootWrap = domDedup.makeEl('div', { id: 'root' });
  const svcObj = { forkConversation: async () => ({}) };
  const fakeRouter = { navigate: async () => {}, routesByPath: {} };
  let childVisited = 0;
  const anchor = domDedup.makeEl('div');
  anchor.__reactFiber$test = { memoizedProps: { value: svcObj }, return: null };
  rootWrap.__reactFiber$test = {
    memoizedProps: {},
    get child() {
      childVisited += 1;
      return { memoizedProps: { value: fakeRouter }, child: null, sibling: null };
    },
    return: null,
  };
  domDedup.body.append(rootWrap, anchor);
  const ctxNoRouter = forkCore.inspectHostForkContext(anchor, domDedup.document, domDedup.window, { needRouter: false });
  assert.equal(ctxNoRouter.forkCapable, true);
  assert.equal(childVisited, 0, 'needRouter: false must skip #root DFS when svc is present');

  domDedup.window.__TSR_ROUTER__ = fakeRouter;
  const ctxTsr = forkCore.inspectHostForkContext(anchor, domDedup.document, domDedup.window, { needRouter: true });
  assert.equal(ctxTsr.router, fakeRouter);
  assert.equal(childVisited, 0, '__TSR_ROUTER__ must short-circuit #root DFS');

  // 3. Battle & remoteConversationCapabilities via Redux store
  const dom = createDomSandbox();
  const storeState = {
    trajectorySummaries: {
      summaries: {
        'cid-battle-arm': { trajectoryMetadata: { isBattleModeFork: true }, cloud: false },
        'cid-cloud-blocked': { cloud: true },
        'cid-backend-remote': { backendType: 2 },
        'cid-local-ok': { cloud: false },
        'cid-desktop-undef': {},
      },
    },
  };
  const store = { getState: () => storeState };
  const featureFlags = {
    get: (k) => {
      if (k === 'conversationView') return { conversationForkingEnabled: false };
      if (k === 'remoteConversationCapabilities') return { fork: false };
      return undefined;
    },
  };
  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'cid-battle-arm' },
  });
  cv.__reactFiber$test = {
    memoizedProps: { value: { forkConversation: async () => ({}) } },
    dependencies: {
      firstContext: {
        memoizedValue: { store },
        next: { memoizedValue: featureFlags, next: null },
      },
    },
    return: null,
  };
  const turn = buildConversationTurn(dom, {
    responseText: 'Hello',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 1 } } }],
  });
  cv.appendChild(turn.wrap);
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0, 'Battle conversation from store must hide fork button');

    cv.setAttribute('data-cascade-id', 'cid-cloud-blocked');
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0, 'Cloud conversation with remoteConversationCapabilities.fork=false must hide fork button');

    cv.setAttribute('data-cascade-id', 'cid-backend-remote');
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 0, 'Remote backendType=2 conversation must hide fork button');

    cv.setAttribute('data-cascade-id', 'cid-local-ok');
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 1, 'Confirmed local conversation must still show fork button');

    cv.setAttribute('data-cascade-id', 'cid-desktop-undef');
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 1, 'Desktop local conversation with summary.cloud===undefined must keep fork button even when remoteConversationCapabilities.fork===false');

    cv.setAttribute('data-cascade-id', 'cid-new-unsaved');
    dom.window.__agClaudeStudio.refreshConfig({});
    assert.equal(dom.document.querySelectorAll('.ag-cs-fork-btn').length, 1, 'Desktop conversation without summary entry must default to local and keep fork button');
  } finally {
    dom.cleanup();
  }

  // 4. Shared prefix on partially mounted DOM: exact full text wins (step 2, not 8); ambiguous prefix returns -1
  const domPrefix = createDomSandbox();
  const sharedPrefix = 'Shared response prefix 1234567890 — ';
  const trajShared = {
    trajectory: {
      steps: [
        { step: { case: 'plannerResponse', value: { response: sharedPrefix + 'historical alpha ending.' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 2 } } },
        { step: { case: 'plannerResponse', value: { response: sharedPrefix + 'latest beta ending.' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 8 } } },
      ],
    },
  };
  const partialWrap = domPrefix.makeEl('div', { attrs: { 'data-testid': 'conversation-view' } });
  const partialResp = domPrefix.makeEl('div', {
    attrs: { 'data-testid': 'agent-response' },
    text: sharedPrefix + 'historical alpha ending.',
  });
  partialWrap.appendChild(partialResp);
  domPrefix.body.appendChild(partialWrap);
  assert.equal(
    forkCore.extractStepIndexFromTrajectory(trajShared, partialResp, domPrefix.document),
    2,
    'full normalized text must match step 2 instead of latest step 8 sharing a 20-char prefix'
  );

  const ambiguousResp = domPrefix.makeEl('div', {
    attrs: { 'data-testid': 'agent-response' },
    text: sharedPrefix.trim(),
  });
  partialResp.remove();
  partialWrap.appendChild(ambiguousResp);
  assert.equal(
    forkCore.extractStepIndexFromTrajectory(trajShared, ambiguousResp, domPrefix.document),
    -1,
    'ambiguous shared prefix across multiple steps must return -1'
  );

  // Even when mounted DOM count equals trajectory reply count, ambiguous shared prefix must still return -1
  const ambiguousResp2 = domPrefix.makeEl('div', {
    attrs: { 'data-testid': 'agent-response' },
    text: sharedPrefix.trim(),
  });
  partialWrap.appendChild(ambiguousResp2);
  assert.equal(
    forkCore.extractStepIndexFromTrajectory(trajShared, ambiguousResp2, domPrefix.document),
    -1,
    'ambiguous shared prefix must return -1 even when mounted count equals trajectory count'
  );
});

test('regression: unknown Fiber isLatest on partially mounted turn aborts instead of omitting forkAtStepIndex', async () => {
  const dom = createDomSandbox();
  const forkCalls = [];
  const svc = {
    async getCascadeTrajectory() {
      return {
        trajectory: {
          steps: [
            { step: { case: 'plannerResponse', value: { response: 'Shared prefix text alpha' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 2 } } },
            { step: { case: 'plannerResponse', value: { response: 'Shared prefix text beta' } }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 8 } } },
          ],
        },
      };
    },
    async forkConversation(payload) {
      forkCalls.push(payload);
      return { newCascadeId: 'should-not-happen' };
    },
  };
  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'cid-partial-unknown-latest' },
  });
  cv.__reactFiber$test = { memoizedProps: { value: svc }, return: null };
  // Only one mounted turn, NO Fiber steps, NO Fiber isLatest, ambiguous text
  const turn = buildConversationTurn(dom, { responseText: 'Shared prefix text' });
  cv.appendChild(turn.wrap);
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    const btn = turn.btnRow.querySelector('.ag-cs-fork-btn');
    assert.ok(btn);
    btn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(forkCalls.length, 0, 'must not call forkConversation without confirmed stepIndex or explicit Fiber isLatest');
    const toast = dom.document.querySelector('.ag-cs-fork-toast');
    assert.ok(toast && toast.classList.contains('is-error'), 'must show error toast when stepIndex cannot be confirmed');
  } finally {
    dom.cleanup();
  }
});

test('wiring & CSS hygiene: RUNTIME_PARTS, config schema, locales, MutationObserver disabled filter, and zero forbidden :has() selectors', () => {
  assert.equal(cdp.DEFAULT_CONFIG.conversationFork, true);
  assert.equal(cdp.CONFIG_VALIDATORS.conversationFork, 'boolean');
  assert.equal(cdp.validateConfigSetting('conversationFork', true), true);
  assert.equal(cdp.validateConfigSetting('conversationFork', false), true);
  assert.equal(cdp.validateConfigSetting('conversationFork', 'yes'), false);
  assert.equal(cdp.sanitizeConfig({ conversationFork: false }).conversationFork, false);

  const forkIdx = cdp.RUNTIME_PARTS.indexOf('fork-core.js');
  const runtimeIdx = cdp.RUNTIME_PARTS.indexOf('ui-runtime.js');
  assert.ok(forkIdx >= 0 && runtimeIdx > forkIdx, 'fork-core.js must precede ui-runtime.js in RUNTIME_PARTS');
  assert.ok(cdp.REMOVE_EXPRESSION.includes('__agCsForkCore'));

  const exampleCfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'config.example.json'), 'utf8'));
  assert.equal(exampleCfg.conversationFork, true);

  for (const lang of ['zh-CN', 'zh-TW', 'yue', 'en', 'ja']) {
    const ui = locales.getUiStrings(lang);
    for (const key of [
      'forkBtnTitle',
      'forkBtnLabel',
      'forkCreating',
      'forkCreated',
      'forkUnavailable',
      'forkSubagentUnsupported',
      'forkFailed',
    ]) {
      assert.ok(typeof ui[key] === 'string' && ui[key].length > 0, `${lang}.${key} must be non-empty`);
    }
  }

  const styleCss = cdp.readCss();
  const styleNoComments = styleCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/(?:^|[\s,{])(?:\*|div|span|button):has\(/m.test(styleNoComments), false, 'style.css must not use unanchored/wildcard :has()');
  assert.equal(/:has\([^)]*\[role=/.test(styleNoComments), false, 'style.css must not use :has([role=...])');
  assert.equal(/:has\([^)]*\*/.test(styleNoComments), false, 'style.css must not use wildcard inside :has()');
  assert.ok(styleCss.includes('.ag-cs-fork-btn'));
  assert.ok(styleCss.includes('.ag-cs-fork-toast'));

  const uiRuntime = cdp.readRuntimeBundle();
  assert.match(uiRuntime, /attributeFilter:\s*\[[^\]]*'disabled'[^\]]*\]/, 'observer attributeFilter must include disabled');
  assert.ok(styleCss.includes('[data-ag-cs-forked-title="1"]::before'));
  for (const lang of ['zh-CN', 'zh-TW', 'yue', 'en', 'ja']) {
    const ui = locales.getUiStrings(lang);
    assert.ok(typeof ui.forkedBadgeTooltip === 'string' && ui.forkedBadgeTooltip.length > 0);
    assert.ok(typeof ui.forkedFromTitle === 'function' && ui.forkedFromTitle('Demo').includes('Demo'));
  }
});

test('fork-core: buildForkedTitle & renameForkedConversation deduplicate and retry cleanly', async () => {
  assert.equal(forkCore.buildForkedTitle(''), '');
  assert.equal(forkCore.buildForkedTitle('   '), '');
  assert.equal(forkCore.buildForkedTitle('build'), 'build (Fork)');
  assert.equal(forkCore.buildForkedTitle('build (Fork)'), 'build (Fork 2)');
  assert.equal(forkCore.buildForkedTitle('build (Fork 2)'), 'build (Fork 3)');
  assert.equal(
    forkCore.buildForkedTitle('build', ['build', 'build (Fork)', 'build (Fork 2)']),
    'build (Fork 3)'
  );
  assert.equal(
    forkCore.buildForkedTitle('Build', ['build (fork)']),
    'Build (Fork 2)'
  );

  // Success on first attempt
  const calls = [];
  const svcOk = {
    async updateConversationAnnotations(cid, ann, merge) {
      calls.push({ cid, ann, merge });
    },
  };
  const r1 = await forkCore.renameForkedConversation({
    svc: svcOk,
    newCascadeId: 'cid-new-1',
    sourceTitle: 'build',
    existingTitles: ['build'],
    retryDelayMs: 0,
  });
  assert.deepEqual(r1, { ok: true, title: 'build (Fork)' });
  assert.deepEqual(calls, [{ cid: 'cid-new-1', ann: { title: 'build (Fork)' }, merge: true }]);

  // Transient error then retry succeeds
  let attempt = 0;
  const svcRetry = {
    async updateConversationAnnotations() {
      attempt += 1;
      if (attempt === 1) throw new Error('not indexed yet');
    },
  };
  const r2 = await forkCore.renameForkedConversation({
    svc: svcRetry,
    newCascadeId: 'cid-new-2',
    sourceTitle: 'build (Fork)',
    retryDelayMs: 1,
  });
  assert.deepEqual(r2, { ok: true, title: 'build (Fork 2)' });
  assert.equal(attempt, 2);

  // Permanent failure never throws
  const svcFail = {
    async updateConversationAnnotations() {
      throw new Error('rpc down');
    },
  };
  const r3 = await forkCore.renameForkedConversation({
    svc: svcFail,
    newCascadeId: 'cid-new-3',
    sourceTitle: 'build',
    retryDelayMs: 0,
  });
  assert.deepEqual(r3, { ok: false, title: 'build (Fork)' });
});

test('fork-core: extractForkLineageMap & formatForkParentTooltip resolve lineage and skip battle forks', () => {
  const storeState = {
    trajectorySummaries: {
      summaries: {
        'cid-root': { summary: '安装器减负', annotations: {} },
        'cid-child': {
          summary: 'build',
          annotations: { title: 'build (Fork)' },
          forkParentConversationId: 'cid-root',
        },
        'cid-orphan': {
          summary: 'orphan',
          forkParentConversationId: 'cid-deleted',
        },
        'cid-battle': {
          summary: 'battle branch',
          forkParentConversationId: 'cid-root',
          trajectoryMetadata: { isBattleModeFork: true },
        },
      },
      externalSummaries: {
        'cid-ext-child': {
          summary: 'ext fork',
          forkParentConversationId: 'cid-child',
        },
      },
    },
  };

  const lineage = forkCore.extractForkLineageMap(storeState);
  assert.equal(lineage.has('cid-root'), false);
  assert.equal(lineage.has('cid-battle'), false);
  assert.deepEqual(lineage.get('cid-child'), { parentId: 'cid-root', parentTitle: '安装器减负' });
  assert.deepEqual(lineage.get('cid-orphan'), { parentId: 'cid-deleted', parentTitle: '' });
  assert.deepEqual(lineage.get('cid-ext-child'), { parentId: 'cid-child', parentTitle: 'build (Fork)' });

  const zhUi = locales.getUiStrings('zh-CN');
  const enUi = locales.getUiStrings('en');
  assert.equal(forkCore.formatForkParentTooltip('安装器减负', zhUi), '分支自：安装器减负');
  assert.equal(forkCore.formatForkParentTooltip('', zhUi), '分支会话');
  assert.equal(forkCore.formatForkParentTooltip('build', enUi), 'Forked from: build');
  assert.equal(forkCore.formatForkParentTooltip('', enUi), 'Forked conversation');
});

test('runtime: fork click auto-renames new conversation and sidebar rows display fork badges with clean teardown', async () => {
  const dom = createDomSandbox();
  const renameCalls = [];
  const navCalls = [];
  const store = {
    dispatch() {},
    getState() {
      return {
        trajectorySummaries: {
          summaries: {
            'cid-source-001': { summary: 'build', annotations: { title: 'build' } },
            'cid-existing-fork': {
              summary: 'build',
              annotations: { title: 'build (Fork)' },
              forkParentConversationId: 'cid-source-001',
            },
            'cid-orphan-fork': {
              summary: 'orphan',
              forkParentConversationId: 'cid-missing',
            },
          },
        },
      };
    },
  };
  const svc = {
    async forkConversation() {
      return { newCascadeId: 'cid-fresh-fork' };
    },
    async updateConversationAnnotations(cid, ann, merge) {
      renameCalls.push({ cid, ann, merge });
    },
  };
  const router = {
    routesByPath: {},
    async navigate(opts) {
      navCalls.push(opts);
    },
  };

  // Build sidebar rows
  const makeSidebarRow = (cid, text, nativeTitle = null) => {
    const row = dom.makeEl('div', {
      attrs: { 'data-testid': 'conversation-row-sidebar', 'data-cascade-id': cid },
    });
    const a = dom.makeEl('a', { attrs: { href: '/c/' + cid } });
    if (nativeTitle) a.setAttribute('title', nativeTitle);
    const titleWrap = dom.makeEl('div', { className: 'flex items-center gap-1.5 min-w-0 w-full' });
    const titleSpan = dom.makeEl('span', { className: 'truncate inline-block text-left w-full', text });
    titleWrap.appendChild(titleSpan);
    row.appendChild(a);
    row.appendChild(titleWrap);
    return { row, a, titleWrap };
  };

  const rowRoot = makeSidebarRow('cid-source-001', 'build');
  const rowFork = makeSidebarRow('cid-existing-fork', 'build (Fork)');
  const rowOrphan = makeSidebarRow('cid-orphan-fork', 'orphan', 'Native Custom Tip');
  dom.rootEl.appendChild(rowRoot.row);
  dom.rootEl.appendChild(rowFork.row);
  dom.rootEl.appendChild(rowOrphan.row);

  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'cid-source-001' },
  });
  dom.sandbox.window.__TSR_ROUTER__ = router;
  cv.__reactFiber$test = {
    memoizedProps: { value: svc, store },
    return: null,
  };
  dom.rootEl.__reactFiber$test = {
    memoizedProps: { value: { store } },
    return: null,
  };
  const turn = buildConversationTurn(dom, {
    responseText: 'Done!',
    steps: [{ metadata: { sourceTrajectoryStepInfo: { stepIndex: 5 } } }],
  });
  cv.appendChild(turn.wrap);
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'zh-CN' }), dom.sandbox);

    // 1. Sidebar badge checks
    assert.equal(rowRoot.row.getAttribute('data-ag-cs-forked'), null, 'root conversation must not get fork badge');
    assert.equal(rowRoot.titleWrap.getAttribute('data-ag-cs-forked-title'), null);
    assert.equal(rowFork.row.getAttribute('data-ag-cs-forked'), '1', 'forked conversation must get data-ag-cs-forked');
    assert.equal(rowFork.titleWrap.getAttribute('data-ag-cs-forked-title'), '1', 'title wrapper must get badge marker');
    assert.equal(rowFork.a.getAttribute('data-ag-cs-fork-tip-owned'), '1');
    assert.equal(rowFork.a.getAttribute('title'), '分支自：build');
    // Pre-existing foreign title must not be overwritten
    assert.equal(rowOrphan.row.getAttribute('data-ag-cs-forked'), '1');
    assert.equal(rowOrphan.a.getAttribute('title'), 'Native Custom Tip');
    assert.equal(rowOrphan.a.getAttribute('data-ag-cs-fork-tip-owned'), null);

    // 2. Clicking Fork auto-renames with deduplication ("build (Fork 2)") and navigates
    const btn = turn.btnRow.querySelector('.ag-cs-fork-btn');
    assert.ok(btn);
    btn.click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(navCalls.length, 1);
    assert.equal(navCalls[0].params.cascadeId, 'cid-fresh-fork');
    assert.deepEqual(JSON.parse(JSON.stringify(renameCalls)), [
      { cid: 'cid-fresh-fork', ann: { title: 'build (Fork 2)' }, merge: true },
    ]);

    // 3. Disabling conversationFork removes sidebar markers and owned tooltip while preserving foreign title
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, conversationFork: false });
    assert.equal(rowFork.row.getAttribute('data-ag-cs-forked'), null);
    assert.equal(rowFork.titleWrap.getAttribute('data-ag-cs-forked-title'), null);
    assert.equal(rowFork.a.getAttribute('title'), null);
    assert.equal(rowFork.a.getAttribute('data-ag-cs-fork-tip-owned'), null);
    assert.equal(rowOrphan.a.getAttribute('title'), 'Native Custom Tip', 'foreign title must stay intact');

    // 4. Re-enabling restores badges, and REMOVE_EXPRESSION cleans everything cleanly
    dom.sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, conversationFork: true, language: 'en' });
    assert.equal(rowFork.row.getAttribute('data-ag-cs-forked'), '1');
    assert.equal(rowFork.a.getAttribute('title'), 'Forked from: build');

    vm.runInNewContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
    assert.equal(rowFork.row.getAttribute('data-ag-cs-forked'), null);
    assert.equal(rowFork.titleWrap.getAttribute('data-ag-cs-forked-title'), null);
    assert.equal(rowFork.a.getAttribute('title'), null);
    assert.equal(rowFork.a.getAttribute('data-ag-cs-fork-tip-owned'), null);
  } finally {
    dom.cleanup();
  }
});

test('parseSummaryCreatedMs & findNewForksToRename: selects only fresh verbatim/untitled non-battle forks', () => {
  const nowMs = 1_796_520_000_000;
  const freshSec = BigInt(Math.floor((nowMs - 5_000) / 1000));
  const staleSec = BigInt(Math.floor((nowMs - 180_000) / 1000));

  assert.equal(forkCore.parseSummaryCreatedMs({ createdTime: { seconds: freshSec, nanos: 250_000_000 } }), Number(freshSec) * 1000 + 250);
  assert.equal(forkCore.parseSummaryCreatedMs({ createdTime: new Date(nowMs - 4000).toISOString() }), nowMs - 4000);
  assert.equal(forkCore.parseSummaryCreatedMs({}), 0);

  const storeState = {
    trajectorySummaries: {
      summaries: {
        'cid-parent': { summary: '代码规范化', annotations: { title: '代码规范化' } },
        'cid-parent-forked': { summary: 'build (Fork)', annotations: { title: 'build (Fork)' } },
        // 1. Fresh native fork with verbatim parent title -> MUST rename
        'cid-new-verbatim': {
          summary: '代码规范化',
          annotations: { title: '代码规范化' },
          forkParentConversationId: 'cid-parent',
          createdTime: { seconds: freshSec, nanos: 0 },
        },
        // 2. Fresh native fork of an already-(Fork) parent -> MUST rename to (Fork 2)
        'cid-new-chain': {
          summary: 'build (Fork)',
          forkParentConversationId: 'cid-parent-forked',
          createdTime: { seconds: freshSec, nanos: 0 },
        },
        // 3. Fresh fork whose user already gave a custom title -> MUST skip
        'cid-custom-renamed': {
          summary: '代码规范重构',
          annotations: { title: '代码规范重构' },
          forkParentConversationId: 'cid-parent',
          createdTime: { seconds: freshSec, nanos: 0 },
        },
        // 4. Stale historical fork -> MUST skip
        'cid-stale-fork': {
          summary: '代码规范化',
          forkParentConversationId: 'cid-parent',
          createdTime: { seconds: staleSec, nanos: 0 },
        },
        // 5. Known fork -> MUST skip
        'cid-known-fork': {
          summary: '代码规范化',
          forkParentConversationId: 'cid-parent',
          createdTime: { seconds: freshSec, nanos: 0 },
        },
        // 6. Battle mode fork -> MUST skip
        'cid-battle-fork': {
          summary: '代码规范化',
          forkParentConversationId: 'cid-parent',
          createdTime: { seconds: freshSec, nanos: 0 },
          trajectoryMetadata: { isBattleModeFork: true },
        },
      },
    },
  };

  const hits = forkCore.findNewForksToRename({
    storeState,
    knownForkIds: new Set(['cid-known-fork']),
    renamedForkIds: new Set(),
    nowMs,
  });
  assert.deepEqual(
    hits.map((h) => ({ id: h.cascadeId, src: h.sourceTitle })),
    [
      { id: 'cid-new-verbatim', src: '代码规范化' },
      { id: 'cid-new-chain', src: 'build (Fork)' },
    ]
  );
  assert.equal(forkCore.buildForkedTitle(hits[0].sourceTitle, hits[0].existingTitles), '代码规范化 (Fork)');
  assert.equal(forkCore.buildForkedTitle(hits[1].sourceTitle, hits[1].existingTitles), 'build (Fork 2)');
});

test('runtime integration: native host fork auto-renames newly created fork via Redux store even when plugin fork button is hidden and sidebar is collapsed', async () => {
  const dom = createDomSandbox();
  const renameCalls = [];
  const listeners = new Set();
  const nowSec = Math.floor(Date.now() / 1000);

  const state = {
    trajectorySummaries: {
      summaries: {
        'cid-root': { summary: '代码规范化', annotations: { title: '代码规范化' } },
        // Pre-existing fork present at boot must NOT be touched
        'cid-preexisting-fork': {
          summary: '代码规范化',
          annotations: { title: '代码规范化' },
          forkParentConversationId: 'cid-root',
          createdTime: { seconds: BigInt(nowSec - 10), nanos: 0 },
        },
      },
    },
  };
  const store = {
    getState: () => state,
    dispatch: () => {},
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const svc = {
    async forkConversation() {
      return { newCascadeId: 'unused' };
    },
    async updateConversationAnnotations(cid, ann, merge) {
      renameCalls.push({ cid, ann, merge });
    },
  };
  const featureFlags = {
    get(name) {
      return name === 'conversationView' ? { conversationForkingEnabled: true } : null;
    },
  };

  // No sidebar rows mounted (collapsed sidebar), native fork flag enabled -> plugin button hidden
  const cv = dom.makeEl('div', {
    attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': 'cid-root' },
  });
  cv.__reactFiber$test = {
    memoizedProps: { value: svc, store, featureFlags },
    return: null,
  };
  dom.rootEl.__reactFiber$test = {
    memoizedProps: { value: { store, featureFlags } },
    return: null,
  };
  dom.rootEl.appendChild(cv);

  try {
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'zh-CN' }), dom.sandbox);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(renameCalls.length, 0, 'pre-existing fork at boot must not be auto-renamed');

    // Simulate Antigravity native Fork button inserting a fresh child conversation into Redux store
    state.trajectorySummaries.summaries['cid-native-fork-1'] = {
      summary: '代码规范化',
      annotations: { title: '代码规范化' },
      forkParentConversationId: 'cid-root',
      createdTime: { seconds: BigInt(Math.floor(Date.now() / 1000)), nanos: 0 },
    };
    for (const fn of listeners) fn();
    await new Promise((r) => setTimeout(r, 240));

    assert.deepEqual(JSON.parse(JSON.stringify(renameCalls)), [
      { cid: 'cid-native-fork-1', ann: { title: '代码规范化 (Fork)' }, merge: true },
    ]);

    // Triggering another store update must NOT rename the same fork twice
    for (const fn of listeners) fn();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(renameCalls.length, 1);

    vm.runInNewContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
  } finally {
    dom.cleanup();
  }
});
