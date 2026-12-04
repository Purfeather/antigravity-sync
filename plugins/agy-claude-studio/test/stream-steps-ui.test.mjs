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
const core = require('../src/stream-steps-core.js');

const STYLE_CSS = fs.readFileSync(path.join(ROOT_DIR, 'src/style.css'), 'utf8');

function makeGenericStep(toolName, { hidden = false, icon = '', aggregationKey = '', title = '', toolSource = 1, argumentsJson = '' } = {}) {
  return {
    type: 132,
    status: 3,
    step: {
      case: 'generic',
      value: {
        result: {
          stepRenderInfo: {
            hidden,
            icon,
            aggregationKey,
            title,
          },
        },
      },
    },
    metadata: {
      toolSource,
      toolCall: {
        name: toolName,
        argumentsJson,
      },
    },
  };
}

function makePlannerStep({ thinking = '', response = '', modifiedResponse = '', toolCalls = [] } = {}) {
  return {
    type: 15,
    status: 3,
    step: {
      case: 'plannerResponse',
      value: {
        thinking,
        response,
        modifiedResponse,
        toolCalls,
      },
    },
  };
}

test('stream-steps-core classifies all semantic action categories accurately', () => {
  // 1. Thinking trigger
  assert.equal(core.classifyStepAction({ testId: 'thinking-collapsible-trigger', text: '思考了 9秒' }), 'thought');

  // 2. Skill reads override plain file reads
  const skillStep = makeGenericStep('read_file', { icon: 'description', aggregationKey: 'files' });
  assert.equal(
    core.classifyStepAction({ step: skillStep, text: '已分析modern-web-guidance/SKILL.md#L1-83' }),
    'skill',
  );
  assert.equal(
    core.classifyStepAction({
      step: makeGenericStep('read_file', { argumentsJson: '{"Path":"C:/Users/me/.gemini/skills/studio-doctor/SKILL.md"}' }),
      text: 'Read file',
    }),
    'skill',
  );

  // 3. MCP tool calls (prefix, resource tools, and external toolSource)
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('mcp_gemini-api_gemini_search_docs', { toolSource: 2 }), text: 'Search docs' }),
    'mcp',
  );
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('read_resource', { toolSource: 1 }), text: 'Read resource' }),
    'mcp',
  );
  assert.equal(
    core.classifyStepAction({ step: { step: { case: 'mcpTool', value: {} } }, text: 'MCP call' }),
    'mcp',
  );

  // 4. Terminal commands
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('run_command', { icon: 'terminal', aggregationKey: 'terminal' }), text: '已运行 npm test' }),
    'terminal',
  );
  assert.equal(core.classifyStepAction({ text: 'Ran unit test suite' }), 'terminal');

  // 5. File edits / creations
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('edit_file', { icon: 'edit', aggregationKey: 'edits' }), text: '已编辑 src/cdp.js' }),
    'edit',
  );
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('write_file', { icon: 'edit', aggregationKey: 'edits' }), text: '已创建 test.mjs' }),
    'edit',
  );

  // 6. Search & listing
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('grep_search', { icon: 'search' }), text: '已搜索 pattern' }),
    'search',
  );
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('search_web'), text: 'Searching web' }),
    'search',
  );

  // 7. Regular file reads
  assert.equal(
    core.classifyStepAction({ step: makeGenericStep('read_file', { icon: 'description', aggregationKey: 'files' }), text: '已分析PLAN.md#L1-142' }),
    'file',
  );

  // 8. Subagents / swarm / tool groups
  assert.equal(core.classifyStepAction({ step: makeGenericStep('swarm'), text: 'Swarm worker' }), 'agent');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: 'Explored files, ran commands' }), 'group');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: '已探索文件，已运行命令，已编辑文件' }), 'group');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: 'Ran 3 commands' }), 'terminal');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: '已运行 3 条命令' }), 'terminal');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: 'Edited 2 files' }), 'edit');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: '已编辑 2 个文件' }), 'edit');
  assert.equal(core.classifyStepAction({ testId: 'tool-group-collapsible', text: 'Explored 4 files' }), 'file');

  // 9. Non-tool steps return null
  assert.equal(core.classifyStepAction({ step: makePlannerStep({ response: 'Done.' }), text: 'Done.' }), null);
  assert.equal(core.classifyStepAction({ step: { step: { case: 'errorMessage', value: {} } }, text: 'Error' }), null);
});

