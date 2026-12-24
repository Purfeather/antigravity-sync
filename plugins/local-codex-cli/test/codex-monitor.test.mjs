import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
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
import {
  runSessionCleanup,
  selectCleanupCandidates,
} from '../lib/session-cleanup.mjs';
import { createMonitorService, registerMonitorRoutes, startStandalone } from '../sidecars/monitor/main.mjs';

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
  assert.equal(classifyCodexCommand('codex.exe exec -s workspace-write -C "D:\\repo" resume 01a263ff-8089-72e3-8860-4a86f807aba7 -'), 'exec');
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

test('inspectCodexProcesses extracts sandbox from both -s before resume and -c sandbox_mode after resume', async () => {
  const mockProcs = [
    {
      ProcessId: 4001,
      ParentProcessId: 100,
      CreationDate: `/Date(${Date.now() - 5000})/`,
      CommandLine: 'codex.exe exec -s workspace-write -C "D:\\repo\\app" --color never resume 01a263ff-8089-72e3-8860-4a86f807aba7 -o out.md -',
    },
    {
      ProcessId: 4002,
      ParentProcessId: 100,
      CreationDate: `/Date(${Date.now() - 3000})/`,
      CommandLine: 'codex.exe exec resume -c \'sandbox_mode="workspace-write"\' -m gpt-6.2-astra 01a263ff-8089-72e3-8860-4a86f807aba7 -',
    },
  ];
  const res = await inspectCodexProcesses({
    platform: 'win32',
    execFileFn: async () => ({ stdout: JSON.stringify(mockProcs) }),
  });
  assert.equal(res.activeCliJobs.length, 2);
  assert.equal(res.activeCliJobs[0].mode, 'exec');
  assert.equal(res.activeCliJobs[0].cwd, 'D:\\repo\\app');
  assert.equal(res.activeCliJobs[0].sandbox, 'workspace-write');
  assert.equal(res.activeCliJobs[1].mode, 'exec');
  assert.equal(res.activeCliJobs[1].sandbox, 'workspace-write');
  assert.equal(res.activeCliJobs[1].model, 'gpt-6.2-astra');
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

test('createMonitorService returns redeem result immediately without blocking on secondary status read', async () => {
  let statusReads = 0;
  const svc = createMonitorService({
    findCodexExecutable: () => ({ path: 'mock-codex.exe', source: 'path' }),
    getCodexVersion: () => 'codex-cli 0.171.0',
    getCodexLoginStatus: () => ({ loggedIn: true, raw: 'Logged in using ChatGPT' }),
    fetchCodexRateLimits: async () => {
      statusReads++;
      return { primary: { usedPercent: 0, remainingPercent: 100 } };
    },
    consumeCodexResetCredit: async () => ({
      ok: false,
      outcome: 'nothingToReset',
      message: '未扣除重置卡',
    }),
  });

  const res = await svc.consumeResetCredit({ confirm: true, creditId: 'cred_1', idempotencyKey: 'k1' });
  assert.equal(res.outcome, 'nothingToReset');
  assert.equal(statusReads, 0, 'consumeResetCredit should not block on secondary rate-limit fetch');
});

test('selectCleanupCandidates only picks old non-pinned non-active codex_exec sessions', () => {
  const now = Date.UTC(2026, 11, 11, 12, 0, 0);
  const DAY = 86_400_000;
  const sessions = [
    // Should match: old codex_exec
    { id: '01a263ff-8089-72e3-8860-4a86f807aba1', source: 'exec', originator: 'codex_exec', updatedAt: now - 10 * DAY, archived: false, isPinned: false },
    // Skip: Desktop vscode session
    { id: '01a263ff-8089-72e3-8860-4a86f807aba2', source: 'vscode', originator: 'Codex Desktop', updatedAt: now - 20 * DAY, archived: false, isPinned: false },
    // Skip: pinned exec session
    { id: '01a263ff-8089-72e3-8860-4a86f807aba3', source: 'exec', originator: 'codex_exec', updatedAt: now - 15 * DAY, archived: false, isPinned: true },
    // Skip: too recent (< 7 days)
    { id: '01a263ff-8089-72e3-8860-4a86f807aba4', source: 'exec', originator: 'codex_exec', updatedAt: now - 2 * DAY, archived: false, isPinned: false },
    // Skip: active (< 60s) even when days=0
    { id: '01a263ff-8089-72e3-8860-4a86f807aba5', source: 'exec', originator: 'codex_exec', updatedAt: now - 10_000, archived: false, isPinned: false },
    // Skip: invalid UUID
    { id: 'not-a-uuid', source: 'exec', originator: 'codex_exec', updatedAt: now - 30 * DAY, archived: false, isPinned: false },
  ];

  const picked7 = selectCleanupCandidates(sessions, { now, days: 7, mode: 'delete' });
  assert.deepEqual(picked7.map((s) => s.id), ['01a263ff-8089-72e3-8860-4a86f807aba1']);

  const picked0 = selectCleanupCandidates(sessions, { now, days: 0, mode: 'delete' });
  assert.deepEqual(
    picked0.map((s) => s.id),
    ['01a263ff-8089-72e3-8860-4a86f807aba1', '01a263ff-8089-72e3-8860-4a86f807aba4']
  );
});

test('runSessionCleanup enforces UUID validation, dry-run safety, and official CLI args', async (t) => {
  const codexHome = createTestHome(t);
  const common = { codexHome, now: monitorNow, inspectCodexProcesses: async () => ({ activeCliJobs: [] }) };
  writeRollout(codexHome, { id: '01a263ff-8089-72e3-8860-4a86f807aba7', source: 'exec' }, 120_000);
  const invalid = await runSessionCleanup({ id: 'bad-id', apply: true });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /Invalid session UUID/);

  const calls = [];
  const dryRun = await runSessionCleanup({
    ...common,
    id: '01a263ff-8089-72e3-8860-4a86f807aba7',
    apply: false,
    codexPath: 'mock-codex.exe',
    execFileSyncFn: (...args) => {
      calls.push(args);
      return 'ok';
    },
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.matchedCount, 1);
  assert.equal(calls.length, 0, 'dry-run must not invoke codex.exe');

  const delRes = await runSessionCleanup({
    ...common,
    id: '01a263ff-8089-72e3-8860-4a86f807aba7',
    mode: 'delete',
    apply: true,
    codexPath: 'mock-codex.exe',
    execFileSyncFn: (exe, args) => {
      calls.push([exe, args]);
      return 'Deleted session 01a263ff-8089-72e3-8860-4a86f807aba7.';
    },
  });
  assert.equal(delRes.ok, true);
  assert.equal(delRes.succeededCount, 1);
  assert.deepEqual(calls[0], ['mock-codex.exe', ['delete', '--force', '01a263ff-8089-72e3-8860-4a86f807aba7']]);

  const archRes = await runSessionCleanup({
    ...common,
    id: '01a263ff-8089-72e3-8860-4a86f807aba7',
    mode: 'archive',
    apply: true,
    codexPath: 'mock-codex.exe',
    execFileSyncFn: (exe, args) => {
      calls.push([exe, args]);
      return 'Archived session 01a263ff-8089-72e3-8860-4a86f807aba7.';
    },
  });
  assert.equal(archRes.ok, true);
  assert.deepEqual(calls[1], ['mock-codex.exe', ['archive', '01a263ff-8089-72e3-8860-4a86f807aba7']]);
});

const monitorNow = Date.UTC(2026, 11, 14, 8);
const uuid = (n) => `01a263ff-8089-72e3-8860-${String(n).padStart(12, '0')}`;

function mockMonitor(overrides = {}) {
  return createMonitorService({
    now: () => monitorNow,
    findCodexExecutable: () => ({ path: 'mock-codex.exe', source: 'path' }),
    getCodexVersion: () => 'codex-cli test',
    getCodexLoginStatus: () => ({ loggedIn: true }),
    inspectCodexProcesses: async () => ({ activeCliJobs: [] }),
    fetchCodexRateLimits: async () => ({ source: 'rpc' }),
    execFileFn: async () => assert.fail('Unexpected CLI invocation'),
    ...overrides,
  });
}

function createTestHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'codex-monitor-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'sessions'));
  return home;
}

function writeRollout(home, meta, age, events = []) {
  const path = join(home, 'sessions', `${meta.id}.jsonl`);
  const lines = [{ type: 'session_meta', payload: meta }, ...events];
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const date = new Date(monitorNow - age);
  utimesSync(path, date, date);
  return path;
}

test('JSONL fallback finds older exec sessions beyond six Desktop rollouts and retains Desktop quota', async (t) => {
  const codexHome = createTestHome(t);
  writeRollout(codexHome, { id: uuid(1), source: 'exec', cwd: join(codexHome, 'project') }, 100_000, [
    { type: 'turn_context', payload: { model: 'test-model' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 456 } } } },
    { type: 'event_msg', payload: { type: 'task_complete' } },
  ]);
  writeRollout(codexHome, { id: uuid(2), originator: 'codex_exec', is_pinned: true }, 90_000);
  writeRollout(codexHome, { id: uuid(3), source: 'exec', archived: true }, 80_000);
  for (let i = 0; i < 8; i++) {
    writeRollout(codexHome, { id: uuid(10 + i), source: 'vscode', originator: 'Codex Desktop' }, i * 1000, [
      { type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 31 + i } } } },
    ]);
  }
  const svc = mockMonitor({
    codexHome,
    fetchCodexRateLimits: async () => { throw new Error('offline'); },
  });
  const status = await svc.getStatus();
  assert.equal(status.rpcError, 'offline');
  assert.equal(status.rateLimits.source, 'jsonl-cache');
  assert.equal(status.rateLimits.primary.usedPercent, 31);
  assert.equal(status.workState.state, 'idle');
  assert.deepEqual(status.sessions.map((s) => s.id), [uuid(2), uuid(1)]);
  const [pinned, idle] = status.sessions;
  assert.equal(pinned.canDelete, false);
  assert.match(pinned.deleteBlockedReason, /置顶/);
  assert.equal(idle.projectName, 'project');
  assert.equal(idle.model, 'test-model');
  assert.equal(idle.lastEventKind, 'completed');
  assert.equal(idle.totalTokens, 456);
  assert.ok(idle.sizeBytes > 0);
  assert.equal(idle.canDelete, true);
  assert.equal(idle.deleteBlockedReason, null);
});

