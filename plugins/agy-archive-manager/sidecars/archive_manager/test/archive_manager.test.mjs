import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { Script } from 'node:vm';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ArchiveManagerCore, parseAnnotationPbtxt } from '../core.mjs';
import { moveToUnixTrash, serializeTrashBatch, WINDOWS_TRASH_SCRIPT } from '../trash.mjs';
import { createArchiveHttpServer } from '../server.mjs';
import { buildSharedHtml, formatBytes, initArchiveManagerUI, UI_MARKUP, UI_STYLES } from '../ui_shared.mjs';
import { buildSettingsInjectionScript } from '../settings_injector.mjs';
import { LanguageServerClient } from '../ls_client.mjs';

const ID_OLD = '11111111-1111-4111-8111-111111111111';
const ID_STARRED = '22222222-2222-4222-8222-222222222222';
const ID_RECENT = '33333333-3333-4333-8333-333333333333';
const ID_ACTIVE = '44444444-4444-4444-8444-444444444444';
const ID_RUNNING = '55555555-5555-4555-8555-555555555555';

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = DAY_MS / 24;

function setTreeTime(path, time) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) setTreeTime(child, time);
    else utimesSync(child, time, time);
  }
  utimesSync(path, time, time);
}

function addSession(fx, source = 'SYSTEM', hours = 48, id = randomUUID()) {
  const brain = join(fx.appDataDir, 'brain', id);
  const logs = join(brain, '.system_generated', 'logs');
  const transcript = join(logs, 'transcript.jsonl');
  const annotation = join(fx.appDataDir, 'annotations', id + '.pbtxt');
  const file = (ext) => join(fx.appDataDir, 'conversations', id + '.' + ext);
  const time = new Date(fx.getClock() - hours * HOUR_MS);
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(brain, 'artifact'), 'test');
  let diskBytes = 4;
  if (source) {
    const first = { source, type: source === 'USER_EXPLICIT' ? 'USER_INPUT' : 'SYSTEM_MESSAGE' };
    const content = JSON.stringify(first) + '\n{"type":"SYSTEM_MESSAGE","source":"SYSTEM"}\n';
    writeFileSync(transcript, content);
    diskBytes += Buffer.byteLength(content);
    for (const ext of ['pb', 'db', 'db-shm', 'db-wal']) {
      writeFileSync(file(ext), Buffer.alloc(100));
      utimesSync(file(ext), time, time);
      diskBytes += 100;
    }
  }
  setTreeTime(brain, time);
  return { id, brain, transcript, file, annotation, time, diskBytes };
}

function writeRecords(session, records) {
  writeFileSync(session.transcript, records.map((record) => JSON.stringify(record)).join('\n'));
  utimesSync(session.transcript, session.time, session.time);
}

function addChild(fx, parentId, hours = 72, source = 'SYSTEM') {
  const session = addSession(fx, source, hours);
  writeRecords(session, [
    { type: 'SYSTEM_MESSAGE', source, content: 'SessionStart hook' },
    { type: 'SYSTEM_MESSAGE', content: '[Message] timestamp=123 sender=' + parentId + ' priority=high content=检查布局' },
  ]);
  return session;
}

function createFixture(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'archive-manager-test-'));
  const appDataDir = join(root, 'antigravity');
  const statePath = join(root, 'config', 'state.json');

  mkdirSync(join(appDataDir, 'brain', ID_OLD, '.system_generated', 'logs'), { recursive: true });
  mkdirSync(join(appDataDir, 'brain', ID_STARRED), { recursive: true });
  mkdirSync(join(appDataDir, 'brain', ID_RECENT), { recursive: true });
  mkdirSync(join(appDataDir, 'annotations'), { recursive: true });
  mkdirSync(join(appDataDir, 'conversations'), { recursive: true });

  const nowMs = Date.parse('2026-11-27T12:00:00Z');

  writeFileSync(
    join(appDataDir, 'brain', ID_OLD, '.system_generated', 'logs', 'transcript.jsonl'),
    JSON.stringify({ message: { content: '这是一条旧归档对话的摘要内容' } }) + '\n',
    'utf8'
  );
  writeFileSync(join(appDataDir, 'conversations', `${ID_OLD}.pb`), Buffer.alloc(2048, 65));
  const oldAnnPath = join(appDataDir, 'annotations', `${ID_OLD}.pbtxt`);
  writeFileSync(oldAnnPath, 'archived: true\ntitle: "旧项目排查"\n', 'utf8');
  const oldTime = new Date(nowMs - 45 * DAY_MS);
  utimesSync(oldAnnPath, oldTime, oldTime);

  const starredAnnPath = join(appDataDir, 'annotations', `${ID_STARRED}.pbtxt`);
  writeFileSync(starredAnnPath, 'archived: true\nstarred: true\ntitle: "星标重要记录"\n', 'utf8');
  const starredTime = new Date(nowMs - 60 * DAY_MS);
  utimesSync(starredAnnPath, starredTime, starredTime);

  const activeAnnPath = join(appDataDir, 'annotations', `${ID_ACTIVE}.pbtxt`);
  writeFileSync(activeAnnPath, 'archived: false\ntitle: "活跃对话"\n', 'utf8');

  const convs = [
    {
      id: ID_OLD,
      annotations: { archived: true, starred: false, pinned: false, title: '旧项目排查' },
      state: { summary: 'fallback summary', runState: 'RUN_STATE_IDLE', updateTime: new Date(nowMs - 45 * DAY_MS).toISOString() },
    },
    {
      id: ID_STARRED,
      annotations: { archived: true, starred: true, pinned: false, title: '星标重要记录' },
      state: { summary: 'starred summary', runState: 'RUN_STATE_IDLE', updateTime: new Date(nowMs - 60 * DAY_MS).toISOString() },
    },
    {
      id: ID_RECENT,
      annotations: { archived: true, starred: false, pinned: false, title: '昨天归档的对话' },
      state: { summary: 'recent summary', runState: 'RUN_STATE_IDLE', updateTime: new Date(nowMs - 2 * DAY_MS).toISOString() },
    },
    {
      id: ID_RUNNING,
      annotations: { archived: true, starred: false, pinned: false, title: '运行中的旧对话' },
      state: { summary: 'running', runState: 'RUN_STATE_RUNNING', updateTime: new Date(nowMs - 50 * DAY_MS).toISOString() },
    },
    {
      id: ID_ACTIVE,
      annotations: { archived: false, starred: false, pinned: false, title: '活跃对话' },
      state: { summary: 'active', runState: 'RUN_STATE_IDLE', updateTime: new Date(nowMs).toISOString() },
    },
  ];

  const rpcCalls = [];
  const lsClient = {
    async listAllConversations() {
      return convs.map((c) => structuredClone(c));
    },
    async setArchived(id, archived) {
      rpcCalls.push({ op: 'setArchived', id, archived });
      const target = convs.find((c) => c.id === id);
      if (target) target.annotations.archived = archived;
      return { ok: true };
    },
    async deleteConversation(id) {
      rpcCalls.push({ op: 'deleteConversation', id });
      const idx = convs.findIndex((c) => c.id === id);
      if (idx >= 0) convs.splice(idx, 1);
      return { ok: true };
    },
  };

  let clock = nowMs;
  const trash = join(root, 'mock-trash');
  mkdirSync(trash);
  const trashCalls = [];
  const moveToTrash = async (paths) => {
    trashCalls.push([...paths]);
    if (options.moveToTrash) return await options.moveToTrash(paths);
    for (const path of paths) renameSync(path, join(trash, basename(path)));
  };
  const core = new ArchiveManagerCore({
    appDataDir,
    statePath,
    lsClient,
    moveToTrash,
    now: () => clock,
  });

  return {
    root,
    appDataDir,
    statePath,
    convs,
    rpcCalls,
    trash,
    trashCalls,
    moveToTrash,
    core,
    setClock: (ms) => { clock = ms; },
    getClock: () => clock,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('parseAnnotationPbtxt parses archived/starred/pinned/title accurately', () => {
  const parsed = parseAnnotationPbtxt('archived: true\nstarred: true\npinned: false\ntitle: "测试 \\"标题\\""');
  assert.equal(parsed.archived, true);
  assert.equal(parsed.starred, true);
  assert.equal(parsed.pinned, false);
  assert.equal(parsed.title, '测试 "标题"');
});

test('listArchivedConversations tracks archivedDays, disk usage, and transcript preview', async (t) => {
  const fx = createFixture();
  t.after(() => fx.cleanup());

  const list = await fx.core.listArchivedConversations();
  assert.equal(list.length, 4);
  assert.ok(list.every((c) => c.id !== ID_ACTIVE));

  const oldItem = list.find((c) => c.id === ID_OLD);
  assert.equal(oldItem.archivedDays, 45);
  assert.equal(oldItem.archivedSource, 'annotation_mtime');
  assert.ok(oldItem.diskBytes > 2048);
  assert.match(oldItem.preview, /旧归档对话的摘要内容/);

  const recentItem = list.find((c) => c.id === ID_RECENT);
  assert.equal(recentItem.archivedDays, 2);
  assert.equal(recentItem.archivedSource, 'update_time');

  // Newly archived conversation after initialization uses observed timestamp
  const newId = '66666666-6666-4666-8666-666666666666';
  fx.convs.push({
    id: newId,
    annotations: { archived: true, title: '刚归档' },
    state: { summary: 'new', runState: 'RUN_STATE_IDLE', updateTime: new Date(fx.getClock() - 10 * DAY_MS).toISOString() },
  });
  const list2 = await fx.core.listArchivedConversations();
  const newItem = list2.find((c) => c.id === newId);
  assert.equal(newItem.archivedDays, 0);
  assert.equal(newItem.archivedSource, 'observed');
});

test('fallback disk scan only returns archived: true annotations', async (t) => {
  const fx = createFixture();
  t.after(() => fx.cleanup());

  fx.core.lsClient = {
    async listAllConversations() {
      throw new Error('LS offline');
    },
  };
  const list = await fx.core.listArchivedConversations();
  const ids = list.map((c) => c.id).sort();
  assert.deepEqual(ids, [ID_OLD, ID_STARRED].sort());
});

test('unarchiveConversations restores conversation and clears tracker', async (t) => {
  const fx = createFixture();
  t.after(() => fx.cleanup());

  await fx.core.listArchivedConversations();
  const res = await fx.core.unarchiveConversations([ID_RECENT]);
  assert.equal(res.ok, true);
  assert.equal(res.unarchivedCount, 1);
  assert.equal(fx.core.state.archivedTracker[ID_RECENT], undefined);

  const after = await fx.core.listArchivedConversations();
  assert.equal(after.some((c) => c.id === ID_RECENT), false);
});

test('deleteConversations calls RPC, deletes local files, and rejects invalid UUIDs', async (t) => {
  const fx = createFixture();
  t.after(() => fx.cleanup());

  const res = await fx.core.deleteConversations([ID_OLD, '../evil-path']);
  assert.equal(res.deletedCount, 1);
  assert.equal(res.failed.length, 1);
  assert.ok(res.freedBytes > 2048);
  assert.equal(existsSync(join(fx.appDataDir, 'brain', ID_OLD)), false);
  assert.equal(existsSync(join(fx.appDataDir, 'conversations', `${ID_OLD}.pb`)), false);
  assert.equal(existsSync(join(fx.appDataDir, 'annotations', `${ID_OLD}.pbtxt`)), false);
});

test('auto-cleanup respects disabled default, retentionDays, skipStarred, running state, and logs', async (t) => {
  const fx = createFixture();
  t.after(() => fx.cleanup());

  assert.equal(fx.core.getSettings().autoCleanupEnabled, false);
  const skipped = await fx.core.checkScheduledCleanup();
  assert.equal(skipped.triggered, false);
  assert.equal(skipped.reason, 'disabled');

  const preview = await fx.core.getAutoCleanupPreview();
  // Only ID_OLD qualifies: ID_STARRED is starred, ID_RECENT is <30d, ID_RUNNING is running
  assert.equal(preview.count, 1);
  assert.equal(preview.items[0].id, ID_OLD);

  fx.core.updateSettings({ autoCleanupEnabled: true, retentionDays: 30, checkIntervalHours: 24 });
  const run1 = await fx.core.checkScheduledCleanup();
  assert.equal(run1.triggered, true);
  assert.equal(run1.cleanedCount, 1);
  assert.equal(fx.core.getCleanupLogs().length, 1);

  // Immediately checking again should not trigger before checkIntervalHours
  const run2 = await fx.core.checkScheduledCleanup();
  assert.equal(run2.triggered, false);
  assert.equal(run2.reason, 'interval_not_reached');
});

test('SYSTEM preview extracts sender, role and clean task text with a disk-only parent title', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const session = addSession(fx);
  const parent = randomUUID();
  writeFileSync(join(fx.appDataDir, 'annotations', parent + '.pbtxt'), 'title: "重构归档管理"\n');
  writeRecords(session, [{
    type: 'SYSTEM_MESSAGE', source: 'SYSTEM',
    message: { content: 'The following is a <SYSTEM_MESSAGE> from the host.\n<SYSTEM_MESSAGE>\nYou are `layout_reviewer`.\n</SYSTEM_MESSAGE>' },
  }, {
    type: 'SYSTEM_MESSAGE', source: 'SYSTEM',
    content: '<SYSTEM_MESSAGE>[Message] timestamp=2026-01-01 sender=' + parent + ' priority=high content=检查 <b>设置页</b>\n   的按钮布局。</SYSTEM_MESSAGE>',
  }]);
  const before = readFileSync(session.transcript);
  const [item] = (await fx.core.listSubagentSessions()).items;
  assert.equal(item.kind, 'system');
  assert.equal(item.title, 'layout_reviewer');
  assert.equal(item.parentId, parent);
  assert.equal(item.parentTitle, '重构归档管理');
  assert.equal(item.preview, '检查 设置页 的按钮布局。');
  assert.equal(item.workspace, '');
  assert.deepEqual(item.entries, []);
  assert.deepEqual(readFileSync(session.transcript), before);
  assert.equal(existsSync(fx.statePath), false);
  assert.deepEqual(fx.rpcCalls, []);
});

