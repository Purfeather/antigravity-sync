import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import cdp from '../src/cdp.js';
import mount from '../src/ui-runtime.js';

const hostPart = readFileSync(new URL('../src/runtime/host-and-home.js', import.meta.url), 'utf8');

// HTML document.title reflects the first title's child Text nodes. Dispatches and
// observer deliveries are explicit, so focus/debounce races have no real-time waits.
function fixture(initial, title = '(7) Native') {
  const node = (tag, data) => ({
    tag, data, children: [], parentNode: null,
    get firstChild() { return this.children[0] || null; },
    hasChildNodes() { return this.children.length > 0; },
    appendChild(child) { return this.insertBefore(child, null); },
    insertBefore(child, ref) {
      child.remove();
      this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, child);
      child.parentNode = this;
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      const siblings = this.parentNode.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    },
    querySelector(sel) { return this.children.find(child => child.tag === sel) || null; },
  });
  const events = () => {
    const listeners = new Map();
    return {
      addEventListener(name, fn) { const set = listeners.get(name) || new Set(); listeners.set(name, set.add(fn)); },
      removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
      fire(name) { for (const fn of listeners.get(name) || []) fn(); },
      listenerCount(name) { return listeners.get(name)?.size || 0; },
    };
  };
  let state = initial, listener, focused = false, ticks = 0;
  const store = {
    getState: () => state,
    subscribe(fn) { listener = fn; return () => { listener = null; }; },
  };
  const anchor = { __reactFiber$fixture: { memoizedProps: { store } } };
  const observers = new Set();
  const window = events();
  const document = {
    ...events(), hidden: false, head: node('head'), hasFocus: () => focused,
    createElement: tag => node(tag), createTextNode: text => node('#text', text),
    getElementById: () => null,
    querySelectorAll: sel => sel.includes('[data-testid="home-greeting"]') ? [anchor] : [],
    get title() { return (this.head.querySelector('title')?.children || []).map(c => c.data).join('').trim(); },
    set title(text) {
      const titleEl = this.head.querySelector('title') || this.head.appendChild(node('title'));
      for (const child of [...titleEl.children]) child.remove();
      titleEl.appendChild(node('#text', text));
    },
  };
  if (title !== null) document.title = title;
  const context = vm.createContext({
    window, document,
    MutationObserver: class {
      constructor(cb) { this.fire = cb; }
      observe(target) { assert.equal(target, document.head); observers.add(this); }
      disconnect() { observers.delete(this); }
    },
  });
  vm.runInContext(hostPart, context);
  const runtime = { usageCore: { createHomeModelColours: () => new Map() }, cfg: { windowUnreadBadge: true }, setTimeout: () => ++ticks };
  const host = context.__agCsRuntimeParts[0](runtime);
  host.syncWindowUnreadConfig();
  host.ensureHooks(true);
  return {
    window, document, context, observers, runtime, host,
    focus(value) { focused = value; if (value) window.fire('focus'); },
    dispatch(next) { state = next; listener?.(); },
    deliverMutations() { for (const o of observers) o.fire(); },
  };
}

const primary = summaries => ({ trajectorySummaries: { summaries } });
const status = (code, more) => ({ status: code, ...more });