test('SQLite is authoritative for visibility, tokens and pins, and recent rollout activity protects stale rows', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const codexHome = createTestHome(t);
  const path = writeRollout(codexHome, { id: uuid(1), source: 'exec' }, 5000, [
    { type: 'response_item', payload: { type: 'reasoning' } },
  ]);
  writeRollout(codexHome, { id: uuid(9), source: 'exec' }, 120_000);
  const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE threads (id TEXT, source TEXT, originator TEXT, updated_at_ms INTEGER, archived INTEGER, is_pinned INTEGER, tokens_used INTEGER, rollout_path TEXT, title TEXT)');
    const add = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const old = monitorNow - 120_000;
    add.run(uuid(1), 'exec', '', old, 0, 0, 7000, path, 'active');
    add.run(uuid(2), '', 'codex_exec', old, 0, 1, 8000, '', 'pinned');
    add.run(uuid(3), 'vscode', 'Codex Desktop', old, 0, 0, 0, '', '');
    add.run(uuid(4), '', 'codex_work_desktop', old, 0, 0, 0, '', '');
    add.run(uuid(5), 'vscode', '', old, 0, 0, 0, '', '');
    add.run(uuid(6), 'cli', 'codex_cli_rs', old, 0, 0, 0, '', '');
    add.run(uuid(7), '<subagent>', '<subagent>', old, 0, 0, 0, '', '');
    add.run(uuid(8), 'exec', 'codex_exec', old, 1, 0, 0, '', '');
  } finally {
    db.close();
  }
  const calls = [];
  const svc = mockMonitor({ codexHome, execFileFn: async (...args) => calls.push(args) });
  const status = await svc.getStatus();
  assert.deepEqual(status.sessions.map((s) => s.id), [uuid(1), uuid(2)]);
  assert.equal(status.workState.state, 'working');
  const [active, pinned] = status.sessions;
  assert.equal(active.totalTokens, 7000);
  assert.equal(active.isActive, true);
  assert.equal(active.canDelete, false);
  assert.equal(pinned.title, 'pinned');
  assert.equal(pinned.isPinned, true);
  assert.equal((await svc.deleteExecSessions({ confirm: true, id: active.id })).ok, false);
  assert.equal((await svc.deleteExecSessions({ confirm: true, scope: 'idle', ids: [active.id, pinned.id] })).deletedCount, 0);
  assert.deepEqual(calls, []);
});