test('SYSTEM_SDK skips SessionStart, extracts the workspace and resolves the parent from ListConversations', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const session = addSession(fx, 'SYSTEM_SDK');
  writeRecords(session, [
    { type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', text: 'SessionStart hook\n[agy-fast startup snapshot] Workspace: C:\\src\\My Project\\\nBranch: main' },
    { type: 'MODEL', content: 'lower priority response' },
    { type: 'SYSTEM_MESSAGE', message: '[Message] sender=' + ID_RECENT + ' priority=normal content=跑一遍回归测试' },
  ]);
  const [item] = (await fx.core.previewSubagentCleanup()).items;
  assert.equal(item.workspace, 'My Project');
  assert.equal(item.parentId, ID_RECENT);
  assert.equal(item.parentTitle, '昨天归档的对话');
  assert.equal(item.title, item.parentTitle);
  assert.equal(item.preview, '跑一遍回归测试');
});

test('subagent previews enforce the six-line and 32 KiB limits, ignore invalid senders and fall back to MODEL or USER', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const session = addSession(fx);
  const wrapper = { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'The following is a <SYSTEM_MESSAGE> from the host.\n<SYSTEM_MESSAGE></SYSTEM_MESSAGE>' };
  const inspect = async (records) => {
    writeRecords(session, records);
    return (await fx.core.listSubagentSessions()).items[0];
  };
  const model = await inspect([wrapper, { type: 'MODEL', content: [{ text: '<p>已检查</p>' }, { text: '本地文件' }] }]);
  assert.equal(model.preview, '已检查 本地文件');
  const user = await inspect([wrapper, { type: 'USER', text: '请分析失败原因' }]);
  assert.equal(user.preview, '请分析失败原因');
  const role = await inspect([{ ...wrapper, content: 'Role: Analyst' }, { type: 'USER', text: '分析改动' }]);
  assert.equal(role.title, 'Analyst');
  assert.equal(role.preview, '分析改动');
  const seventh = await inspect([...Array(6).fill(wrapper), { type: 'USER', content: '不可见' }]);
  assert.equal(seventh.preview, '无任务预览');
  const huge = await inspect([wrapper, { type: 'USER', content: 'x'.repeat(33000) }, { type: 'USER', content: '不可见' }]);
  assert.equal(huge.preview, '无任务预览');
  const long = await inspect([{ ...wrapper, content: '[Message] sender=../bad priority=high content=' + '任务'.repeat(200) }]);
  assert.equal(long.parentId, '');
  assert.equal(long.preview.length, 200);
  assert.ok(long.preview.endsWith('…'));
  assert.equal(await inspect([{ ...wrapper, content: 'x'.repeat(33000) }, wrapper]), undefined);
});

test('orphan preview lists at most eight visible top-level names without exposing nested content', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const session = addSession(fx, null);
  mkdirSync(join(session.brain, 'scratch'));
  mkdirSync(join(session.brain, 'style_refs_v3'));
  for (const path of ['.hidden', 'desktop.ini', 'Thumbs.db', 'scratch/nested.txt']) {
    writeFileSync(join(session.brain, path), 'private');
  }
  const [item] = (await fx.core.listSubagentSessions()).items;
  assert.deepEqual([...item.entries].sort(), ['artifact', 'scratch', 'style_refs_v3']);
  assert.equal(item.preview, '包含目录/文件：' + item.entries.join(', '));
  assert.ok(item.title.includes(session.id.slice(0, 8)));
  for (let i = 0; i < 10; i++) writeFileSync(join(session.brain, 'extra-' + i), '');
  assert.equal((await fx.core.listSubagentSessions()).items[0].entries.length, 8);
});

test('subagent list measures exact bytes and dry-run only previews eligible, explicitly selected sessions', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const normal = addSession(fx);
  const sdk = addSession(fx, 'SYSTEM_SDK');
  const orphan = addSession(fx, null);
  const list = await fx.core.listSubagentSessions();
  assert.deepEqual(list.counts, { system: 1, system_sdk: 1, orphan_brain: 1 });
  assert.equal(list.totalBytes, normal.diskBytes + sdk.diskBytes + orphan.diskBytes);
  for (const [session, kind] of [[normal, 'system'], [sdk, 'system_sdk'], [orphan, 'orphan_brain']]) {
    const item = list.items.find((item) => item.id === session.id);
    assert.equal(item.kind, kind);
    assert.equal(item.diskBytes, session.diskBytes);
    assert.equal(item.lastActiveAtMs, session.time.getTime());
    assert.equal(item.protected, false);
  }
  const preview = await fx.core.previewSubagentCleanup();
  assert.equal(preview.dryRun, true);
  assert.equal(preview.count, 2);
  assert.equal(preview.totalBytes, normal.diskBytes + sdk.diskBytes);
  assert.equal((await fx.core.previewSubagentCleanup({ includeSdk: false })).items[0].id, normal.id);
  assert.equal((await fx.core.previewSubagentCleanup({ ids: [orphan.id] })).items[0].id, orphan.id);
  assert.equal((await fx.core.previewSubagentCleanup({ ids: [] })).count, 0);
  assert.deepEqual(fx.rpcCalls, []);
  assert.equal(existsSync(fx.statePath), false);
  assert.ok(existsSync(normal.transcript) && existsSync(sdk.file('db')) && existsSync(orphan.brain));
});