test('stream-steps-core summarizes Worked-for segments accurately and excludes hidden meta tools & final reply', () => {
  const segmentSteps = [
    { step: { case: 'systemMessage', value: {} } },
    makePlannerStep({ thinking: 'First plan...' }),
    makeGenericStep('update_focus', { hidden: true }),
    makeGenericStep('update_steps', { hidden: true }),
    makeGenericStep('read_file', { icon: 'description' }),
    makeGenericStep('read_file', { icon: 'description' }),
    // Intermediate progress update before more tool calls -> counts as progress!
    makePlannerStep({ thinking: 'Mid thought', response: 'Step 1 finished, moving to edits.' }),
    makeGenericStep('edit_file', { icon: 'edit' }),
    makeGenericStep('run_command', { icon: 'terminal' }),
    // Final reply at tail (no subsequent work, no toolCalls) -> NOT counted as intermediate progress, but its thinking IS counted!
    makePlannerStep({ thinking: 'Final wrap-up thought', response: 'All done! Here is the summary.' }),
  ];

  const counts = core.summarizeWorkedForSteps(segmentSteps);
  assert.deepEqual(counts, { progress: 1, tools: 4, thoughts: 3 });

  assert.equal(core.formatWorkedForSummary(counts, 'zh-CN'), '· 1 条进度 · 4 步工具 · 3 次思考');
  assert.equal(core.formatWorkedForSummary(counts, 'zh-TW'), '· 1 則進度 · 4 步工具 · 3 次思考');
  assert.equal(core.formatWorkedForSummary(counts, 'yue'), '· 1 條進度 · 4 步工具 · 3 次思考');
  assert.equal(core.formatWorkedForSummary(counts, 'en'), '· 1 update · 4 tools · 3 thoughts');
  assert.equal(core.formatWorkedForSummary(counts, 'ja'), '· 進捗 1件 · ツール 4件 · 思考 3回');

  // Singular / zero omission
  assert.equal(core.formatWorkedForSummary({ progress: 0, tools: 1, thoughts: 1 }, 'en'), '· 1 tool · 1 thought');
  assert.equal(core.formatWorkedForSummary({ progress: 0, tools: 0, thoughts: 0 }, 'zh-CN'), '');
});

test('cdp config schema validates stepTimelineStyle and workedForSummary', () => {
  assert.equal(cdp.DEFAULT_CONFIG.stepTimelineStyle, 'card');
  assert.equal(cdp.DEFAULT_CONFIG.workedForSummary, true);
  assert.equal(cdp.validateConfigSetting('stepTimelineStyle', 'guide'), true);
  assert.equal(cdp.validateConfigSetting('stepTimelineStyle', 'card'), true);
  assert.equal(cdp.validateConfigSetting('stepTimelineStyle', 'off'), true);
  assert.equal(cdp.validateConfigSetting('stepTimelineStyle', 'invalid'), false);
  assert.equal(cdp.validateConfigSetting('workedForSummary', true), true);
  assert.equal(cdp.validateConfigSetting('workedForSummary', false), true);
  assert.equal(cdp.validateConfigSetting('workedForSummary', 'yes'), false);

  const sanitized = cdp.sanitizeConfig({ stepTimelineStyle: 'bogus', workedForSummary: false });
  assert.equal(sanitized.stepTimelineStyle, 'card');
  assert.equal(sanitized.workedForSummary, false);
});