test('summarizeWorkState ignores active Desktop and archived sessions without CLI jobs', () => {
  const activeSessions = [
    { source: 'vscode', originator: 'Codex Desktop' },
    { source: 'exec', archived: true },
  ];
  assert.equal(summarizeWorkState({ sessionScan: { activeSessions } }).state, 'idle');
  activeSessions.push({ source: 'exec', projectName: 'visible' });
  assert.match(summarizeWorkState({ sessionScan: { activeSessions } }).detail, /visible/);
});

test('a failed forced RPC refresh prefers the JSONL snapshot over stale cached RPC data', async () => {
  let online = true;
  const svc = mockMonitor({
    listCodexSessions: async () => ({ sessions: [] }),
    scanCodexSessions: () => ({ fallbackRateLimits: { source: 'jsonl-cache' } }),
    fetchCodexRateLimits: async () => {
      if (!online) throw new Error('offline');
      return { source: 'app-server' };
    },
  });
  assert.equal((await svc.getStatus()).rateLimits.source, 'app-server');
  online = false;
  assert.equal((await svc.getStatus({ force: true })).rateLimits.source, 'jsonl-cache');
});

function cleanupFixtures() {
  const idle = { source: 'exec', updatedAt: monitorNow - 60_000, sizeBytes: 123 };
  return [
    { ...idle, id: uuid(1) },
    { ...idle, id: uuid(2), source: 'vscode', originator: 'Codex Desktop' },
    { ...idle, id: uuid(3), isPinned: true },
    { ...idle, id: uuid(4), archived: true },
    { ...idle, id: uuid(5), updatedAt: monitorNow - 59_999 },
    { ...idle, id: uuid(6), isActive: true },
    { ...idle, id: uuid(7), updatedAt: 0 },
    { ...idle, id: 'not-a-uuid' },
    { ...idle, id: uuid(8), source: '', originator: 'codex_exec', sizeBytes: 456 },
  ];
}

test('single delete requires strict confirmation, validated current membership and the full safety checks', async () => {
  const calls = [];
  const svc = mockMonitor({
    listCodexSessions: async () => ({ sessions: cleanupFixtures() }),
    execFileFn: async (exe, args) => calls.push([exe, args]),
  });
  for (const confirm of [undefined, 'true', false, 1]) {
    assert.equal((await svc.deleteExecSessions({ confirm, id: uuid(1) })).outcome, 'confirmationRequired');
  }
  for (const [id, reason] of [
    ['not-a-uuid', /UUID/], [[uuid(1)], /UUID/], [uuid(99), /找不到/], [uuid(2), /codex_exec/],
    [uuid(3), /置顶/], [uuid(4), /归档/], [uuid(5), /60 秒/], [uuid(6), /活跃/], [uuid(7), /时间/],
  ]) {
    const result = await svc.deleteExecSessions({ confirm: true, id });
    assert.equal(result.ok, false);
    assert.match(result.message, reason);
    assert.equal(result.deletedCount, 0);
  }
  assert.equal((await svc.deleteExecSessions({ confirm: true, id: uuid(1), scope: 'idle' })).ok, false);
  assert.deepEqual(calls, []);
  const result = await svc.deleteExecSessions({ confirm: true, id: uuid(1) });
  assert.equal(result.ok, true);
  assert.equal(result.deletedCount, 1);
  assert.equal(result.reclaimedBytes, 123);
  assert.deepEqual(calls, [['mock-codex.exe', ['delete', '--force', uuid(1)]]]);
});