test('main, annotated, listed, unknown and malformed sessions cannot be deleted even by explicit UUID', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const user = addSession(fx, 'USER_EXPLICIT');
  const annotated = addSession(fx, 'SYSTEM_SDK');
  writeFileSync(annotated.annotation, '');
  const listed = addSession(fx);
  fx.convs.push({ id: listed.id.toUpperCase(), annotations: { archived: false }, state: { runState: 'RUN_STATE_IDLE' } });
  const unknown = addSession(fx, 'UNKNOWN');
  const broken = addSession(fx);
  writeFileSync(broken.transcript, 'bad json\n{"source":"SYSTEM","type":"SYSTEM_MESSAGE"}');
  const wrongType = addSession(fx);
  writeFileSync(wrongType.transcript, '{"source":"SYSTEM","type":"USER_INPUT"}');
  const incomplete = addSession(fx, null);
  writeFileSync(incomplete.file('db'), '');
  const entries = [user, annotated, listed, unknown, broken, wrongType, incomplete];
  const ids = [...entries.map((s) => s.id), ID_ACTIVE, ID_OLD, '../escape', [listed.id]];
  assert.equal((await fx.core.listSubagentSessions({ minAgeHours: 0 })).count, 0);
  const res = await fx.core.deleteSubagentSessions(ids, { minAgeHours: 0 });
  assert.equal(res.deletedCount, 0);
  assert.equal(res.failed.length, ids.length);
  assert.ok(entries.every((s) => existsSync(s.brain)));
  assert.ok(existsSync(annotated.annotation));
  assert.deepEqual(fx.rpcCalls, []);
});

test('subagent cooldown uses nested files, directory times and every conversation suffix, and protects running sessions', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const nested = addSession(fx);
  const wal = addSession(fx);
  const extra = addSession(fx);
  const orphan = addSession(fx, null, 2);
  const running = addSession(fx, 'SYSTEM_SDK');
  const recent = new Date(fx.getClock() - 2 * HOUR_MS);
  utimesSync(nested.transcript, recent, recent);
  utimesSync(wal.file('db-wal'), recent, recent);
  writeFileSync(extra.file('other'), 'untouched');
  utimesSync(extra.file('other'), recent, recent);
  fx.convs.push({ id: running.id, isSubagent: true, state: { runState: 'RUN_STATE_RUNNING' } });
  const list = await fx.core.listSubagentSessions();
  assert.equal(list.count, 5);
  assert.ok(list.items.every((i) => i.protected && i.protectedReason));
  assert.match(list.items.find((i) => i.id === running.id).protectedReason, /运行/);
  assert.equal((await fx.core.previewSubagentCleanup()).count, 0);
  assert.equal((await fx.core.previewSubagentCleanup({ minAgeHours: 1 })).count, 3);
  assert.equal((await fx.core.deleteSubagentSessions(list.items.map((i) => i.id))).failed.length, 5);
  assert.ok(existsSync(orphan.brain));
  assert.deepEqual(fx.rpcCalls, []);
  await assert.rejects(fx.core.deleteSubagentSessions([wal.id], { minAgeHours: -1 }), /minAgeHours/);
});

test('subagents move to trash before the index RPC, keep recoverable contents and report index warnings separately', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const normal = addSession(fx);
  const sdk = addSession(fx, 'SYSTEM_SDK');
  const orphan = addSession(fx, null);
  const denied = addSession(fx);
  const changed = addSession(fx);
  const user = addSession(fx, 'USER_EXPLICIT');
  writeFileSync(normal.file('other'), 'keep');
  utimesSync(normal.file('other'), normal.time, normal.time);
  const calls = [];
  const beforeRpc = [];
  fx.core.lsClient.deleteConversation = async (id) => {
    calls.push(id);
    beforeRpc.push(existsSync(join(fx.trash, id, 'artifact')) && !existsSync(join(fx.appDataDir, 'brain', id)));
    if (id === denied.id) throw new Error('permission denied');
    if (id === orphan.id) throw new Error('Conversation not found');
  };
  const move = fx.core.moveToTrash;
  fx.core.moveToTrash = async (paths) => {
    await move(paths);
    if (paths.includes(changed.brain)) writeFileSync(changed.annotation, 'new');
  };
  const result = await fx.core.deleteSubagentSessions([denied.id, normal.id, changed.id, user.id, sdk.id, normal.id, orphan.id]);
  assert.deepEqual(calls, [denied.id, normal.id, sdk.id, orphan.id]);
  assert.ok(beforeRpc.every(Boolean));
  assert.equal(fx.trashCalls.length, 5);
  assert.deepEqual(fx.trashCalls[1], ['pb', 'db', 'db-wal', 'db-shm'].map(normal.file).concat(normal.brain));
  assert.deepEqual(fx.trashCalls[4], [orphan.brain]);
  assert.deepEqual(result.trashed, [denied.id, normal.id, changed.id, sdk.id, orphan.id]);
  assert.deepEqual(result.deleted, result.trashed);
  assert.deepEqual(result.success, result.trashed);
  assert.equal(result.mode, 'recycle_bin');
  assert.equal(result.trashedCount, 5);
  assert.equal(result.deletedCount, 5);
  assert.equal(result.trashedBytes, normal.diskBytes + sdk.diskBytes + orphan.diskBytes + denied.diskBytes + changed.diskBytes);
  assert.deepEqual(result.indexWarnings.map((warning) => warning.id), [denied.id, changed.id]);
  assert.equal(result.failed.length, 1);
  assert.ok(existsSync(user.brain));
  assert.ok(existsSync(normal.file('other')) && existsSync(changed.annotation));
  for (const s of [normal, sdk, orphan, denied, changed]) {
    assert.equal(existsSync(s.brain), false);
    assert.equal(readFileSync(join(fx.trash, s.id, 'artifact'), 'utf8'), 'test');
    for (const ext of ['pb', 'db', 'db-shm', 'db-wal']) assert.equal(existsSync(s.file(ext)), false);
    if (s !== orphan) {
      for (const ext of ['pb', 'db', 'db-shm', 'db-wal']) {
        assert.deepEqual(readFileSync(join(fx.trash, s.id + '.' + ext)), Buffer.alloc(100));
      }
    }
  }
  const [log] = fx.core.getCleanupLogs();
  assert.equal(log.mode, 'recycle_bin');
  assert.equal(log.trigger, 'manual');
  assert.deepEqual(log.trashed, result.trashed);
  assert.deepEqual(log.indexWarnings, result.indexWarnings);
  assert.equal(log.scope, 'subagent');
  assert.equal(log.count, 5);
  assert.deepEqual(log.failed, result.failed);
});

test('locked files, unavailable trash and no-op movers fail closed without deleting files or calling the index', async (t) => {
  const fx = createFixture({
    async moveToTrash(paths) {
      if (paths.includes(locked.file('db'))) throw new Error('EBUSY');
      if (paths.includes(unavailable.brain)) throw new Error('trash unavailable');
      if (paths.includes(noop.brain)) return;
      for (const path of paths) renameSync(path, join(fx.trash, basename(path)));
    },
  });
  t.after(fx.cleanup);
  const locked = addSession(fx);
  const unavailable = addSession(fx);
  const noop = addSession(fx);
  const next = addSession(fx);
  const result = await fx.core.deleteSubagentSessions([locked.id, unavailable.id, noop.id, next.id]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.trashed, [next.id]);
  assert.deepEqual(result.failed.map((f) => f.id), [locked.id, unavailable.id, noop.id]);
  assert.match(result.failed[0].error, /EBUSY/);
  assert.match(result.failed[1].error, /trash unavailable/);
  assert.deepEqual(fx.rpcCalls, [{ op: 'deleteConversation', id: next.id }]);
  for (const item of [locked, unavailable, noop]) {
    assert.ok(existsSync(item.transcript));
    for (const ext of ['pb', 'db', 'db-wal', 'db-shm']) assert.deepEqual(readFileSync(item.file(ext)), Buffer.alloc(100));
  }
  assert.deepEqual(fx.core.getCleanupLogs()[0].failed, result.failed);
});

test('a partial native recycle is reported without touching remaining files or the session index', async (t) => {
  const fx = createFixture({
    moveToTrash(paths) {
      renameSync(paths[0], join(fx.trash, basename(paths[0])));
      throw new Error('device unavailable');
    },
  });
  t.after(fx.cleanup);
  const session = addSession(fx);
  const result = await fx.core.deleteSubagentSessions([session.id]);
  assert.equal(result.trashedCount, 0);
  assert.deepEqual(result.failed[0].missing, [session.file('pb')]);
  assert.match(result.failed[0].error, /请核对回收站/);
  assert.ok(existsSync(session.transcript) && existsSync(session.file('db')));
  assert.ok(existsSync(join(fx.trash, session.id + '.pb')));
  assert.deepEqual(fx.rpcCalls, []);
  assert.deepEqual(fx.core.getCleanupLogs()[0].failed, result.failed);
});