test('style.css stream step rules contain zero :has() selectors', () => {
  const idx = STYLE_CSS.indexOf('Stream Step Visual Upgrade');
  assert.ok(idx > 0, 'style.css should contain Stream Step Visual Upgrade section');
  const section = STYLE_CSS.slice(idx);
  assert.equal(section.includes(':has('), false, 'new stream step CSS must not use :has()');
});

function createMiniDom() {
  function matchSingle(el, raw) {
    const s = raw.trim();
    if (!s) return false;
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

  function makeEl(tag, { className = '', attrs = {}, text = '' } = {}) {
    const classes = new Set(String(className || '').split(/\s+/).filter(Boolean));
    const attrMap = new Map(Object.entries(attrs));
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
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
      setAttribute: (k, v) => attrMap.set(k, String(v)),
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
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 600, bottom: 32, width: 600, height: 32 }),
    };
    return el;
  }

  const docEl = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  docEl.append(head, body);

  const document = {
    documentElement: docEl,
    head,
    body,
    hidden: false,
    createElement: (t) => makeEl(t),
    createElementNS: (_ns, t) => makeEl(t),
    getElementById: (id) => docEl.querySelector(`[id="${id}"]`),
    querySelector: (s) => docEl.querySelector(s),
    querySelectorAll: (s) => docEl.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
    createTreeWalker: () => ({ nextNode: () => null }),
  };

  const timers = new Set();
  const sandbox = {
    window: null,
    document,
    globalThis: null,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    CSS: { supports: () => true },
    performance: { now: () => Date.now() },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255,255,255)', color: 'rgb(20,20,19)' }),
    requestAnimationFrame: (fn) => {
      const id = setTimeout(() => { timers.delete(id); fn(Date.now()); }, 0);
      timers.add(id);
      return id;
    },
    cancelAnimationFrame: (id) => { clearTimeout(id); timers.delete(id); },
    setTimeout: (fn, ms) => {
      const id = setTimeout(() => { timers.delete(id); fn(); }, Math.min(ms || 0, 20));
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => { clearTimeout(id); timers.delete(id); },
    setInterval: () => 0,
    clearInterval: () => {},
    console,
    Math,
    Date,
    Set,
    Map,
    WeakMap,
    WeakSet,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.navigator = { language: 'zh-CN', userAgent: 'Mozilla/5.0' };
  sandbox.location = { href: 'https://127.0.0.1:2342/c/test' };
  sandbox.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

  return {
    sandbox,
    docEl,
    body,
    makeEl,
    cleanup() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      try { sandbox.__agClaudeStudio?.destroy?.(); } catch {}
    },
  };
}