test('idle cleanup serializes CLI calls, rejects concurrent requests and counts only successful bytes', async () => {
  const calls = [];
  let running = 0;
  const svc = mockMonitor({
    listCodexSessions: async () => ({ sessions: cleanupFixtures() }),
    execFileFn: async (exe, args) => {
      assert.equal(running++, 0);
      calls.push(args);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
      if (calls.length === 4) throw new Error('CLI failed');
    },
  });
  const batch = { confirm: true, scope: 'idle', ids: [uuid(1), uuid(8)] };
  const first = svc.deleteExecSessions(batch);
  assert.equal((await svc.deleteExecSessions({ confirm: true, id: uuid(1) })).outcome, 'busy');
  const result = await first;
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [['delete', '--force', uuid(1)], ['delete', '--force', uuid(8)]]);
  assert.equal(result.deletedCount, 2);
  assert.equal(result.failedCount, 0);
  assert.equal(result.reclaimedBytes, 579);
  const partial = await svc.deleteExecSessions(batch);
  assert.equal(partial.ok, false);
  assert.equal(partial.deletedCount, 1);
  assert.equal(partial.failedCount, 1);
  assert.equal(partial.reclaimedBytes, 123);
  assert.match(partial.results[1].error, /CLI failed/);
});

test('batch never expands beyond preview and rechecks pins between CLI calls', async () => {
  const sessions = cleanupFixtures();
  const calls = [];
  const svc = mockMonitor({
    listCodexSessions: async () => ({ sessions: structuredClone(sessions) }),
    execFileFn: async (_, args) => {
      calls.push(args.at(-1));
      sessions.at(-1).isPinned = true;
    },
  });
  const batch = { confirm: true, scope: 'idle', ids: [uuid(1), uuid(8)] };
  await svc.deleteExecSessions({ ...batch, ids: [uuid(8)] });
  assert.deepEqual(calls, [uuid(8)]);
  sessions.at(-1).isPinned = false;
  const result = await svc.deleteExecSessions(batch);
  assert.deepEqual(calls, [uuid(8), uuid(1)]);
  assert.match(result.results[1].error, /置顶/);
});

test('JSONL batch rechecks the selected rollout and protects new activity during deletion', async (t) => {
  const codexHome = createTestHome(t);
  for (const id of [uuid(1), uuid(2)]) {
    writeRollout(codexHome, { id, source: 'exec' }, 120_000);
  }
  const calls = [];
  const svc = mockMonitor({
    codexHome,
    execFileFn: async (_, args, options) => {
      assert.equal(options.env.CODEX_HOME, codexHome);
      calls.push(args.at(-1));
      const otherId = args.at(-1) === uuid(1) ? uuid(2) : uuid(1);
      writeRollout(codexHome, { id: otherId, source: 'exec' }, 1000);
    },
  });
  const result = await svc.deleteExecSessions({ confirm: true, scope: 'idle', ids: [uuid(1), uuid(2)] });
  assert.equal(calls.length, 1);
  assert.equal(result.deletedCount, 1);
  assert.match(result.results[1].error, /活跃/);
});

test('SQLite batch rechecks updated rows by UUID and rejects new pins while keeping other idle targets', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const codexHome = createTestHome(t);
  const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, source TEXT, updated_at_ms INTEGER, is_pinned INTEGER, archived INTEGER, rollout_path TEXT)');
    const add = db.prepare("INSERT INTO threads VALUES (?, 'exec', ?, 0, 0, ?)");
    const ids = [uuid(1), uuid(2), uuid(3)];
    for (const id of ids) add.run(id, monitorNow - 120_000, writeRollout(codexHome, { id, source: 'exec' }, 120_000));
    const calls = [];
    let pinned;
    const svc = mockMonitor({
      codexHome,
      execFileFn: async (_, args) => {
        calls.push(args.at(-1));
        if (calls.length === 1) {
          pinned = calls[0] === uuid(1) ? uuid(2) : uuid(1);
          db.prepare('UPDATE threads SET is_pinned = 1 WHERE id = ?').run(pinned);
        }
      },
    });
    const result = await svc.deleteExecSessions({ confirm: true, scope: 'idle', ids });
    assert.equal(result.deletedCount, 2);
    assert.equal(calls.includes(pinned), false);
    assert.match(result.results.find((r) => r.id === pinned).error, /置顶/);
  } finally {
    db.close();
  }
});

test('cleanup POST route enforces confirmation and standalone denies both write endpoints', async (t) => {
  const routes = new Map();
  const calls = [];
  registerMonitorRoutes({
    page(path, handler) { routes.set(path, handler); },
    api(path, handler, method) { routes.set(`${method} ${path}`, handler); },
  }, Response, mockMonitor({
    listCodexSessions: async () => ({ sessions: cleanupFixtures() }),
    execFileFn: async (_, args) => calls.push(args.at(-1)),
  }));
  const cleanup = routes.get('POST /api/sessions/cleanup');
  assert.equal((await cleanup({ scope: 'idle', confirm: 'true' })).outcome, 'confirmationRequired');
  const html = await routes.get('/')().text();
  const writeToken = html.match(/const writeToken = '([0-9a-f-]+)'/)[1];
  for (const token of [undefined, 'invalid']) {
    const body = { writeToken: token, confirm: true, id: uuid(1) };
    assert.equal((await cleanup(body)).outcome, 'forbidden');
    assert.equal((await routes.get('POST /api/reset-credit/consume')(body)).outcome, 'forbidden');
  }
  assert.deepEqual(calls, []);
  assert.equal((await cleanup({ writeToken, confirm: true, id: uuid(1) })).deletedCount, 1);
  assert.deepEqual(calls, [uuid(1)]);
  const server = await startStandalone(0);
  t.after(() => server.close());
  if (!server.listening) await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const origin of ['https://example.org', 'http://localhost:1234', 'null']) {
    const res = await fetch(base + '/api/refresh', { method: 'POST', headers: { origin } });
    assert.equal(res.status, 403);
  }
  assert.match(await (await fetch(base + '/preload.js')).text(), /readOnly: true/);
  for (const path of ['/api/sessions/cleanup', '/api/reset-credit/consume']) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', body: JSON.stringify({ confirm: path === '/api/sessions/cleanup', id: uuid(99) }),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).outcome, 'standaloneReadOnly');
  }
});