test('Windows trash uses one UTF-8 JSON line for all literal paths and refuses escapes, links and unexpected parents', (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const root = join(fx.root, "测试 ' [$x] $(echo) & space");
  const brain = join(root, 'brain', ID_OLD);
  const db = join(root, 'conversations', ID_OLD + '.db');
  mkdirSync(brain, { recursive: true });
  mkdirSync(join(root, 'conversations'));
  writeFileSync(db, 'preserve');
  const line = serializeTrashBatch(root, [db, brain]);
  assert.equal(line.split('\n').length, 2);
  assert.deepEqual(JSON.parse(Buffer.from(line, 'utf8').toString('utf8')), { root, paths: [db, brain] });
  assert.ok(!WINDOWS_TRASH_SCRIPT.includes(root));
  assert.match(WINDOWS_TRASH_SCRIPT, /Add-Type -AssemblyName Microsoft\.VisualBasic/);
  assert.match(WINDOWS_TRASH_SCRIPT, /ConvertFrom-Json -InputObject \$line/);
  assert.match(WINDOWS_TRASH_SCRIPT, /DeleteFile\(\$p, 'OnlyErrorDialogs', 'SendToRecycleBin'\)/);
  assert.match(WINDOWS_TRASH_SCRIPT, /DeleteDirectory\(\$p, 'OnlyErrorDialogs', 'SendToRecycleBin'\)/);
  assert.doesNotMatch(WINDOWS_TRASH_SCRIPT, /Invoke-Expression|Remove-Item|DeletePermanently/i);
  assert.ok(WINDOWS_TRASH_SCRIPT.indexOf('Test-TrashItem $p') < WINDOWS_TRASH_SCRIPT.indexOf('::DeleteFile('));
  const link = join(root, 'brain', ID_ACTIVE);
  symlinkSync(brain, link, 'junction');
  assert.throws(() => serializeTrashBatch(root, [link]), /Unsafe/);
  assert.throws(() => serializeTrashBatch(root, [db, join(fx.appDataDir, 'brain', ID_OLD)]), /Unsafe/);
  assert.throws(() => serializeTrashBatch(root, [join(root, 'annotations', ID_OLD + '.pbtxt')]), /Unsafe/);
  assert.throws(() => serializeTrashBatch(root, [brain + '/../' + ID_OLD]), /Unsafe/);
  if (process.platform === 'win32') {
    // Exercise the real stdin loop and file checks with both VB calls removed.
    const dryScript = WINDOWS_TRASH_SCRIPT.replace(/^\s*\[Microsoft\.VisualBasic\.FileIO\.FileSystem\]::Delete.*$/gm,
      '        [Console]::Error.WriteLine($p)');
    assert.doesNotMatch(dryScript, /::Delete|SendToRecycleBin/);
    const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const probe = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', dryScript], {
      windowsHide: true, input: line + line, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(probe.stdout.trim().split(/\r?\n/).map((value) => JSON.parse(value)), [{ ok: true }, { ok: true }]);
    assert.deepEqual(probe.stderr.trim().split(/\r?\n/), [db, brain, db, brain]);
    const lockedScript = dryScript.replace('$root = [IO.Path]::GetFullPath($batch.root)',
      '$root = [IO.Path]::GetFullPath($batch.root)\n    $lock = [IO.File]::Open($batch.paths[0], "Open", "Read", "None")');
    const locked = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', lockedScript], {
      windowsHide: true, input: line, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(locked.status, 0);
    assert.equal(JSON.parse(locked.stdout).ok, false);
    assert.equal(locked.stderr, '');
  }
  assert.equal(readFileSync(db, 'utf8'), 'preserve');
});

test('macOS and XDG helpers preserve collisions and generate restorable metadata in temporary homes', (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const name = 'with space #中文.db';
  const path = join(fx.root, name);
  const trash = join(fx.root, '.Trash');
  mkdirSync(trash);
  writeFileSync(join(trash, name), 'previous');
  writeFileSync(path, 'current');
  moveToUnixTrash([path], 'darwin', fx.root, '');
  assert.equal(readFileSync(join(trash, name), 'utf8'), 'previous');
  const suffixed = readdirSync(trash).find((f) => f.startsWith(name + '.'));
  assert.equal(readFileSync(join(trash, suffixed), 'utf8'), 'current');
  const xdg = join(fx.root, 'xdg');
  writeFileSync(path, 'linux');
  moveToUnixTrash([path], 'linux', fx.root, xdg);
  assert.equal(readFileSync(join(xdg, 'Trash', 'files', name), 'utf8'), 'linux');
  const info = readFileSync(join(xdg, 'Trash', 'info', name + '.trashinfo'), 'utf8');
  assert.match(info, /^\[Trash Info\]\nPath=.*%20.*%23/);
  assert.equal(decodeURIComponent(info.split('\n')[1].slice(5)), path);
  assert.match(info, /\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/);
  writeFileSync(path, 'rollback');
  assert.throws(() => moveToUnixTrash([path, join(fx.root, 'missing')], 'linux', fx.root, ''), /ENOENT/);
  assert.equal(readFileSync(path, 'utf8'), 'rollback');
  assert.deepEqual(readdirSync(join(fx.root, '.local', 'share', 'Trash', 'info')), []);
});

test('each deletion rechecks the main list and disk identity after preview', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const first = addSession(fx);
  const listed = addSession(fx);
  const changed = addSession(fx);
  const recent = addSession(fx);
  assert.equal((await fx.core.previewSubagentCleanup()).count, 4);
  fx.core.lsClient.deleteConversation = async (id) => {
    fx.rpcCalls.push(id);
    fx.convs.push({ id: listed.id });
    writeFileSync(changed.transcript, '{"source":"USER_EXPLICIT","type":"USER_INPUT"}');
    utimesSync(changed.transcript, changed.time, changed.time);
    const now = new Date(fx.getClock());
    utimesSync(recent.file('db'), now, now);
  };
  const res = await fx.core.deleteSubagentSessions([first.id, listed.id, changed.id, recent.id]);
  assert.deepEqual(res.success, [first.id]);
  assert.deepEqual(fx.rpcCalls, [first.id]);
  assert.ok([listed, changed, recent].every((item) => existsSync(item.brain)));
});

test('subagent cleanup fails closed for offline or truncated main list and linked directories', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const normal = addSession(fx);
  const linked = randomUUID();
  symlinkSync(normal.brain, join(fx.appDataDir, 'brain', linked), 'junction');
  assert.equal((await fx.core.deleteSubagentSessions([linked])).deletedCount, 0);
  fx.core.lsClient.listAllConversations = async () => { throw new Error('offline'); };
  assert.equal((await fx.core.listSubagentSessions()).items[0].protected, true);
  assert.equal((await fx.core.deleteSubagentSessions([normal.id])).deletedCount, 0);
  const client = new LanguageServerClient({ lsAddress: '127.0.0.1:1' });
  client.callRpc = async () => ({ conversations: [], nextPageToken: 'more' });
  fx.core.lsClient.listAllConversations = client.listAllConversations.bind(client);
  assert.equal((await fx.core.previewSubagentCleanup()).count, 0);
  assert.equal((await fx.core.deleteSubagentSessions([normal.id])).deletedCount, 0);
  client.callRpc = async () => ({ error: 'failed to list conversations' });
  assert.equal((await fx.core.deleteSubagentSessions([normal.id])).deletedCount, 0);
  assert.ok(existsSync(normal.transcript));
  assert.deepEqual(fx.rpcCalls, []);
});

