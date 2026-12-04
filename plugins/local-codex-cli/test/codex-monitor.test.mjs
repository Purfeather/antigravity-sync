import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { promisify } from 'node:util';

import { findCodexExecutable } from '../lib/codex-locator.mjs';
import {
  callCodexAppServer,
  consumeCodexResetCredit,
  normalizeRateLimitsResponse,
} from '../lib/codex-rpc.mjs';
import {
  classifyCodexCommand,
  inspectCodexProcesses,
  parseSessionFile,
  summarizeWorkState,
} from '../lib/work-status.mjs';
import { createMonitorService } from '../sidecars/monitor/main.mjs';
import {
  buildDockInjectionScript,
  isTrustedAntigravityTarget,
  startDockInjector,
} from '../sidecars/monitor/dock_injector.mjs';

function createMockSpawn(responder, writeReply = (child, line) => child.stdout.write(line)) {
  return () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
    };

    let buf = '';
    child.stdin.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id === 1 && msg.method === 'initialize') {
          child.stdout.write(JSON.stringify({ id: 1, result: { userAgent: 'mock' } }) + '\n');
        } else if (msg.id === 2) {
          const reply = responder(msg.method, msg.params);
          writeReply(child, JSON.stringify({ id: 2, result: reply }) + '\n');
        }
      }
    });

    return child;
  };
}

test('work status preserves the full CLI path and directory name under code page 936', {
  skip: process.platform !== 'win32',
}, async () => {
  const name = '项目 L 🚀';
  const cwd = `D:\\研发\\${name}`;
  const processes = await inspectCodexProcesses({
    // Use real Windows PowerShell pipes with a deterministic CIM record.
    execFileFn(file, args, options) {
      const command = [
        '[Console]::OutputEncoding = [Text.Encoding]::GetEncoding(936)',
        'function Get-CimInstance { [pscustomobject]@{ ProcessId = 42; CommandLine = $env:TEST_CODEX_CMD } }',
        args.at(-1),
      ].join('; ');
      return promisify(execFile)(file, [...args.slice(0, -1), command], {
        ...options,
        env: { ...process.env, TEST_CODEX_CMD: `codex.exe exec -C "${cwd}"` },
      });
    },
  });
  assert.equal(processes.activeCliJobs[0]?.cwd, cwd);
  assert.equal(summarizeWorkState({ processes }).detail, name);
});