test('NTFS stale mtime must not hide a recent tail, a recent completion or a long silent turn', async (t) => {
  const codexHome = createTestHome(t);
  const calls = [];
  const svc = mockMonitor({ codexHome, execFileFn: async (_, args) => calls.push(args) });
  for (const [n, type, age] of [[1, 'agent_reasoning', 1000], [2, 'task_complete', 59_999], [3, 'task_started', 180_000]]) {
    writeRollout(codexHome, { id: uuid(n), source: 'exec' }, 600_000, [
      { timestamp: new Date(monitorNow - age).toISOString(), type: 'event_msg', payload: { type } },
    ]);
  }
  for (let i = 10; i < 42; i++) writeRollout(codexHome, { id: uuid(i), source: 'exec' }, 210_000);
  const status = await svc.getStatus();
  assert.equal(status.sessions[0].updatedAt, monitorNow - 1000);
  assert.deepEqual(status.sessions.slice(0, 3).map(s => s.isActive), [true, false, true]);
  for (const id of [uuid(1), uuid(2), uuid(3)]) {
    assert.equal(status.sessions.find(s => s.id === id).canDelete, false);
    assert.equal((await svc.deleteExecSessions({ confirm: true, id })).ok, false);
  }
  assert.deepEqual(calls, []);
});

test('conflicting sources, ambiguous UUIDs and invalid batches cannot reach the CLI', async () => {
  const calls = [];
  const idle = cleanupFixtures()[0];
  const sessions = [
    ...['cli', 'vscode', '<subagent>', { subagent: {} }].map((source, i) =>
      ({ ...idle, id: uuid(10 + i), source, originator: 'codex_exec' })),
    ...['Codex Desktop', 'codex_work_desktop', '<subagent>'].map((originator, i) =>
      ({ ...idle, id: uuid(20 + i), originator })),
    idle, { ...idle, id: idle.id.toUpperCase(), isPinned: true },
  ];
  const svc = mockMonitor({
    listCodexSessions: async () => ({ sessions }),
    execFileFn: async (_, args) => calls.push(args),
  });
  assert.deepEqual((await svc.getStatus()).sessions, []);
  assert.deepEqual(selectCleanupCandidates(sessions, { days: 0, now: monitorNow }), []);
  for (const { id } of sessions) assert.equal((await svc.deleteExecSessions({ id, confirm: true })).ok, false);
  for (const ids of [undefined, [], null, uuid(1), [uuid(1), 'bad'], [[uuid(1)]]]) {
    assert.equal((await svc.deleteExecSessions({ confirm: true, scope: 'idle', ids })).outcome, 'invalidId');
  }
  assert.deepEqual(calls, []);
});

test('CIM failure and CLI jobs with unknown cwd or a resume in another directory block cleanup', async (t) => {
  assert.equal(classifyCodexCommand('codex.exe "exec" "check app-server now"'), 'exec');
  const failure = await inspectCodexProcesses({
    platform: 'win32', execFileFn: async () => { throw new Error('Access denied'); },
  });
  assert.equal(failure.inspectionFailed, true);
  const codexHome = createTestHome(t);
  const calls = [];
  const id = uuid(1);
  writeRollout(codexHome, { id, source: 'exec' }, 600_000, [{ type: 'event_msg', payload: { type: 'task_complete' } }]);
  for (const processes of [failure, { activeCliJobs: [{ mode: 'exec' }] }, { activeCliJobs: [{ cwd: 'elsewhere' }] }]) {
    const inspect = async () => processes;
    const svc = mockMonitor({ codexHome, inspectCodexProcesses: inspect, execFileFn: async () => calls.push(id) });
    const [session] = (await svc.getStatus()).sessions;
    assert.equal(session.canDelete, false);
    assert.match(session.deleteBlockedReason, /CLI/);
    assert.equal((await svc.deleteExecSessions({ confirm: true, id })).ok, false);
    const result = await runSessionCleanup({
      id, codexHome, now: monitorNow, apply: true, codexPath: 'mock', inspectCodexProcesses: inspect,
      execFileSyncFn: () => calls.push(id),
    });
    assert.equal(result.ok, false);
  }
  assert.deepEqual(calls, []);
});

test('first target is rechecked, new jobs stop subsequent calls and duplicate preview IDs run once', async () => {
  const sessions = cleanupFixtures();
  const calls = [];
  let running = false;
  let pin = true;
  const svc = mockMonitor({
    listCodexSessions: async () => ({ sessions: structuredClone(sessions) }),
    inspectCodexProcesses: async () => {
      sessions[0].isPinned = pin;
      return { activeCliJobs: running ? [{ mode: 'exec' }] : [] };
    },
    execFileFn: async (_, args) => {
      calls.push(args.at(-1));
      running = true;
    },
  });
  assert.match((await svc.deleteExecSessions({ confirm: true, id: uuid(1) })).message, /置顶/);
  assert.deepEqual(calls, []);
  pin = sessions[0].isPinned = false;
  const result = await svc.deleteExecSessions({ confirm: true, scope: 'idle', ids: [uuid(1), uuid(1), uuid(8)] });
  assert.deepEqual(calls, [uuid(1)]);
  assert.equal(result.failedCount, 1);
  assert.match(result.results[1].error, /CLI/);
});