test('parent status uses a complete list, annotations and disk files, with conservative handling of conflicts', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const listed = randomUUID();
  const disk = randomUUID();
  const annotation = randomUUID();
  const titleOnly = randomUUID();
  const conflict = randomUUID();
  const senderOnly = addSession(fx);
  writeRecords(senderOnly, [{ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', text: '[Message] sender=' + ID_ACTIVE }]);
  fx.convs.push({ id: listed, annotations: { title: '没有归档标记' } }, { id: conflict, annotations: { archived: false } });
  writeFileSync(join(fx.appDataDir, 'conversations', disk + '.db'), '');
  writeFileSync(join(fx.appDataDir, 'annotations', annotation + '.pbtxt'), 'archived: true\ntitle: "仅本地归档"');
  writeFileSync(join(fx.appDataDir, 'annotations', titleOnly + '.pbtxt'), 'title: "archived: true"');
  writeFileSync(join(fx.appDataDir, 'annotations', conflict + '.pbtxt'), 'archived: true');
  const cases = [
    [addChild(fx, listed), 'active'],
    [senderOnly, 'active'],
    [addChild(fx, conflict), 'active'],
    [addChild(fx, titleOnly), 'active'],
    [addChild(fx, disk.toUpperCase()), 'active'],
    [addChild(fx, ID_RECENT), 'archived'],
    [addChild(fx, annotation), 'archived'],
    [addChild(fx, randomUUID()), 'missing'],
    [addSession(fx), 'unknown'],
    [addSession(fx, null), 'unknown'],
  ];
  const calls = [];
  fx.core.lsClient.listAllConversations = async (...args) => {
    calls.push(args);
    return fx.convs;
  };
  const list = await fx.core.listSubagentSessions();
  assert.deepEqual(calls, [[true, true]]);
  assert.deepEqual(list.summary.parentStatus, { active: 5, archived: 2, missing: 1, unknown: 2 });
  for (const [session, status] of cases) {
    const item = list.items.find((i) => i.id === session.id);
    assert.equal(item.parentStatus, status);
    assert.equal(item.protected, false);
  }
  assert.equal((await fx.core.listSubagentSessions({ parentStatus: 'priority' })).count, 3);
  assert.equal((await fx.core.listSubagentSessions({ skipActiveParents: true })).count, 5);
  assert.equal((await fx.core.listSubagentSessions({ parentStatus: 'active' })).count, 5);
  await assert.rejects(fx.core.previewSubagentCleanup({ parentStatus: 'invalid' }), /parent filter/);
  fx.core.lsClient.listAllConversations = async () => { throw new Error('offline'); };
  const offline = await fx.core.listSubagentSessions();
  assert.equal(offline.summary.parentStatus.missing, 0);
  assert.ok(offline.items.every((i) => i.protected));
  assert.deepEqual(fx.trashCalls, []);
});

test('preview and scheduled cleanup skip active parents by default and honor opt-out without admitting orphans', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const active = addChild(fx, ID_ACTIVE, 240, 'SYSTEM_SDK');
  const archived = addChild(fx, ID_OLD);
  const missing = addChild(fx, randomUUID());
  const unknown = addSession(fx);
  const orphan = addSession(fx, null);
  assert.equal(fx.core.getSettings().subagentSkipActiveParents, true);
  fx.core.updateSettings({ subagentAutoCleanupEnabled: true });
  const preview = await fx.core.previewSubagentCleanup();
  assert.deepEqual(preview.summary.parentStatus, { active: 0, archived: 1, missing: 1, unknown: 1 });
  assert.deepEqual(preview.skipped, [{ id: active.id, parentStatus: 'active', reason: '所属主对话进行中' }]);
  assert.equal((await fx.core.previewSubagentCleanup({ ids: [active.id] })).count, 0);
  assert.equal((await fx.core.previewSubagentCleanup({ parentStatus: 'priority' })).count, 2);
  assert.equal((await fx.core.previewSubagentCleanup({ skipActiveParents: false, parentStatus: 'active' })).count, 1);
  const first = await fx.core.checkScheduledCleanup();
  assert.deepEqual(first.subagents.trashed.sort(), [archived.id, missing.id, unknown.id].sort());
  assert.deepEqual(first.subagents.skipped, preview.skipped);
  assert.ok(existsSync(active.brain) && existsSync(orphan.brain));
  fx.core.updateSettings({ subagentSkipActiveParents: false });
  assert.equal((await fx.core.previewSubagentCleanup()).items[0].id, active.id);
  assert.equal((await fx.core.previewSubagentCleanup({ skipActiveParents: true })).count, 0);
  fx.setClock(fx.getClock() + DAY_MS);
  const second = await fx.core.checkScheduledCleanup();
  assert.deepEqual(second.subagents.trashed, [active.id]);
  assert.ok(existsSync(orphan.brain) && existsSync(join(fx.trash, active.id)));
});

test('an explicit manual choice may recycle an active project child, but cannot override cooldown or running state', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const idle = addChild(fx, ID_ACTIVE);
  const recent = addChild(fx, ID_ACTIVE, 2);
  const running = addChild(fx, ID_ACTIVE);
  fx.convs.push({ id: running.id, isSubagent: true, state: { runState: 'RUN_STATE_RUNNING' } });
  const ids = [idle.id, recent.id, running.id];
  const preview = await fx.core.previewSubagentCleanup({ ids, skipActiveParents: false });
  assert.deepEqual(preview.items.map((item) => item.id), [idle.id]);
  const result = await fx.core.deleteSubagentSessions(ids);
  assert.deepEqual(result.trashed, [idle.id]);
  assert.equal(result.failed.length, 2);
  assert.ok(existsSync(recent.brain) && existsSync(running.brain));
  assert.equal(fx.core.getCleanupLogs()[0].items[0].parentStatus, 'active');
});

test('a reopened parent is rechecked after preview for both scheduled and confirmed manual cleanup', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const session = addChild(fx, ID_RECENT);
  fx.core.updateSettings({ subagentAutoCleanupEnabled: true });
  const preview = fx.core.previewSubagentCleanup.bind(fx.core);
  fx.core.previewSubagentCleanup = async (options) => {
    const result = await preview(options);
    assert.equal(result.items[0].parentStatus, 'archived');
    fx.convs.find((c) => c.id === ID_RECENT).annotations.archived = false;
    return result;
  };
  const run = await fx.core.checkScheduledCleanup();
  assert.match(run.subagents.failed[0].error, /所属主对话进行中/);
  const manual = await fx.core.deleteSubagentSessions([session.id], { expectedParentStatuses: { [session.id]: 'archived' } });
  assert.match(manual.failed[0].error, /主对话状态已变化/);
  assert.deepEqual(fx.trashCalls, []);
  assert.deepEqual(fx.rpcCalls, []);
  assert.ok(existsSync(session.brain));
});

test('subagent scheduling is independent, opt-in, respects retention and SDK setting, never selects orphans', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const normal = addSession(fx);
  const sdk = addSession(fx, 'SYSTEM_SDK');
  const orphan = addSession(fx, null, 200);
  const younger = addSession(fx, 'SYSTEM', 12);
  const recent = addSession(fx, 'SYSTEM', 2);
  const running = addSession(fx);
  fx.convs.push({ id: running.id, isSubagent: true, state: { runState: 'RUN_STATE_RUNNING' } });
  const settings = fx.core.getSettings();
  assert.equal(settings.subagentAutoCleanupEnabled, false);
  assert.equal(settings.subagentRetentionHours, 24);
  assert.equal(settings.subagentIncludeSdk, true);
  assert.equal((await fx.core.checkScheduledCleanup()).triggered, false);
  assert.equal(fx.core.updateSettings({ subagentRetentionHours: 9999 }).subagentRetentionHours, 8760);
  assert.equal(fx.core.updateSettings({ subagentRetentionHours: 0 }).subagentRetentionHours, 8760);
  fx.core.updateSettings({ subagentAutoCleanupEnabled: true, subagentRetentionHours: 24, subagentIncludeSdk: false, checkIntervalHours: 1 });
  const pending = fx.core.checkScheduledCleanup();
  assert.equal((await fx.core.checkScheduledCleanup()).reason, 'already_running');
  const first = await pending;
  assert.deepEqual(first.subagents.success, [normal.id]);
  assert.equal(first.cleanedCount, 1);
  assert.equal(fx.core.getCleanupLogs()[0].mode, 'recycle_bin');
  assert.equal(fx.core.getCleanupLogs()[0].trigger, 'scheduled');
  assert.equal(first.subagents.trashedCount, 1);
  assert.equal(first.trashedBytes, normal.diskBytes);
  assert.equal(first.freedBytes, 0);
  assert.ok(existsSync(join(fx.trash, normal.id)));
  assert.equal((await fx.core.checkScheduledCleanup()).reason, 'interval_not_reached');
  fx.setClock(fx.getClock() + HOUR_MS);
  fx.core.updateSettings({ subagentRetentionHours: 1, subagentIncludeSdk: true });
  const second = await fx.core.checkScheduledCleanup();
  assert.deepEqual(second.subagents.success, [sdk.id, younger.id]);
  assert.equal(fx.trashCalls.length, 3);
  assert.ok(existsSync(orphan.brain) && existsSync(recent.brain) && existsSync(running.brain));
  assert.ok(existsSync(join(fx.appDataDir, 'brain', ID_OLD)));
  assert.equal(fx.core.getCleanupLogs().length, 2);
});

test('scheduled and manual deletes reject a subagent that became an orphan after preview', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const session = addSession(fx);
  const preview = fx.core.previewSubagentCleanup.bind(fx.core);
  fx.core.previewSubagentCleanup = async (options) => {
    const result = await preview(options);
    assert.equal(result.count, 1);
    rmSync(session.transcript);
    for (const ext of ['pb', 'db', 'db-shm', 'db-wal']) rmSync(session.file(ext));
    setTreeTime(session.brain, session.time);
    return result;
  };
  fx.core.updateSettings({ subagentAutoCleanupEnabled: true });
  const scheduled = await fx.core.checkScheduledCleanup();
  assert.equal(scheduled.subagents.failed.length, 1);
  const manual = await fx.core.deleteSubagentSessions([session.id], { expectedKinds: { [session.id]: 'system' } });
  assert.equal(manual.failed.length, 1);
  assert.deepEqual(fx.rpcCalls, []);
  assert.ok(existsSync(session.brain));
});

test('legacy state migrates and shared settings and audit records survive separate MCP and sidecar instances', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  mkdirSync(join(fx.root, 'config'), { recursive: true });
  writeFileSync(fx.statePath, JSON.stringify({ settings: { retentionDays: 14 }, cleanupLogs: [{ count: 3 }] }));
  const mcp = new ArchiveManagerCore({
    appDataDir: fx.appDataDir, statePath: fx.statePath, lsClient: fx.core.lsClient, now: fx.getClock, moveToTrash: fx.moveToTrash,
  });
  assert.equal(mcp.getSettings().subagentAutoCleanupEnabled, false);
  assert.equal(mcp.getSettings().subagentSkipActiveParents, true);
  const sdk = addSession(fx, 'SYSTEM_SDK');
  mcp.updateSettings({ subagentAutoCleanupEnabled: true, autoCleanupEnabled: true });
  await fx.core.listArchivedConversations();
  const result = await fx.core.checkScheduledCleanup();
  assert.equal(result.cleanedCount, 2);
  assert.deepEqual(result.subagents.success, [sdk.id]);
  assert.deepEqual(result.details.success, [ID_OLD]);
  assert.equal(mcp.getSettings().retentionDays, 14);
  assert.deepEqual(mcp.getCleanupLogs().map((l) => l.count), [1, 1, 3]);
  mcp.updateSettings({ subagentAutoCleanupEnabled: false });
  assert.equal(fx.core.getSettings().subagentAutoCleanupEnabled, false);
});