test('ui-runtime tags semantic step icons, expanded guide bodies, and Worked-for summaries (with & without plan chip) and cleans up cleanly', async () => {
  const dom = createMiniDom();
  try {
    // 1. Worked-for WITHOUT plan chip (collapsed, reading Fiber segment.steps)
    const wfWrap1 = dom.makeEl('div', { className: 'relative' });
    const wfBtn1 = dom.makeEl('button', {
      className: 'group flex items-center gap-1 w-full',
      attrs: { 'data-testid': 'worked-for-collapsible', 'aria-expanded': 'false' },
      text: '已运行 2分钟',
    });
    wfBtn1.__reactFiber$test = {
      return: {
        memoizedProps: {
          segment: {
            steps: [
              makePlannerStep({ thinking: 'Plan A' }),
              makeGenericStep('read_file'),
              makeGenericStep('edit_file'),
              makeGenericStep('run_command'),
              makePlannerStep({ response: 'Done.' }),
            ],
          },
        },
      },
    };
    wfWrap1.appendChild(wfBtn1);

    // 2. Worked-for WITH plan chip (row summary goes on parent flex row)
    const wfOuter2 = dom.makeEl('div', { className: 'relative' });
    const wfRow2 = dom.makeEl('div', { className: 'flex min-w-0 items-center' });
    const wfBtn2 = dom.makeEl('button', {
      className: 'group flex items-center gap-1 w-auto shrink-0',
      attrs: { 'data-testid': 'worked-for-collapsible', 'aria-expanded': 'true' },
      text: '已运行 5分钟',
    });
    const planChip = dom.makeEl('button', {
      attrs: { 'data-testid': 'step-plan-chip' },
      text: '4/4 步',
    });
    wfBtn2.__reactFiber$test = {
      return: {
        memoizedProps: {
          segment: {
            steps: [
              makePlannerStep({ thinking: 'T1', response: 'Progress 1' }),
              makeGenericStep('update_steps', { hidden: true }),
              makeGenericStep('run_command'),
              makeGenericStep('mcp_docs_search', { toolSource: 2 }),
            ],
          },
        },
      },
    };
    wfRow2.append(wfBtn2, planChip);
    const wfBody2 = dom.makeEl('div', { className: 'overflow-y-auto pl-3 pt-0.5' });

    // Inside expanded wfBody2: a thinking block + 3 tool steps (skill read, terminal, mcp)
    const thinkWrap = dom.makeEl('div', { className: 'relative' });
    const thinkBtn = dom.makeEl('button', {
      attrs: { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' },
      text: '思考了 9秒',
    });
    const thinkBody = dom.makeEl('div', { className: 'overflow-y-auto pl-3 pt-0.5', text: 'Thinking text...' });
    thinkWrap.append(thinkBtn, thinkBody);

    const stepSkill = dom.makeEl('div', { className: 'flex flex-row', attrs: { 'data-step-index': '10' } });
    const stepSkillRow = dom.makeEl('div', { className: 'group flex w-full min-w-0 items-center', text: '已分析modern-web-guidance/SKILL.md' });
    stepSkill.__reactFiber$test = { return: { memoizedProps: { step: makeGenericStep('read_file', { icon: 'description' }) } } };
    stepSkill.appendChild(stepSkillRow);

    const stepCmd = dom.makeEl('div', { className: 'flex flex-row', attrs: { 'data-step-index': '11' } });
    const stepCmdRow = dom.makeEl('div', {
      className: 'group flex w-full min-w-0 items-center',
      attrs: { role: 'button', 'aria-expanded': 'true' },
      text: '已运行 npm test',
    });
    const stepCmdDetail = dom.makeEl('div', { text: '341 passed' });
    stepCmd.__reactFiber$test = { return: { memoizedProps: { step: makeGenericStep('run_command', { icon: 'terminal' }) } } };
    stepCmd.append(stepCmdRow, stepCmdDetail);

    const stepMcp = dom.makeEl('div', { className: 'flex flex-row', attrs: { 'data-step-index': '12' } });
    const stepMcpRow = dom.makeEl('div', { className: 'group flex w-full min-w-0 items-center', text: 'Search docs' });
    stepMcp.__reactFiber$test = { return: { memoizedProps: { step: makeGenericStep('mcp_gemini-api_gemini_search_docs', { toolSource: 2 }) } } };
    stepMcp.appendChild(stepMcpRow);

    wfBody2.append(thinkWrap, stepSkill, stepCmd, stepMcp);
    wfOuter2.append(wfRow2, wfBody2);

    dom.body.append(wfWrap1, wfOuter2);

    const cfg = {
      ...cdp.DEFAULT_CONFIG,
      language: 'zh-CN',
      stepTimelineStyle: 'guide',
      workedForSummary: true,
      homeLayout: 'off',
      mascot: 'off',
      usageStatsEnabled: false,
      quotaAutoRetry: false,
    };
    vm.runInNewContext(cdp.buildInjectExpression(cfg), dom.sandbox);

    assert.equal(dom.docEl.getAttribute('data-ag-cs-step-timeline'), 'guide');
    assert.equal(dom.docEl.getAttribute('data-ag-cs-wf-summary'), 'on');

    // Worked-for summaries (both variants)
    assert.equal(wfBtn1.getAttribute('data-ag-cs-wf-text'), '· 3 步工具 · 1 次思考');
    assert.equal(wfBtn2.hasAttribute('data-ag-cs-wf-text'), false);
    assert.equal(wfRow2.getAttribute('data-ag-cs-wf-row-summary'), '· 1 条进度 · 2 步工具 · 1 次思考');

    // Step icons & expanded guide bodies
    assert.equal(thinkBtn.getAttribute('data-ag-cs-step-icon'), 'thought');
    assert.equal(thinkBody.getAttribute('data-ag-cs-step-body'), 'thought');
    assert.equal(wfBody2.getAttribute('data-ag-cs-step-body'), 'steps');
    assert.equal(stepSkillRow.getAttribute('data-ag-cs-step-icon'), 'skill');
    assert.equal(stepCmdRow.getAttribute('data-ag-cs-step-icon'), 'terminal');
    assert.equal(stepCmdDetail.getAttribute('data-ag-cs-step-body'), 'tool-detail');
    assert.equal(stepMcpRow.getAttribute('data-ag-cs-step-icon'), 'mcp');

    // Switch to card mode & English language dynamically
    dom.sandbox.__agClaudeStudio.refreshConfig({ stepTimelineStyle: 'card', language: 'en' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-step-timeline'), 'card');
    assert.equal(wfBtn1.getAttribute('data-ag-cs-wf-text'), '· 3 tools · 1 thought');
    assert.equal(wfRow2.getAttribute('data-ag-cs-wf-row-summary'), '· 1 update · 2 tools · 1 thought');

    // Disable both switches -> all tags removed cleanly
    dom.sandbox.__agClaudeStudio.refreshConfig({ stepTimelineStyle: 'off', workedForSummary: false });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(dom.docEl.getAttribute('data-ag-cs-step-timeline'), 'off');
    assert.equal(dom.docEl.getAttribute('data-ag-cs-wf-summary'), 'off');
    assert.equal(wfBtn1.hasAttribute('data-ag-cs-wf-text'), false);
    assert.equal(wfRow2.hasAttribute('data-ag-cs-wf-row-summary'), false);
    assert.equal(thinkBtn.hasAttribute('data-ag-cs-step-icon'), false);
    assert.equal(thinkBody.hasAttribute('data-ag-cs-step-body'), false);
    assert.equal(wfBody2.hasAttribute('data-ag-cs-step-body'), false);
    assert.equal(stepSkillRow.hasAttribute('data-ag-cs-step-icon'), false);

    // Re-enable and run REMOVE_EXPRESSION -> complete teardown
    dom.sandbox.__agClaudeStudio.refreshConfig({ stepTimelineStyle: 'guide', workedForSummary: true });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(wfBtn1.hasAttribute('data-ag-cs-wf-text'), true);
    vm.runInContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
    assert.equal(dom.docEl.hasAttribute('data-ag-cs-step-timeline'), false);
    assert.equal(dom.docEl.hasAttribute('data-ag-cs-wf-summary'), false);
    assert.equal(wfBtn1.hasAttribute('data-ag-cs-wf-text'), false);
    assert.equal(thinkBtn.hasAttribute('data-ag-cs-step-icon'), false);
    assert.equal(dom.sandbox.__agCsStreamStepsCore, undefined);
  } finally {
    dom.cleanup();
  }
});

test('computeSegmentSignature avoids same-length collisions and streaming churn', () => {
  const segA = [
    makePlannerStep({ thinking: 'T1' }),
    makeGenericStep('read_file'),
    makeGenericStep('run_command'),
  ];
  const segB = [
    makeGenericStep('read_file'),
    makeGenericStep('edit_file'),
    makeGenericStep('run_command'),
  ];
  assert.notEqual(core.computeSegmentSignature(segA), core.computeSegmentSignature(segB));

  // Streaming text growth in thinking / response does not churn signature once non-empty
  const stream1 = [makePlannerStep({ thinking: 'A', response: 'Hi' })];
  const stream2 = [makePlannerStep({ thinking: 'A much longer thought...', response: 'Hi there, full answer' })];
  assert.equal(core.computeSegmentSignature(stream1), core.computeSegmentSignature(stream2));

  // Mid-step flipping hidden or trailing plannerResponse gaining a visible toolCall invalidates signature
  const beforeHidden = [makeGenericStep('read_file'), makeGenericStep('run_command')];
  const afterHidden = [makeGenericStep('read_file', { hidden: true }), makeGenericStep('run_command')];
  assert.notEqual(core.computeSegmentSignature(beforeHidden), core.computeSegmentSignature(afterHidden));

  const beforeTc = [makePlannerStep({ response: 'Working...' })];
  const afterTc = [makePlannerStep({ response: 'Working...', toolCalls: [{ name: 'run_command' }] })];
  assert.notEqual(core.computeSegmentSignature(beforeTc), core.computeSegmentSignature(afterTc));
});

test('summarizeWorkedForSteps and classifyStepAction handle standalone thinking, non-tool cases, and meta-only toolCalls', () => {
  assert.equal(core.classifyStepAction({ stepCase: 'notifyUser', text: 'Ran command summary' }), null);
  assert.equal(core.classifyStepAction({ stepCase: 'taskBoundary', text: 'Edited files' }), null);
  assert.equal(core.classifyToolGroupText('已分析文件'), 'file');
  assert.equal(core.classifyToolGroupText('正在运行 Unit tests'), 'terminal');

  const counts = core.summarizeWorkedForSteps([
    { step: { case: 'thinking', value: {} } },
    makeGenericStep('read_file'),
    // Trailing plannerResponse with only meta update_steps call should not count as progress
    makePlannerStep({ response: 'Final reply', toolCalls: [{ name: 'update_steps' }] }),
  ]);
  assert.deepEqual(counts, { progress: 0, tools: 1, thoughts: 1 });
});

test('runtime edge cases: wfBtn reuse, Layout 1 nested plan-chip, tool-group inside step-index, 3-level native icon, and DOM fallback', async () => {
  const dom = createMiniDom();
  try {
    // 1. Layout 1 expanded body containing a nested step-plan-chip + earlier sibling overflow-y-auto
    const layout1Wrap = dom.makeEl('div', { className: 'relative' });
    const earlierScrollDiv = dom.makeEl('div', { className: 'overflow-y-auto', text: 'Earlier unrelated scroll container' });
    const wfBtn1 = dom.makeEl('button', {
      className: 'group flex items-center w-full',
      attrs: { 'data-testid': 'worked-for-collapsible', 'aria-expanded': 'true' },
      text: '已运行 12秒',
    });
    wfBtn1.__reactFiber$test = {
      return: {
        memoizedProps: {
          segment: {
            steps: [
              makePlannerStep({ thinking: 'T1' }),
              makeGenericStep('read_file'),
              makeGenericStep('run_command'),
            ],
          },
        },
      },
    };
    const layout1Body = dom.makeEl('div', { className: 'overflow-y-auto pl-3' });
    const nestedChip = dom.makeEl('button', { attrs: { 'data-testid': 'step-plan-chip' }, text: '1/1' });
    layout1Body.appendChild(nestedChip);
    layout1Wrap.append(earlierScrollDiv, wfBtn1, layout1Body);

    // 2. [data-step-index] wrapping tool-group-collapsible (must not overwrite icon or body="steps")
    const tgStep = dom.makeEl('div', { className: 'flex flex-col', attrs: { 'data-step-index': '20' } });
    const tgBtn = dom.makeEl('button', {
      className: 'group flex w-full min-w-0 items-center',
      attrs: { 'data-testid': 'tool-group-collapsible', 'aria-expanded': 'true' },
      text: '已探索文件，已运行命令，已编辑文件',
    });
    const tgBody = dom.makeEl('div', { className: 'overflow-y-auto pl-3' });
    tgStep.append(tgBtn, tgBody);

    // 3. Tool step with 3-level nested native SVG icon (must skip data-ag-cs-step-icon)
    const nativeIconStep = dom.makeEl('div', { className: 'flex flex-row', attrs: { 'data-step-index': '21' } });
    const nativeIconRow = dom.makeEl('div', { className: 'group flex w-full min-w-0 items-center', text: '已运行 npm test' });
    const span1 = dom.makeEl('span');
    const span2 = dom.makeEl('span');
    const svg = dom.makeEl('svg');
    span2.appendChild(svg);
    span1.appendChild(span2);
    nativeIconRow.appendChild(span1);
    nativeIconStep.__reactFiber$test = { return: { memoizedProps: { step: makeGenericStep('run_command') } } };
    nativeIconStep.appendChild(nativeIconRow);

    // 4. Fiber-less expanded worked-for-collapsible DOM fallback
    const fallbackWrap = dom.makeEl('div', { className: 'relative' });
    const wfFallbackBtn = dom.makeEl('button', {
      attrs: { 'data-testid': 'worked-for-collapsible', 'aria-expanded': 'true' },
      text: 'Worked for 8s',
    });
    const fallbackBody = dom.makeEl('div', { className: 'overflow-y-auto pl-3' });
    const fbThink = dom.makeEl('button', { attrs: { 'data-testid': 'thinking-collapsible-trigger' }, text: 'Thought' });
    const fbTool1 = dom.makeEl('div', { attrs: { 'data-step-index': '1' }, text: 'Read a.js' });
    const fbTool2 = dom.makeEl('div', { attrs: { 'data-step-index': '2' }, text: 'Edit a.js' });
    fallbackBody.append(fbThink, fbTool1, fbTool2);
    fallbackWrap.append(wfFallbackBtn, fallbackBody);

    dom.body.append(layout1Wrap, tgStep, nativeIconStep, fallbackWrap);

    const cfg = {
      ...cdp.DEFAULT_CONFIG,
      language: 'zh-CN',
      stepTimelineStyle: 'guide',
      workedForSummary: true,
      homeLayout: 'off',
      mascot: 'off',
      usageStatsEnabled: false,
      quotaAutoRetry: false,
    };
    vm.runInNewContext(cdp.buildInjectExpression(cfg), dom.sandbox);

    // Layout 1: summary stays on wfBtn1, not block layout1Wrap; body is layout1Body, not earlierScrollDiv
    assert.equal(wfBtn1.getAttribute('data-ag-cs-wf-text'), '· 2 步工具 · 1 次思考');
    assert.equal(layout1Wrap.hasAttribute('data-ag-cs-wf-row-summary'), false);
    assert.equal(earlierScrollDiv.hasAttribute('data-ag-cs-step-body'), false);
    assert.equal(layout1Body.getAttribute('data-ag-cs-step-body'), 'steps');

    // tool-group inside [data-step-index] preserves 'group' icon & 'steps' body
    assert.equal(tgBtn.getAttribute('data-ag-cs-step-icon'), 'group');
    assert.equal(tgBody.getAttribute('data-ag-cs-step-body'), 'steps');

    // 3-level nested native SVG icon is skipped
    assert.equal(nativeIconRow.hasAttribute('data-ag-cs-step-icon'), false);

    // Fiber-less fallback works
    assert.equal(wfFallbackBtn.getAttribute('data-ag-cs-wf-text'), '· 2 步工具 · 1 次思考');

    // Reusing wfBtn1 with a same-length but different segment refreshes summary; collapsing tgBtn clears body
    wfBtn1.__reactFiber$test.return.memoizedProps.segment.steps = [
      makeGenericStep('read_file'),
      makeGenericStep('edit_file'),
      makeGenericStep('run_command'),
    ];
    tgBtn.setAttribute('aria-expanded', 'false');
    dom.sandbox.__agClaudeStudio.refreshConfig({ stepTimelineStyle: 'guide' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(wfBtn1.getAttribute('data-ag-cs-wf-text'), '· 3 步工具');
    assert.equal(tgBody.hasAttribute('data-ag-cs-step-body'), false);
  } finally {
    dom.cleanup();
  }
});