test('SQLite checks stale NTFS activity, metadata, flags, UUID, broken tails and unreadable database fallback', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const codexHome = createTestHome(t);
  const calls = [];
  const svc = mockMonitor({ codexHome, execFileFn: async () => calls.push('delete') });
  const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  const old = monitorNow - 300_000;
  try {
    db.exec('CREATE TABLE threads (id TEXT, source TEXT, updated_at_ms INTEGER, archived INTEGER, is_pinned INTEGER, rollout_path TEXT, model TEXT)');
    const add = db.prepare("INSERT INTO threads VALUES (?, 'exec', ?, 0, 0, ?, 'sqlite-model')");
    for (const [n, extra] of [[1, {}], [2, { isPinned: true }], [3, { archived: true }], [4, { source: 'cli' }], [5, {}]]) {
      const events = n === 1 ? [{
        timestamp: new Date(monitorNow - 2000).toISOString(), type: 'event_msg', payload: { type: 'task_started' },
      }] : [];
      const path = writeRollout(codexHome, { id: uuid(n), source: 'exec', title: 'fallback', ...extra }, 300_000, events);
      if (n === 5) {
        appendFileSync(path, '{"timestamp":');
        utimesSync(path, new Date(old), new Date(old));
      }
      add.run(uuid(n), old, path);
    }
    add.run(uuid(6), old, join(codexHome, 'sessions', uuid(2) + '.jsonl'));
    add.run(uuid(7), old, join(codexHome, 'missing.jsonl'));
    const { sessions } = await svc.getStatus();
    const first = sessions[0];
    assert.equal(first.model, 'sqlite-model');
    assert.equal(first.title, 'fallback');
    assert.equal(first.updatedAt, monitorNow - 2000);
    assert.equal(first.isActive, true);
    assert.equal(sessions.some(s => s.canDelete), false);
    for (let i = 1; i <= 7; i++) assert.equal((await svc.deleteExecSessions({ confirm: true, id: uuid(i) })).ok, false);
  } finally {
    db.close();
  }
  writeRollout(codexHome, { id: uuid(9), source: 'exec' }, 300_000);
  writeFileSync(join(codexHome, 'state_6.sqlite'), 'corrupt');
  assert.equal((await svc.getStatus()).sessions.find(s => s.id === uuid(9)).canDelete, false);
  assert.equal((await svc.deleteExecSessions({ confirm: true, id: uuid(9) })).ok, false);
  assert.deepEqual(calls, []);
});