test('Sidecar HTTP server enforces X-Sidecar-Token and serves API & HTML', async (t) => {
  const fx = createFixture();
  const server = createArchiveHttpServer(fx.core, { token: 'secret-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    fx.cleanup();
  });

  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /归档管理/);

  const unauth = await fetch(`${base}/api/archived`);
  assert.equal(unauth.status, 401);

  const auth = await fetch(`${base}/api/archived`, { headers: { 'X-Sidecar-Token': 'secret-token' } });
  assert.equal(auth.status, 200);
  const items = await auth.json();
  assert.equal(items.length, 4);
});

test('Sidecar subagent routes authenticate, preview, update settings and revalidate deletions', async (t) => {
  const fx = createFixture();
  const normal = addSession(fx);
  const sdk = addSession(fx, 'SYSTEM_SDK');
  const server = createArchiveHttpServer(fx.core, { token: 'secret' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    fx.cleanup();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const call = async (path, data) => {
    const res = await fetch(base + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-Sidecar-Token': 'secret', 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    assert.equal(res.status, 200);
    return await res.json();
  };
  for (const path of ['subagents', 'subagents/preview', 'subagents/delete']) {
    const init = path.endsWith('delete') ? { method: 'POST', body: JSON.stringify({ ids: [normal.id] }) } : {};
    assert.equal((await fetch(base + path, init)).status, 401);
  }
  assert.equal((await call('subagents')).count, 2);
  const active = addChild(fx, ID_ACTIVE);
  assert.equal((await call('subagents?parentStatus=active')).items[0].id, active.id);
  assert.equal((await call('subagents?skipActiveParents=true')).count, 2);
  assert.equal((await call('subagents/preview?parentStatus=active')).count, 0);
  assert.equal((await call('subagents/preview?parentStatus=active&skipActiveParents=false')).count, 1);
  assert.equal((await call('subagents/preview', { ids: [active.id], skipActiveParents: false })).count, 1);
  const stale = await call('subagents/delete', { ids: [active.id], expectedParentStatuses: { [active.id]: 'missing' } });
  assert.equal(stale.trashedCount, 0);
  const changed = await call('subagents/delete', { ids: [active.id], expectedParentIds: { [active.id]: ID_OLD } });
  assert.match(changed.failed[0].error, /所属主对话已变化/);
  assert.ok(existsSync(active.brain));
  assert.equal((await call('subagents/preview?includeSdk=false')).count, 1);
  assert.equal((await call('subagents/preview?minAgeHours=72')).count, 0);
  assert.equal((await call('subagents/preview', { ids: [normal.id] })).totalBytes, normal.diskBytes);
  assert.equal((await call('settings', { subagentRetentionHours: 72 })).subagentRetentionHours, 72);
  assert.ok(existsSync(normal.brain));
  const deleted = await call('subagents/delete', { ids: [normal.id, ID_ACTIVE] });
  assert.deepEqual(deleted.success, [normal.id]);
  assert.equal(deleted.mode, 'recycle_bin');
  assert.equal(deleted.trashedCount, 1);
  assert.ok(existsSync(join(fx.trash, normal.id)));
  assert.equal(deleted.failed.length, 1);
  assert.equal((await call('subagents?parentStatus=unknown')).items[0].id, sdk.id);
  assert.equal((await call('cleanup/logs'))[0].scope, 'subagent');
});

test('MCP stdio initializes, exposes the shared UI and calls subagent tools against a temporary LS', { timeout: 15000 }, async (t) => {
  const fx = createFixture();
  fx.setClock(Date.now());
  const normal = addSession(fx);
  const orphan = addSession(fx, null);
  const deleted = [];
  const ls = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url.endsWith('/ListConversations')) {
      res.end(JSON.stringify({ conversations: fx.convs }));
    } else if (req.url.endsWith('/DeleteConversation')) {
      deleted.push(JSON.parse(body).conversationId);
      res.writeHead(404);
      res.end(JSON.stringify({ code: 'not_found' }));
    } else {
      res.writeHead(400);
      res.end();
    }
  });
  await new Promise((resolve) => ls.listen(0, '127.0.0.1', resolve));
  const bootstrap = `
    import { startMcpServer } from '${new URL('../../../mcp/server.mjs', import.meta.url).href}';
    import { ArchiveManagerCore } from '${new URL('../core.mjs', import.meta.url).href}';
    import { renameSync } from 'node:fs';
    import { basename, join } from 'node:path';
    startMcpServer(new ArchiveManagerCore({
      moveToTrash(paths) {
        for (const path of paths) renameSync(path, join(process.env.MOCK_TRASH, basename(path)));
      },
    }));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', bootstrap], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env, USERPROFILE: fx.root, HOME: fx.root,
      MOCK_TRASH: fx.trash,
      ANTIGRAVITY_APP_DATA_DIR: fx.appDataDir,
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:' + ls.address().port,
      ANTIGRAVITY_CSRF_TOKEN: 'mock',
    },
  });
  t.after(() => {
    child.kill();
    ls.close();
    fx.cleanup();
  });
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const response = JSON.parse((await responses.next()).value);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined);
    return response.result;
  }
  const callTool = async (name, args = {}) => {
    const result = await request('tools/call', { name, arguments: args });
    return result.structuredContent;
  };
  const info = await request('initialize');
  assert.equal(info.serverInfo.name, 'agy-archive-manager');
  assert.equal(info.serverInfo.version, '1.1.0');
  const toolNames = (await request('tools/list')).tools.map((tool) => tool.name);
  for (const name of ['open_archive_manager', 'delete_archived_conversations', 'preview_auto_cleanup',
    'list_subagent_sessions', 'preview_subagent_cleanup', 'delete_subagent_sessions']) {
    assert.ok(toolNames.includes(name));
  }
  const resource = await request('resources/read', { uri: 'ui://archive-manager/app.html' });
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(resource.contents[0].text, /ui\/initialize/);
  assert.match(resource.contents[0].text, /delete_subagent_sessions/);
  const config = { subagentAutoCleanupEnabled: true, subagentRetentionHours: 60, subagentIncludeSdk: false, subagentSkipActiveParents: false };
  await callTool('update_auto_cleanup_settings', config);
  assert.ok(existsSync(join(fx.root, '.gemini', 'config', 'archive-manager', 'state.json')));
  const settings = await callTool('get_auto_cleanup_settings');
  for (const [key, value] of Object.entries(config)) assert.equal(settings[key], value);
  assert.equal((await callTool('list_subagent_sessions')).count, 2);
  const active = addChild(fx, ID_ACTIVE);
  assert.equal((await callTool('list_subagent_sessions', { parentStatus: 'active' })).items[0].id, active.id);
  assert.equal((await callTool('list_subagent_sessions', { skipActiveParents: true })).count, 2);
  assert.equal((await callTool('preview_subagent_cleanup', { parentStatus: 'active' })).count, 1);
  assert.equal((await callTool('preview_subagent_cleanup', { skipActiveParents: true })).count, 1);
  await callTool('update_auto_cleanup_settings', { subagentSkipActiveParents: true });
  const preview = await callTool('preview_subagent_cleanup');
  assert.equal(preview.count, 1);
  assert.equal(preview.items[0].id, normal.id);
  assert.ok(existsSync(normal.transcript));
  const changed = await callTool('delete_subagent_sessions', { ids: [normal.id], expectedParentIds: { [normal.id]: ID_OLD } });
  assert.match(changed.failed[0].error, /所属主对话已变化/);
  const result = await callTool('delete_subagent_sessions', { ids: [normal.id, ID_ACTIVE] });
  assert.deepEqual(result.success, [normal.id]);
  assert.equal(result.mode, 'recycle_bin');
  assert.match(result.message, /已移入回收站/);
  assert.ok(existsSync(join(fx.trash, normal.id)));
  assert.equal(result.failed.length, 1);
  assert.deepEqual(deleted, [normal.id]);
  assert.ok(existsSync(orphan.brain) && !existsSync(normal.brain));
});

test('shared HTML and injected scripts compile for both transports', () => {
  assert.equal((UI_MARKUP.match(/class="toolbar-row"/g) || []).length, 4);
  assert.match(UI_STYLES, /\.toolbar-row\s*\{[^}]*justify-content: flex-start;[^}]*flex-wrap: wrap;/);
  assert.match(UI_STYLES, /\.toolbar-row > \*\s*\{[^}]*max-width: 100%/);
  assert.match(UI_STYLES, /\.toolbar-row select\s*\{[^}]*min-width: 0/);
  assert.match(UI_STYLES, /\.card-badges\s*\{[^}]*flex-wrap: wrap/);
  assert.match(UI_STYLES, /\.group-line\s*\{[^}]*flex-wrap: wrap/);
  assert.match(UI_STYLES, /\.group-info\s*\{[^}]*min-width: 0/);
  assert.match(UI_STYLES, /\.group-line \.card-title\s*\{[^}]*max-width: 100%/);
  const parentFilter = UI_MARKUP.split('id="sessionParentStatus"')[1].split('</select>')[0];
  assert.deepEqual([...parentFilter.matchAll(/value="([^"]+)"/g)].map((m) => m[1]),
    ['all', 'priority', 'archived', 'missing', 'active', 'unknown']);
  assert.match(UI_STYLES, /\.header-actions\s*\{[^}]*margin-inline-start: auto;/);
  assert.match(UI_STYLES, /-webkit-line-clamp: 3/);
  for (const isMcp of [true, false]) {
    const html = buildSharedHtml({ isMcp });
    assert.match(html, /escapeHtml/);
    assert.match(html, /子代理清理/);
    new Script(html.split('<script>')[1].split('</script>')[0]);
  }
  new Script(buildSettingsInjectionScript());
});

test('nested teamwork sessions resolve the real root before filtering or recycling intermediates', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const removed = randomUUID();
  const user = addSession(fx, 'USER_EXPLICIT');
  writeRecords(user, [{ type: 'USER_INPUT', source: 'USER_EXPLICIT', text: '仅有本地记录的项目' }]);
  for (const [root, status, title] of [
    [ID_OLD, 'archived', '旧项目排查'], [removed, 'missing', ''],
    [ID_ACTIVE, 'active', '活跃对话'], [user.id, 'active', '仅有本地记录的项目'],
  ]) {
    const a = addChild(fx, root, 90);
    const b = addChild(fx, a.id, 80, 'SYSTEM_SDK');
    const c = addChild(fx, b.id, 70);
    fx.convs.push({ id: b.id, isSubagent: true, title: '中间层' });
    const ids = [a.id, b.id, c.id];
    const { items } = await fx.core.listSubagentSessions({ parentStatus: status });
    for (const [i, id] of ids.entries()) {
      const item = items.find((entry) => entry.id === id);
      assert.equal(item.directParentId, [root, a.id, b.id][i]);
      assert.equal(item.depth, i + 1);
      assert.equal(item.parentId, root);
      assert.equal(item.parentTitle, title);
      assert.equal(item.parentStatus, status);
    }
    const preview = await fx.core.previewSubagentCleanup({ ids, includeSdk: false });
    assert.deepEqual(preview.items.map((item) => item.id), status === 'active' ? [] : [a.id, c.id]);
    if (status === 'active') continue;
    const result = await fx.core.deleteSubagentSessions(ids, {
      expectedParentStatuses: Object.fromEntries(ids.map((id) => [id, status])),
      expectedParentIds: Object.fromEntries(ids.map((id) => [id, root])),
    });
    assert.deepEqual(result.trashed, ids);
  }
  assert.ok(existsSync(user.brain));
  assert.ok(existsSync(join(fx.appDataDir, 'brain', ID_OLD)));
});

test('remaining descendants follow a recycled intermediate and honor the live root status on the next run', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const a = addChild(fx, ID_RECENT);
  const b = addChild(fx, a.id);
  const c = addChild(fx, b.id);
  assert.deepEqual((await fx.core.deleteSubagentSessions([b.id])).trashed, [b.id]);
  fx.convs.find((conv) => conv.id === ID_RECENT).annotations.archived = false;
  const { items } = await fx.core.listSubagentSessions();
  const child = items.find((item) => item.id === c.id);
  assert.equal(child.parentId, ID_RECENT);
  assert.equal(child.parentStatus, 'active');
  assert.equal(child.depth, 3);
  assert.equal((await fx.core.previewSubagentCleanup()).count, 0);
  fx.core.updateSettings({ subagentAutoCleanupEnabled: true });
  const result = await fx.core.checkScheduledCleanup();
  assert.deepEqual(result.subagents.trashed, []);
  assert.ok(existsSync(a.brain) && existsSync(c.brain));
});

test('cycles and overlong chains are protected, and a missing sender ends in unknown', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const a = addSession(fx);
  const b = addChild(fx, a.id);
  writeRecords(a, [{ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', text: '[Message] sender=' + b.id + ' content=循环' }]);
  const unknown = addChild(fx, addSession(fx).id);
  const noTranscript = addSession(fx);
  rmSync(noTranscript.transcript);
  fx.convs.push({ id: noTranscript.id, isSubagent: true });
  const noSender = addChild(fx, noTranscript.id);
  let last = ID_OLD;
  for (let i = 0; i < 16; i++) last = addChild(fx, last).id;
  const tooDeep = addChild(fx, last);
  const { items } = await fx.core.listSubagentSessions();
  const find = (id) => items.find((item) => item.id === id);
  assert.equal(find(last).depth, 16);
  assert.equal(find(unknown.id).parentStatus, 'unknown');
  assert.equal(find(unknown.id).parentId, '');
  assert.equal(find(noSender.id).parentStatus, 'unknown');
  assert.equal(find(noTranscript.id), undefined);
  const ids = [a.id, b.id, tooDeep.id];
  for (const id of ids) {
    assert.equal(find(id).parentStatus, 'unknown');
    assert.equal(find(id).protected, true);
    assert.match(find(id).protectedReason, /循环或超出深度/);
  }
  assert.equal((await fx.core.previewSubagentCleanup({ ids })).count, 0);
  assert.equal((await fx.core.deleteSubagentSessions(ids)).failed.length, 3);
  assert.deepEqual(fx.trashCalls, []);
});

test('a root change after preview blocks recycling even if both roots are archived', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const a = addChild(fx, ID_OLD);
  const b = addChild(fx, a.id);
  const preview = await fx.core.previewSubagentCleanup({ ids: [b.id] });
  writeRecords(a, [{ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', text: '[Message] sender=' + ID_RECENT + ' content=新项目' }]);
  const result = await fx.core.deleteSubagentSessions([b.id], {
    expectedParentIds: { [b.id]: preview.items[0].parentId },
    expectedParentStatuses: { [b.id]: 'archived' },
  });
  assert.match(result.failed[0].error, /所属主对话已变化/);
  assert.deepEqual(fx.trashCalls, []);
});

async function openSessionView(t, fx) {
  const elements = {};
  for (const [, id] of UI_MARKUP.matchAll(/\bid="([^"]+)"/g)) {
    const classes = new Set();
    elements[id] = {
      style: {},
      classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
      addEventListener(event, fn) { this[event] = fn; },
      setAttribute(name, value) { this[name] = value; },
    };
  }
  const list = elements.sessionList;
  Object.defineProperty(list, 'innerHTML', {
    get() { return this.html; },
    set(html) {
      this.html = html;
      this.checks = new Map(Array.from(html.matchAll(/<input type="checkbox" data-group-check="([^"]+)"[^>]*>/g),
        ([tag, key]) => [key, { dataset: { groupCheck: key }, disabled: tag.includes(' disabled') }]));
    },
  });
  list.querySelectorAll = (selector) => selector === '[data-group-check]' ? [...list.checks.values()] : [];
  list.querySelector = () => null;
  const calls = [];
  const rpc = async (path, method, data) => {
    calls.push(path);
    if (path === '/api/archived') return [];
    if (path === '/api/settings') return method === 'POST' ? fx.core.updateSettings(data) : fx.core.getSettings();
    if (path === '/api/cleanup/logs') return fx.core.getCleanupLogs();
    if (path === '/api/subagents') return fx.core.listSubagentSessions();
    if (path === '/api/subagents/preview') return fx.core.previewSubagentCleanup(data);
    if (path === '/api/subagents/delete') return fx.core.deleteSubagentSessions(data.ids, data);
    throw new Error('unexpected endpoint: ' + path);
  };
  t.mock.method(globalThis, 'setTimeout', () => 0);
  initArchiveManagerUI({ getElementById: (id) => elements[id] }, rpc);
  await elements.tabSubagents.click();
  return { elements, calls };
}

test('root groups start collapsed, support partial selection and recycle only confirmed children', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const a = addChild(fx, ID_OLD);
  const b = addChild(fx, a.id, 48, 'SYSTEM_SDK');
  const recent = addChild(fx, b.id, 1);
  const missing = randomUUID();
  addChild(fx, missing);
  addSession(fx);
  const orphan = addSession(fx, null);
  const { elements: el } = await openSessionView(t, fx);
  const list = el.sessionList;
  const toggle = () => list.click({ target: { closest: () => ({ dataset: { toggleGroup: ID_OLD } }) } });
  const checkGroup = (checked, key = ID_OLD) => {
    const target = list.checks.get(key);
    target.checked = checked;
    list.change({ target });
  };
  assert.equal(el.groupStats.textContent, '4 组 · 6 项');
  assert.equal([...list.checks.keys()][0], ID_OLD);
  assert.equal(list.innerHTML.match(/aria-expanded="false"/g).length, 4);
  assert.doesNotMatch(list.innerHTML, /class="card" data-id=/);
  assert.match(list.innerHTML, /旧项目排查/);
  assert.match(list.innerHTML, /共 3 个子代理 · 可清理 2 个 · 受保护 1 个/);
  const group = await fx.core.listSubagentSessions({ parentStatus: 'archived' });
  assert.ok(list.innerHTML.includes('title="整组占用">' + formatBytes(group.totalBytes)));
  assert.ok(list.innerHTML.includes('已删除主对话 ' + missing.slice(0, 8)));
  assert.match(list.innerHTML, /来源未知子代理/);
  assert.match(list.innerHTML, /孤儿目录（仅手动勾选）/);
  assert.equal(list.checks.get('orphan_brain').disabled, true);
  checkGroup(true, 'orphan_brain');
  assert.equal(el.btnDeleteSessions.disabled, true);
  checkGroup(true);
  assert.equal(el.btnDeleteSessions.textContent, '移入回收站 (2)');
  toggle();
  assert.equal(list.innerHTML.match(/class="card" data-id=/g).length, 3);
  assert.match(list.innerHTML, /嵌套子代理 · 第 3 层/);
  assert.ok(list.innerHTML.includes('data-id="' + recent.id + '" disabled'));
  assert.ok(list.innerHTML.includes('data-id="' + b.id + '" checked'));
  checkGroup(false);
  assert.equal(el.btnDeleteSessions.disabled, true);
  el.sessionSearch.value = b.id;
  el.sessionSearch.input();
  assert.equal(list.checks.size, 1);
  assert.match(list.innerHTML, /匹配 2 个/); // b and its direct child
  checkGroup(true);
  el.sessionSearch.value = '';
  el.sessionSearch.input();
  assert.equal(list.checks.get(ID_OLD).indeterminate, true);
  checkGroup(true);
  list.change({ target: { getAttribute: () => a.id, checked: false } });
  assert.equal(list.checks.get(ID_OLD).indeterminate, true);
  assert.equal(list.checks.get(ID_OLD).checked, false);
  toggle();
  assert.doesNotMatch(list.innerHTML, /class="card" data-id=/);
  el.btnToggleGroups.click();
  assert.equal(el.btnToggleGroups.textContent, '全部折叠');
  assert.equal(list.innerHTML.match(/aria-expanded="true"/g).length, 4);
  el.btnToggleGroups.click();
  assert.equal(list.checks.get(ID_OLD).indeterminate, true);
  await el.btnDeleteSessions.click();
  assert.equal(el.deleteModalCount.textContent, '1');
  assert.ok(el.deleteModalItems.innerHTML.includes(b.id));
  await el.btnConfirmDelete.click();
  assert.deepEqual(fx.rpcCalls.map((call) => call.id), [b.id]);
  assert.ok(existsSync(a.brain) && existsSync(recent.brain) && existsSync(orphan.brain));
});

test('parent dropdown narrows the list, quick selection skips active parents and manual confirmation warns about them', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const active = addChild(fx, ID_ACTIVE);
  const archived = addChild(fx, ID_OLD);
  const missing = addChild(fx, randomUUID());
  const orphan = addSession(fx, null);
  const { elements: el } = await openSessionView(t, fx);
  el.btnToggleGroups.click();
  const filter = (value) => {
    el.sessionParentStatus.value = value;
    el.sessionParentStatus.change();
    return Array.from(el.sessionList.innerHTML.matchAll(/class="card" data-id="([^"]+)"/g), (match) => match[1]).sort();
  };
  assert.match(el.sessionList.innerHTML, /主对话进行中/);
  assert.match(el.sessionList.innerHTML, /主对话已归档/);
  assert.match(el.sessionList.innerHTML, /主对话已删除/);
  assert.deepEqual(filter('archived'), [archived.id]);
  assert.deepEqual(filter('missing'), [missing.id]);
  assert.deepEqual(filter('unknown'), [orphan.id]);
  assert.deepEqual(filter('priority'), [archived.id, missing.id].sort());
  assert.deepEqual(filter('active'), [active.id]);
  assert.equal(el.btnSelectSessions.disabled, true);
  assert.ok(!el.sessionList.innerHTML.includes('data-id="' + active.id + '" disabled'));
  await el.btnSettings.click();
  assert.equal(el.cfgSkipActiveParents.checked, true);
  el.cfgSkipActiveParents.checked = false;
  el.cfgSubagentHours.reportValidity = () => true;
  await el.btnSaveSettings.click();
  assert.equal(fx.core.getSettings().subagentSkipActiveParents, false);
  filter('all');
  el.btnSelectSessions.click();
  await el.btnDeleteSessions.click();
  assert.equal(el.deleteModalCount.textContent, '2');
  assert.ok(!el.deleteModalItems.innerHTML.includes(active.id));
  assert.match(el.activeParentNotice.textContent, /未包含/);
  el.btnCancelDelete.click();
  el.btnClearSessions.click();
  el.sessionList.change({ target: { getAttribute: () => active.id, checked: true } });
  await el.btnDeleteSessions.click();
  assert.equal(el.activeParentNotice.hidden, false);
  assert.match(el.activeParentNotice.textContent, /包含 1 个/);
  assert.match(el.deleteModalItems.innerHTML, /主对话进行中/);
  await el.btnConfirmDelete.click();
  assert.deepEqual(fx.rpcCalls.map((call) => call.id), [active.id]);
});

test('shared session UI filters tasks, workspace, parent and IDs, sorts, and selects only eligible matches', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const normal = addSession(fx, 'SYSTEM', 180);
  const sdk = addSession(fx, 'SYSTEM_SDK', 12);
  const orphan = addSession(fx, null, 48);
  const recent = addSession(fx, 'SYSTEM', 2);
  writeRecords(sdk, [
    { type: 'SYSTEM_MESSAGE', source: 'SYSTEM_SDK', content: 'SessionStart hook\nWorkspace: /tmp/PluginLab' },
    { type: 'SYSTEM_MESSAGE', text: '[Message] sender=' + ID_RECENT + ' content=检查 CSS & 溢出 ' + 'x'.repeat(400) },
  ]);
  const { elements: el } = await openSessionView(t, fx);
  el.btnToggleGroups.click();
  const visible = () => Array.from(el.sessionList.innerHTML.matchAll(/class="card" data-id="([^"]+)"/g), (match) => match[1]);
  assert.equal(visible()[0], sdk.id);
  assert.match(el.sessionList.innerHTML, /card-preview-text/);
  assert.match(el.sessionList.innerHTML, /CSS &amp; 溢出/);
  assert.match(el.sessionList.innerHTML, /受保护/);
  for (const query of ['css', 'pluginlab', '昨天归档', sdk.id.toUpperCase(), ID_RECENT]) {
    el.sessionSearch.value = query;
    el.sessionSearch.input();
    assert.deepEqual(visible(), [sdk.id]);
  }
  el.btnSelectSessions.click();
  assert.equal(el.btnDeleteSessions.textContent, '移入回收站 (1)');
  assert.match(el.sessionSize.textContent, /预计释放 [1-9]/);
  el.sessionSearch.value = '';
  el.sessionSearch.input();
  el.sessionSort.value = 'time_asc';
  el.sessionSort.change();
  assert.deepEqual(visible(), [orphan.id, sdk.id, normal.id, recent.id]);
  el.sessionSort.value = 'time_desc';
  el.sessionSort.change();
  assert.deepEqual(visible(), [recent.id, normal.id, sdk.id, orphan.id]);
  el.sessionKind.value = 'orphan_brain';
  el.sessionKind.change();
  assert.deepEqual(visible(), [orphan.id]);
  assert.equal(el.btnSelectSessions.disabled, true);
  assert.match(el.sessionSize.textContent, /隐藏的 1 项/);
  el.btnClearSessions.click();
  el.sessionKind.value = '';
  el.sessionAge.value = '168';
  el.sessionAge.change();
  assert.deepEqual(visible(), [normal.id]);
  el.btnSelectSessions.click();
  await el.btnDeleteSessions.click();
  assert.ok(el.deleteModalItems.innerHTML.includes(normal.id));
  assert.equal(el.deleteModalCount.textContent, '1');
  assert.deepEqual(fx.trashCalls, []);
});

test('shared UI excludes orphans from quick selection, previews, cancels and confirms only the selected IDs', async (t) => {
  const fx = createFixture();
  t.after(fx.cleanup);
  const normal = addSession(fx);
  const recent = addSession(fx, 'SYSTEM', 2);
  const sdk = addSession(fx, 'SYSTEM_SDK', 12);
  const orphan = addSession(fx, null);
  const { elements, calls } = await openSessionView(t, fx);
  elements.btnToggleGroups.click();
  assert.equal(elements.archiveView.hidden, true);
  assert.equal(elements.btnDeleteSessions.disabled, true);
  assert.ok(elements.sessionList.innerHTML.includes('data-id="' + recent.id + '" disabled'));
  elements.sessionAge.value = '24';
  elements.btnSelectSessions.click();
  await elements.btnDeleteSessions.click();
  assert.equal(elements.deleteModalCount.textContent, '1');
  assert.equal(elements.archiveDeleteTip.hidden, true);
  assert.equal(elements.sessionTrashTip.hidden, false);
  assert.equal(elements.btnConfirmDelete.textContent, '确认移入回收站');
  assert.equal(elements.deleteSizeLabel.textContent, '文件大小');
  assert.equal(elements.deleteModalSize.textContent, normal.diskBytes + ' B');
  assert.ok(elements.deleteModalItems.innerHTML.includes(normal.id));
  assert.equal(elements.deleteModal.classList.contains('active'), true);
  elements.btnCancelDelete.click();
  assert.equal(elements.deleteModal.classList.contains('active'), false);
  assert.deepEqual(fx.rpcCalls, []);
  elements.sessionAge.value = '6';
  elements.sessionKind.value = 'system_sdk';
  elements.btnSelectSessions.click();
  elements.sessionList.change({ target: { getAttribute: () => orphan.id, checked: true } });
  await elements.btnDeleteSessions.click();
  assert.equal(elements.deleteModalCount.textContent, '2');
  assert.equal(calls.at(-1), '/api/subagents/preview');
  await elements.btnConfirmDelete.click();
  assert.deepEqual(fx.rpcCalls.map((call) => call.id), [sdk.id, orphan.id]);
  assert.match(elements.toastBar.textContent, /可从系统回收站还原/);
  assert.ok(existsSync(join(fx.trash, sdk.id)) && existsSync(join(fx.trash, orphan.id)));
  assert.ok(existsSync(normal.brain) && existsSync(recent.brain));
  assert.equal(elements.btnDeleteSessions.disabled, true);
  await elements.tabArchived.click();
  await elements.listContainer.click({ target: { getAttribute: () => ID_OLD, classList: { contains: (key) => key === 'btn-delete' } } });
  assert.equal(elements.archiveDeleteTip.hidden, false);
  assert.equal(elements.sessionTrashTip.hidden, true);
  assert.equal(elements.btnConfirmDelete.textContent, '确认永久删除');
});
