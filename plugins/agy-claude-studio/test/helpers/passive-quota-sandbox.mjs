export function createPassiveQuotaSandbox({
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
    const leadingTextNode = { nodeType: 3, get data() { return _text; }, set data(value) { _text = String(value); } };
    let _innerHtml = '';
    const styleStore = {};

    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      id: opts.id || '',
      children: [],
      get firstChild() { return _text ? leadingTextNode : this.children[0] || null; },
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
      _afterText: '',
      _appendText(text) {
        const last = this.children.at(-1);
        if (last) last._afterText += text;
        else _text += text;
      },
      get textContent() {
        return _text + this.children.map((c) => c.textContent + c._afterText).join('');
      },
      set textContent(v) { _text = String(v ?? ''); _innerHtml = _text; this.children = []; },
      get innerHTML() { return _innerHtml || this.textContent; },
      set innerHTML(v) {
        _innerHtml = String(v ?? '');
        _text = '';
        this.children = [];
        const stack = [this];
        const tokens = /<\/([\w-]+)>|<([\w-]+)([^>]*?)(\/?)>|([^<]+)/g;
        for (const [, close, tag, attrs, selfClose, text] of _innerHtml.matchAll(tokens)) {
          if (close) {
            if (stack.length > 1) stack.pop();
          } else if (tag) {
            const child = makeEl(tag);
            for (const [, key, val] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) child.setAttribute(key, val ?? '');
            stack.at(-1).appendChild(child);
            if (!selfClose && !/^(br|hr|img|input)$/i.test(tag)) stack.push(child);
          } else if (text) {
            stack.at(-1)._appendText(text);
          }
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
      removeChild(c) {
        if (c.parentElement !== this) throw new Error('Not a child');
        c.remove();
        return c;
      },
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
        let stopped = false;
        const ev = { type: evName, target: this, preventDefault() {}, ...extra,
          stopPropagation() { stopped = true; extra.stopPropagation?.(); } };
        for (let el = this; el; el = el.parentElement) {
          el._dispatchLocal(ev);
          if (stopped || !extra.bubbles) break;
        }
      },
      _dispatchLocal(ev) { for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev); },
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