test('cleanup script uses CODEX_HOME and never turns a missing or protected --id into a batch', async (t) => {
  const codexHome = createTestHome(t);
  const script = fileURLToPath(new URL('../skills/local-codex-cli/scripts/codex-cleanup.mjs', import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [script, '--json', ...args], {
    env: { ...process.env, CODEX_HOME: codexHome },
  });
  const old = new Date(Date.now() - 10 * 86_400_000);
  for (const [i, flags] of [[1, {}], [2, { is_pinned: true }], [3, { archived: true }], [4, { source: 'vscode' }]]) {
    const path = writeRollout(codexHome, { id: uuid(i), source: 'exec', ...flags }, 100_000);
    utimesSync(path, old, old);
  }
  assert.deepEqual(JSON.parse((await run()).stdout).candidates.map(s => s.id), [uuid(1)]);
  const preview = JSON.parse((await run('--include-archived')).stdout);
  assert.deepEqual(preview.candidates.map(s => s.id).sort(), [uuid(1), uuid(3)]);
  await assert.rejects(run('--days', ''), { code: 2 });
  await assert.rejects(run('--id'), { code: 2 });
  await assert.rejects(run('--idd', uuid(1)), { code: 2 });
  for (const id of ['', uuid(2), uuid(3), uuid(4), uuid(9)]) await assert.rejects(run('--id', id), { code: 1 });
  const calls = [];
  const archived = await runSessionCleanup({
    codexHome, apply: true, includeArchived: true, codexPath: 'mock',
    inspectCodexProcesses: async () => ({ activeCliJobs: [] }), execFileSyncFn: () => calls.push('archive'),
  });
  assert.equal(archived.ok, false);
  for (const id of [uuid(2), uuid(3), uuid(4), uuid(9)]) {
    const result = await runSessionCleanup({
      codexHome, id, apply: true, codexPath: 'mock', inspectCodexProcesses: async () => ({ activeCliJobs: [] }),
      execFileSyncFn: () => calls.push(id),
    });
    assert.equal(result.ok, false);
  }
  assert.deepEqual(calls, []);
});

test('codex-status --json uses the same home and session fields with no CLI installed', async (t) => {
  const codexHome = createTestHome(t);
  writeRollout(codexHome, { id: uuid(1), source: 'exec', title: 'CLI test' }, 100_000);
  const env = {
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
    CODEX_HOME: codexHome,
    CODEX_CLI_PATH: '',
    LOCALAPPDATA: codexHome,
    ProgramFiles: codexHome,
    PATH: codexHome,
  };
  const script = fileURLToPath(new URL('../skills/local-codex-cli/scripts/codex-status.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--json'], { env });
  const status = JSON.parse(stdout);
  assert.equal(status.codex.installed, false);
  assert.equal(status.sessions[0].title, 'CLI test');
  assert.ok(status.sessions[0].sizeBytes > 0);
  assert.equal(status.sessions[0].canDelete, false);
});

test('panel script delegates once, escapes rollouts, freezes polling during confirmation and recovers from failure', async () => {
  let page, poll;
  registerMonitorRoutes({ page(_, handler) { page = handler; }, api() {} }, Response, {});
  const html = await page().text();
  assert.doesNotMatch(html, /--(?!cm-)[\w-]+\s*:/);
  const nodes = new Map();
  function element(id) {
    if (nodes.has(id)) return nodes.get(id);
    const classes = new Set();
    const listeners = {};
    const node = {
      style: {}, dataset: {}, isConnected: true,
      classList: { add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k), toggle() {} },
      querySelectorAll: () => [], setAttribute() {}, hasAttribute: () => false,
      focus() { document.activeElement = node; },
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      fire(type, event) { return Promise.all((listeners[type] || []).map(fn => fn(event))); },
      listeners,
    };
    nodes.set(id, node);
    return node;
  }
  const document = Object.assign(element('document'), {
    body: element('body'), visibilityState: 'visible', getElementById: element, querySelector: element,
  });
  const calls = [];
  const payload = '"><img src=x onerror=fail()>';
  const data = { ok: true, sessions: [
    { ...cleanupFixtures()[0], projectName: payload, title: payload, model: payload, canDelete: true },
    { ...cleanupFixtures()[2], canDelete: false, deleteBlockedReason: payload },
  ] };
  const sidecar = { async fetch(url, opts) {
    calls.push([url, opts.body && JSON.parse(opts.body)]);
    if (url === '/api/sessions/cleanup') throw new Error('offline');
    return Response.json(data);
  } };
  runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    document, window: { sidecar }, setInterval(fn, ms) { assert.equal(ms, 6000); poll = fn; },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  await element('sbGotoSessionsBtn').fire('click');
  assert.match(element('sbTabBody').innerHTML, /data-clean-idle/);
  for (const name of ['sbTabBody', 'sessionsBody']) {
    assert.doesNotMatch(element(name).innerHTML, /<img/);
    assert.match(element(name).innerHTML, /&lt;img/);
  }
  const button = element('opener');
  button.dataset.deleteId = uuid(1);
  const event = { target: { closest: () => button } };
  poll(); // Status already in flight when the modal opens.
  await element('sbTabBody').fire('click', event);
  poll();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(document.activeElement, element('modalCancel'));
  assert.doesNotMatch(element('modalDesc').innerHTML, /<img/);
  await document.fire('keydown', { key: 'Escape', preventDefault() {} });
  assert.equal(document.activeElement, button);
  await element('modalConfirm').fire('click');
  assert.equal(calls.length, 2);
  await element('modeCardBtn').fire('click');
  button.hasAttribute = key => key === 'data-clean-idle';
  await element('sessionCard').fire('click', event);
  await element('modalCancel').fire('click');
  await element('sessionCard').fire('click', event);
  await Promise.all([element('modalConfirm').fire('click'), element('modalConfirm').fire('click')]);
  await flush();
  const writes = calls.filter(([url]) => url === '/api/sessions/cleanup');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0][1].ids, [uuid(1)]);
  assert.equal(writes[0][1].confirm, true);
  assert.equal(writes[0][1].writeToken, calls.at(-1)[1].writeToken);
  assert.match(element('toastBanner').textContent, /offline/);
  assert.equal(element('confirmModal').classList.contains('open'), false);
  assert.equal(element('sessionCard').listeners.click.length, 1);
  await element('sessionCard').fire('click', event);
  assert.equal(element('modalConfirm').disabled, false);
});

test('long metadata, oversized trailing events and inconsistent files fail safely', async (t) => {
  const codexHome = createTestHome(t);
  const longText = 'x'.repeat(90_000);
  writeRollout(codexHome, { id: uuid(1), source: 'exec', base_instructions: longText, is_pinned: true }, 600_000);
  writeRollout(codexHome, { id: uuid(2), source: 'exec' }, 600_000, [
    { timestamp: new Date(monitorNow - 500).toISOString(), type: 'response_item', payload: { type: 'message', text: longText } },
  ]);
  writeRollout(codexHome, { id: uuid(3), source: 'exec' }, 600_000, [
    { type: 'session_meta', payload: { id: uuid(4), source: 'exec' } },
  ]);
  const calls = [];
  const svc = mockMonitor({ codexHome, execFileFn: async (_, args) => calls.push(args) });
  const sessions = (await svc.getStatus()).sessions;
  assert.equal(sessions.find(s => s.id === uuid(1)).isPinned, true);
  assert.equal(sessions.some(s => s.canDelete), false);
  const batch = await svc.deleteExecSessions({ confirm: true, scope: 'idle', ids: [uuid(1), uuid(2), uuid(3)] });
  assert.equal(batch.failedCount, 3);
  assert.deepEqual(calls, []);
});