test('counts exact edges synchronously, ignores old/removed/cancelled/unknown entries and foreground completions', () => {
  const f = fixture(primary({ old: status(1) }));
  assert.equal(f.observers.size, 0);
  const active = primary({ a: status(2), b: status('RUN_STATE_RUNNING'), c: status(2), d: status(2),
    e: status(2), g: status(2), h: status(2), i: status(2), j: status(2), k: status(2) });
  f.dispatch(active);
  f.dispatch(primary({ a: status(1), b: status('CASCADE_RUN_STATUS_IDLE'), c: status(1, {
    latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_USER_CANCELED' }),
    e: status(3), g: status('CANCELLING'), h: status(1, { latestExecutorTerminationReason: 'ERROR' }),
    i: status(1, { latestExecutorTerminationReason: 999 }), j: status('NOT_RUNNING'),
    k: status(1, { fullyIdle: false }), n: status(1) }));
  assert.equal(f.document.title, '(2) (7) Native');
  f.dispatch(primary({ d: status(1), e: status(1), g: status(1), j: status(1), k: status(1) }));
  assert.equal(f.document.title, '(3) (7) Native', 'only the previously running, not-fully-idle k can still finish');
  assert.equal(f.observers.size, 1);
  f.focus(true);
  assert.equal(f.document.title, '(7) Native');
  assert.equal(f.observers.size, 0);
  f.dispatch(primary({ a: status(2) }));
  f.dispatch(primary({ a: status(1) }));
  f.focus(false);
  f.dispatch(primary({ a: status(1) }));
  assert.equal(f.document.title, '(7) Native');
});

test('primary overrides fallback, wrapped entries, hidden-but-focused, and stable Redux slice fast path', () => {
  let scans = 0;
  const summaries = new Proxy({ x: { summary: status(2) } }, {
    ownKeys(t) { scans++; return Reflect.ownKeys(t); },
  });
  const fallback = { x: status(1), y: status('CASCADE_STATUS_RUNNING') };
  const f = fixture({ ...primary(summaries), cascadeTrajectorySummaries: fallback });
  const before = scans;
  f.dispatch({ ...primary(summaries), cascadeTrajectorySummaries: fallback, userStatus: {} });
  assert.equal(scans, before, 'unrelated dispatch must not rescan conversations');
  f.focus(true);
  f.document.hidden = true;
  f.dispatch({ ...primary({ x: { summary: status(1) } }), cascadeTrajectorySummaries: {
    x: status('RUNNING'), y: status('COMPLETED', { latestExecutorTerminationReason: 'NO_TOOL_CALL' }) } });
  assert.equal(f.document.title, '(2) (7) Native');
  f.document.hidden = false;
  f.document.fire('visibilitychange');
  assert.equal(f.document.title, '(7) Native');
});

test('unread increments only for parent completion after every active-child flag clears', () => {
  const children = {
    helper: { trajectoryMetadata: { parentConversationId: 'main' } },
    worker: { trajectoryMetadata: { subagentSpec: { typeName: 'worker' } } },
    explicitBtw: { isSideQuestion: true },
    indexedBtw: {},
    titledBtw: {},
  };
  const snapshot = (childStatus, main) => {
    const summaries = Object.fromEntries(Object.entries(children).map(([id, child]) => [id, status(childStatus, child)]));
    return {
      ...primary({ ...summaries, main }),
      cascadeTrajectorySummaries: {
        main: { annotations: { sideQuestionCascadeIds: ['indexedBtw'] } },
        other: { summary: { annotations: { sideQuestionTitles: { titledBtw: 'Are we done?' } } } },
      },
    };
  };
  const f = fixture(snapshot(2, status(2)));
  for (const flag of [{ hasRunningSubagents: true }, { hasActiveChildren: true }, { notFullyIdle: true }, { fullyIdle: false }]) {
    f.dispatch(snapshot(1, status(1, flag)));
    assert.equal(f.document.title, '(7) Native');
  }
  f.dispatch(snapshot(1, status(1)));
  assert.equal(f.document.title, '(1) (7) Native');

  // The first snapshot can already have an idle root while its worker is still active.
  const idleRoot = fixture(snapshot(2, status(1, { hasRunningSubagents: true })));
  idleRoot.dispatch(snapshot(1, status(1)));
  assert.equal(idleRoot.document.title, '(1) (7) Native');
});

test('follows native title replacement and text edits; disable/re-enable, orphan sweep and remove retain host title', () => {
  const f = fixture(primary({ a: status(2) }));
  const native = f.document.head.firstChild.firstChild;
  f.dispatch(primary({ a: status(1) }));
  assert.equal(f.document.title, '(1) (7) Native');
  native.data = '(8) Changed';
  f.deliverMutations();
  assert.equal(f.document.title, '(1) (8) Changed');
  const detachedTitle = f.document.head.firstChild;
  detachedTitle.remove();
  f.document.title = '(1) Genuine host prefix';
  f.deliverMutations(); f.deliverMutations();
  assert.equal(detachedTitle.children.length, 1);
  assert.equal(f.document.title, '(1) (1) Genuine host prefix');
  f.document.title = 'Changed just before disable';
  f.runtime.cfg.windowUnreadBadge = false;
  f.host.syncWindowUnreadConfig();
  assert.equal(f.document.title, 'Changed just before disable');
  assert.equal(f.window.listenerCount('focus'), 0);
  assert.equal(f.document.listenerCount('visibilitychange'), 0);
  assert.equal(f.observers.size, 0);
  f.dispatch(primary({ a: status(2) })); f.dispatch(primary({ a: status(1) }));
  f.runtime.cfg.windowUnreadBadge = true;
  f.host.syncWindowUnreadConfig(); f.host.syncWindowUnreadConfig();
  assert.equal(f.window.listenerCount('focus'), 1);
  assert.equal(f.document.title, 'Changed just before disable');
  for (const expression of [`(${mount.clearRuntimeDom})()`, cdp.REMOVE_EXPRESSION]) {
    f.host.syncWindowUnreadConfig();
    f.dispatch(primary({ a: status(2) })); f.dispatch(primary({ a: status(1) }));
    assert.equal(f.document.title, '(1) Changed just before disable');
    vm.runInContext(expression, f.context);
    assert.equal(f.document.title, 'Changed just before disable');
    assert.equal(f.observers.size, 0);
    assert.equal(f.window.listenerCount('focus'), 0);
    assert.equal(f.document.listenerCount('visibilitychange'), 0);
    f.dispatch(primary({ a: status(2) })); f.dispatch(primary({ a: status(1) }));
    assert.equal(f.document.title, 'Changed just before disable');
  }
});

test('initially missing title is not left behind; title created by host while badged is retained', () => {
  const f = fixture(primary({ x: status(2) }), null);
  f.dispatch(primary({ x: status(1) }));
  assert.equal(f.document.title, '(1)');
  f.focus(true);
  assert.equal(f.document.head.firstChild, null);
  f.focus(false);
  f.dispatch(primary({ x: status(2) })); f.dispatch(primary({ x: status(1) }));
  f.document.title = 'New';
  f.deliverMutations(); f.deliverMutations();
  assert.equal(f.document.title, '(1) New');
  f.host.teardownWindowUnreadBadge();
  assert.equal(f.document.title, 'New');
});

test('eviction from the primary store does not convert stale fallback metadata into a completion', () => {
  const fallback = { x: status(1) };
  const f = fixture({ ...primary({ x: status(2) }), cascadeTrajectorySummaries: fallback });
  f.dispatch({ ...primary({}), cascadeTrajectorySummaries: fallback });
  assert.equal(f.document.title, '(7) Native');
  f.dispatch({ ...primary({}), cascadeTrajectorySummaries: { x: status(2) } });
  f.dispatch({ ...primary({}), cascadeTrajectorySummaries: { x: status(1) } });
  assert.equal(f.document.title, '(1) (7) Native');
});

test('accepts numeric Protobuf-ES clean ExecutorTerminationReason codes and rejects non-clean codes and non-string/number types', () => {
  const allowed = [0, 4, 8, 9, 10];
  const rejected = [1, 2, 3, 6, 7, 11, 12, -1, 999, NaN, true, {}];
  const running = {};
  const idle = {};
  allowed.forEach((code, idx) => {
    const key = 'ok_' + idx;
    running[key] = status(2);
    idle[key] = status(1, { latestExecutorTerminationReason: code });
  });
  rejected.forEach((code, idx) => {
    const key = 'bad_' + idx;
    running[key] = status(2);
    idle[key] = status(1, { latestExecutorTerminationReason: code });
  });
  const f = fixture(primary(running));
  f.dispatch(primary(idle));
  assert.equal(f.document.title, `(${allowed.length}) (7) Native`);
});

test('accepts clean ExecutorTerminationReason string variants and rejects non-clean strings', () => {
  const allowed = [
    'UNSPECIFIED',
    'EXECUTOR_TERMINATION_REASON_UNSPECIFIED',
    'NO_TOOL_CALL',
    'EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL',
    'TERMINAL_STEP_TYPE',
    'EXECUTOR_TERMINATION_REASON_TERMINAL_STEP_TYPE',
    'TERMINAL_CUSTOM_HOOK',
    'EXECUTOR_TERMINATION_REASON_TERMINAL_CUSTOM_HOOK',
    'INJECTED_RESPONSE',
    'EXECUTOR_TERMINATION_REASON_INJECTED_RESPONSE',
  ];
  const rejected = [
    'ERROR',
    'EXECUTOR_TERMINATION_REASON_ERROR',
    'USER_CANCELED',
    'EXECUTOR_TERMINATION_REASON_USER_CANCELED',
    'MAX_INVOCATIONS',
    'CHAINED',
    'UNKNOWN',
  ];
  const running = {};
  const idle = {};
  allowed.forEach((code, idx) => {
    const key = 'sok_' + idx;
    running[key] = status(2);
    idle[key] = status(1, { latestExecutorTerminationReason: code });
  });
  rejected.forEach((code, idx) => {
    const key = 'sbad_' + idx;
    running[key] = status(2);
    idle[key] = status(1, { latestExecutorTerminationReason: code });
  });
  const f = fixture(primary(running));
  f.dispatch(primary(idle));
  assert.equal(f.document.title, `(${allowed.length}) (7) Native`);
});