test('Windows PATH discovery preserves a Unicode installation directory', () => {
  const dir = mkdtempSync(join(tmpdir(), '本地 CLI 🚀-'));
  try {
    const path = join(dir, 'codex.exe');
    writeFileSync(path, '');
    assert.deepEqual(findCodexExecutable({
      platform: 'win32', env: { Path: `"${dir}"`, PATHEXT: '.COM;.EXE' },
    }), { path, source: 'path' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('app-server preserves Unicode split across stdout and stderr chunks', async () => {
  const message = '目录 🚀';
  const call = (writeReply) => callCodexAppServer('mock-codex.exe', 'test', {}, {
    spawnFn: createMockSpawn(() => message, writeReply),
  });
  function writeBytes(stream, text) {
    for (const byte of Buffer.from(text, 'utf8')) stream.write(Buffer.from([byte]));
  }
  assert.equal(await call((child, line) => writeBytes(child.stdout, line)), message);
  await assert.rejects(call((child) => {
    writeBytes(child.stderr, message);
    child.emit('exit', 1);
  }), /目录 🚀/);
});

test('normalizeRateLimitsResponse parses primary window and reset cards cleanly', () => {
  const normalized = normalizeRateLimitsResponse({
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: 'codex',
      planType: 'prolite',
      primary: { usedPercent: 28, windowDurationMins: 10080, resetsAt: 1796791849 },
      secondary: { usedPercent: 60, windowDurationMins: 300, resetsAt: 1796200000 },
      credits: { hasCredits: false, unlimited: false, balance: '0' },
    },
    rateLimitResetCredits: {
      availableCount: 2,
      credits: [
        {
          id: 'RateLimitResetCredit_abc',
          resetType: 'codexRateLimits',
          status: 'available',
          grantedAt: 1794523012,
          expiresAt: 1797115012,
          title: 'Full reset',
          description: 'Free reset',
        },
      ],
    },
  });

  assert.equal(normalized.planType, 'prolite');
  assert.equal(normalized.primary.usedPercent, 28);
  assert.equal(normalized.primary.remainingPercent, 72);
  assert.equal(normalized.primary.windowLabel, '7 天窗口');
  assert.equal(normalized.secondary.windowLabel, '5 小时窗口');
  assert.equal(normalized.resetCredits.availableCount, 2);
  assert.equal(normalized.resetCredits.credits[0].id, 'RateLimitResetCredit_abc');
  assert.equal(normalized.resetCredits.credits[0].expiresAt, 1797115012000);
});

test('consumeCodexResetCredit sends idempotencyKey and maps all outcomes', async () => {
  let capturedParams = null;
  const mockSpawn = createMockSpawn((method, params) => {
    assert.equal(method, 'account/rateLimitResetCredit/consume');
    capturedParams = params;
    return { outcome: 'nothingToReset' };
  });

  const res = await consumeCodexResetCredit(
    'mock-codex.exe',
    { creditId: 'cred_1', idempotencyKey: 'uuid-123' },
    { spawnFn: mockSpawn }
  );

  assert.equal(capturedParams.creditId, 'cred_1');
  assert.equal(capturedParams.idempotencyKey, 'uuid-123');
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'nothingToReset');
  assert.match(res.message, /未扣除重置卡/);
});

test('createMonitorService blocks reset credit redemption without confirm=true', async () => {
  let called = false;
  const svc = createMonitorService({
    findCodexExecutable: () => ({ path: 'mock-codex.exe', source: 'path' }),
    getCodexVersion: () => 'codex-cli 0.171.0',
    getCodexLoginStatus: () => ({ loggedIn: true, raw: 'Logged in using ChatGPT' }),
    consumeCodexResetCredit: async () => {
      called = true;
      return { ok: true, outcome: 'reset', message: 'ok' };
    },
  });

  const blocked = await svc.consumeResetCredit({ confirm: false, creditId: 'cred_1' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.outcome, 'confirmationRequired');
  assert.equal(called, false);
});

test('classifyCodexCommand and summarizeWorkState detect CLI review and active sessions', () => {
  assert.equal(classifyCodexCommand('codex.exe exec review --uncommitted'), 'review');
  assert.equal(classifyCodexCommand('codex.exe exec -s read-only -'), 'exec');
  assert.equal(classifyCodexCommand('codex.exe app-server --stdio'), 'app-server');
  assert.equal(classifyCodexCommand('codex.exe -c foo=bar exec-server --concurrent-requests 32'), 'exec-server');

  const working = summarizeWorkState({
    loginStatus: { loggedIn: true, raw: 'Logged in' },
    processes: {
      desktopRunning: true,
      activeCliJobs: [{ pid: 1234, mode: 'review', cwd: 'D:\\repo\\my-app', elapsedSec: 12 }],
    },
    sessionScan: { activeSessions: [] },
  });
  assert.equal(working.state, 'working');
  assert.equal(working.label, '代码审查中');
  assert.match(working.detail, /my-app/);
});

test('parseSessionFile extracts session meta, model, tokens, and fallback rate limits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-mon-test-'));
  try {
    const file = join(dir, '会话记录.jsonl');
    const cwd = join(dir, '工作区', '项目 🚀');
    const lines = [
      JSON.stringify({
        timestamp: '2026-12-03T01:00:00.000Z',
        type: 'session_meta',
        payload: { id: 'sess-1', cwd, originator: 'codex_exec', cli_version: '0.171.0' },
      }),
      JSON.stringify({
        timestamp: '2026-12-03T01:00:02.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-5.4' },
      }),
      JSON.stringify({
        timestamp: '2026-12-03T01:00:05.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { total_tokens: 42000 } },
          rate_limits: {
            plan_type: 'prolite',
            primary: { used_percent: 33, window_minutes: 10080, resets_at: 1796791849 },
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-03T01:00:08.000Z',
        type: 'response_item',
        payload: { type: 'reasoning' },
      }),
    ];
    writeFileSync(file, lines.join('\n') + '\n', 'utf8');
    const now = Date.now();
    const parsed = parseSessionFile(file, now - 5000, now);
    assert.equal(parsed.cwd, cwd);
    assert.equal(parsed.projectName, '项目 🚀');
    assert.equal(parsed.model, 'gpt-5.4');
    assert.equal(parsed.totalTokens, 42000);
    assert.equal(parsed.isActive, true);
    assert.equal(parsed.rateLimitsSnapshot.primary.usedPercent, 33);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDockInjectionScript generates syntactically valid JS with Claude Studio mutual exclusion and toolbar sync', () => {
  const script = buildDockInjectionScript('test-nonce');
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /ag-cs-pinned-dock/);
  assert.match(script, /cm-pinned-dock/);
  assert.match(script, /collapseClaudeStudioDockIfOpen/);
  assert.match(script, /findDirectChildAnchor/);
  assert.match(script, /__codexMonitorDockDispose/);
});

test('isTrustedAntigravityTarget rejects external web pages and accepts loopback Hub pages', () => {
  assert.equal(isTrustedAntigravityTarget({ type: 'page', url: 'https://127.0.0.1:52638/', webSocketDebuggerUrl: 'ws://127.0.0.1/1' }), true);
  assert.equal(isTrustedAntigravityTarget({ type: 'page', url: 'http://localhost:52638/c/1', webSocketDebuggerUrl: 'ws://127.0.0.1/2' }), true);
  assert.equal(isTrustedAntigravityTarget({ type: 'page', url: 'https://evil.example.com/', webSocketDebuggerUrl: 'ws://127.0.0.1/3' }), false);
  assert.equal(isTrustedAntigravityTarget({ type: 'page', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://127.0.0.1/4' }), false);
  assert.equal(isTrustedAntigravityTarget({ type: 'iframe', url: 'https://127.0.0.1:52638/', webSocketDebuggerUrl: 'ws://127.0.0.1/5' }), false);
});

test('startDockInjector deduplicates slow handshakes, cancels cleanly on stop, isolates RPC context, and reports accurate toggle results', async () => {
  const sockets = [];
  let redeemCalls = 0;

  class MockWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.closed = 0;
      this.mounted = 0;
      this.toggleReturn = undefined;
      sockets.push(this);
    }
    open() {
      if (this.closed) return;
      this.readyState = 1;
      this.onopen?.();
    }
    send(raw) {
      const msg = JSON.parse(raw);
      this.sent.push(msg);
      if (msg.method === 'Page.getFrameTree') {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { frameTree: { frame: { id: 'F1', url: 'https://127.0.0.1:52638/' } } } }) }));
      } else if (msg.method === 'Page.createIsolatedWorld') {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { executionContextId: 77 } }) }));
      } else if (msg.method === 'Runtime.evaluate') {
        if (String(msg.params?.expression || '').includes("return 'mounted'")) {
          this.mounted++;
        }
        const val = String(msg.params?.expression || '').includes('__codexMonitorToggleDock')
          ? this.toggleReturn
          : 'ok';
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { value: val } } }) }));
      } else {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: {} }) }));
      }
    }
    close() {
      this.closed++;
      this.readyState = 3;
      this.onclose?.();
    }
  }

  // Case 1: Slow handshake + stop() leaves 0 sockets and 0 post-stop injections
  const dock1 = startDockInjector(
    {
      getStatus: async () => ({ ok: true }),
      consumeResetCredit: async () => { redeemCalls++; return { ok: true, outcome: 'reset' }; },
    },
    {
      WebSocketCtor: MockWS,
      readPortFn: () => '9222',
      fetchTargetsFn: async () => [
        { id: 't1', type: 'page', url: 'https://127.0.0.1:52638/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/t1' },
        { id: 'evil', type: 'page', url: 'https://untrusted.example/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/evil' },
      ],
    }
  );

  await new Promise((r) => setImmediate(r));
  assert.equal(sockets.length, 1, 'Should only connect to trusted loopback target');
  await dock1.stop();
  sockets[0].open();
  await new Promise((r) => setImmediate(r));
  assert.equal(dock1.getSocketCount(), 0);
  assert.equal(sockets[0].mounted, 0, 'Must not inject after stop()');

  // Case 2: Isolated executionContextId & nonce guard + toggleDock accuracy
  sockets.length = 0;
  const dock2 = startDockInjector(
    {
      getStatus: async () => ({ ok: true }),
      consumeResetCredit: async () => { redeemCalls++; return { ok: true, outcome: 'reset' }; },
    },
    {
      WebSocketCtor: MockWS,
      readPortFn: () => '9222',
      fetchTargetsFn: async () => [
        { id: 't2', type: 'page', url: 'https://127.0.0.1:52638/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/t2' },
      ],
    }
  );
  await new Promise((r) => setImmediate(r));
  sockets[0].open();
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  assert.equal(sockets[0].mounted, 1);

  // Untrusted contextId 1 (main world) trying to redeem must be ignored
  await sockets[0].onmessage({
    data: JSON.stringify({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__codexMonitorDockRpc',
        executionContextId: 1,
        payload: JSON.stringify({ callId: 'c1', endpoint: '/api/reset-credit/consume', data: { confirm: true } }),
      },
    }),
  });
  assert.equal(redeemCalls, 0, 'Main world executionContextId must be rejected');

  // toggleDock returns ok:false when helper returns undefined
  sockets[0].toggleReturn = undefined;
  const badToggle = await dock2.toggleDock(true);
  assert.equal(badToggle.ok, false);

  // toggleDock returns ok:true with real mounted state
  sockets[0].toggleReturn = { ok: true, open: true, mounted: true };
  const goodToggle = await dock2.toggleDock(true);
  assert.deepEqual(goodToggle, { ok: true, open: true, mounted: true });

  await dock2.stop();
});