test('backend and path changes cannot retarget a confirmed UUID, and failure releases the busy flag', async () => {
  let state = 'error';
  const calls = [];
  const svc = mockMonitor({
    listCodexSessions: async ({ id }) => {
      if (state === 'error') throw new Error('unavailable');
      return {
        backend: id && state === 'backend' ? 'jsonl' : 'sqlite',
        sessions: [{ ...cleanupFixtures()[0], rolloutPath: id && state === 'path' ? 'new' : 'old' }],
      };
    },
    execFileFn: async (_, args) => calls.push(args.at(-1)),
  });
  const request = { id: uuid(1), confirm: true };
  for (state of ['error', 'backend', 'path']) assert.equal((await svc.deleteExecSessions(request)).ok, false);
  assert.deepEqual(calls, []);
  state = 'stable';
  assert.equal((await svc.deleteExecSessions(request)).ok, true);
  assert.deepEqual(calls, [uuid(1)]);
});

test('monitorSession collapses whitespace and truncates oversized multi-line prompt titles', async () => {
  const giantPrompt = '第一行摘要\n\n   ' + '详细信息🚀'.repeat(80);
  const svc = mockMonitor({
    listCodexSessions: async () => ({
      backend: 'sqlite',
      sessions: [{ ...cleanupFixtures()[0], title: giantPrompt }],
    }),
  });
  const [session] = (await svc.getStatus()).sessions;
  assert.ok(!session.title.includes('\n'), 'title preview should be single-line');
  assert.ok([...session.title].length <= 160, 'title preview should stay bounded');
  assert.ok(session.title.startsWith('第一行摘要 详细信息🚀'));
  assert.ok(session.title.endsWith('…'));
});

test('compressed .jsonl.zst rollouts verify cleanly in SQLite and JSONL modes while corrupt archives fail safely', async (t) => {
  const zlib = await import('node:zlib');
  if (typeof zlib.zstdCompressSync !== 'function') return;
  const { DatabaseSync } = await import('node:sqlite');
  const codexHome = createTestHome(t);
  const old = monitorNow - 300_000;
  const zstPathFor = (id) => join(codexHome, 'sessions', `rollout-2026-12-11T16-06-02-${id}.jsonl.zst`);
  const sqlitePathFor = (id) => join(codexHome, 'sessions', `rollout-2026-12-11T16-06-02-${id}.jsonl`);

  const writeZst = (id, meta, events = []) => {
    const p = zstPathFor(id);
    const content = [{ type: 'session_meta', payload: meta }, ...events].map(l => JSON.stringify(l)).join('\n') + '\n';
    writeFileSync(p, zlib.zstdCompressSync(Buffer.from(content, 'utf8')));
    const date = new Date(old);
    utimesSync(p, date, date);
    return p;
  };

  writeZst(uuid(1), { id: uuid(1), source: 'exec', originator: 'codex_exec', cwd: join(codexHome, 'proj-zst') }, [
    { timestamp: new Date(old).toISOString(), type: 'turn_context', payload: { model: 'gpt-6.3-astra' } },
    { timestamp: new Date(old).toISOString(), type: 'event_msg', payload: { type: 'task_complete' } },
  ]);
  writeFileSync(zstPathFor(uuid(2)), Buffer.from('not-valid-zstd-data'));
  utimesSync(zstPathFor(uuid(2)), new Date(old), new Date(old));
  writeZst(uuid(3), { id: uuid(99), source: 'exec', originator: 'codex_exec' });

  // 1) JSONL-only fallback (no SQLite)
  const calls = [];
  const svc = mockMonitor({ codexHome, execFileFn: async (_, args) => calls.push(args.at(-1)) });
  const jsonlStatus = await svc.getStatus();
  assert.deepEqual(jsonlStatus.sessions.map(s => s.id), [uuid(1), uuid(99)]);
  assert.equal(jsonlStatus.sessions.find(s => s.id === uuid(1)).canDelete, true);
  assert.equal(jsonlStatus.sessions.find(s => s.id === uuid(99)).canDelete, false);

  // 2) SQLite pointing to uncompressed .jsonl path while disk holds .jsonl.zst
  const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE threads (id TEXT, source TEXT, originator TEXT, updated_at_ms INTEGER, archived INTEGER, is_pinned INTEGER, rollout_path TEXT, title TEXT)');
    const add = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, 0, 0, ?, ?)');
    add.run(uuid(1), 'exec', 'codex_exec', old, sqlitePathFor(uuid(1)), 'compressed valid');
    add.run(uuid(2), 'exec', 'codex_exec', old, sqlitePathFor(uuid(2)), 'compressed corrupt');
    add.run(uuid(3), 'exec', 'codex_exec', old, sqlitePathFor(uuid(3)), 'compressed mismatch');
  } finally {
    db.close();
  }

  const sqlStatus = await svc.getStatus();
  const s1 = sqlStatus.sessions.find(s => s.id === uuid(1));
  const s2 = sqlStatus.sessions.find(s => s.id === uuid(2));
  const s3 = sqlStatus.sessions.find(s => s.id === uuid(3));
  assert.equal(s1.canDelete, true);
  assert.equal(s1.deleteBlockedReason, null);
  assert.equal(s1.model, 'gpt-6.3-astra');
  assert.ok(s1.sizeBytes > 0);
  assert.equal(s2.canDelete, false);
  assert.match(s2.deleteBlockedReason, /无法核实/);
  assert.equal(s3.canDelete, false);
  assert.match(s3.deleteBlockedReason, /无法核实/);

  const delOk = await svc.deleteExecSessions({ confirm: true, id: uuid(1) });
  assert.equal(delOk.ok, true);
  assert.equal(delOk.deletedCount, 1);
  assert.deepEqual(calls, [uuid(1)]);
  assert.equal((await svc.deleteExecSessions({ confirm: true, id: uuid(2) })).ok, false);
  assert.equal((await svc.deleteExecSessions({ confirm: true, id: uuid(3) })).ok, false);
});
