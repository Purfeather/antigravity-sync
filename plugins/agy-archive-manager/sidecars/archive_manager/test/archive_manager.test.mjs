import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ArchiveManagerCore, parseAnnotationPbtxt } from '../core.mjs';
import { createArchiveHttpServer } from '../server.mjs';
import { buildSharedHtml } from '../ui_shared.mjs';

const ID_OLD = '11111111-1111-4111-8111-111111111111';
const ID_STARRED = '22222222-2222-4222-8222-222222222222';
const ID_RECENT = '33333333-3333-4333-8333-333333333333';
const ID_ACTIVE = '44444444-4444-4444-8444-444444444444';
const ID_RUNNING = '55555555-5555-4555-8555-555555555555';

const DAY_MS = 24 * 3600 * 1000;

function createFixture() {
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
  const core = new ArchiveManagerCore({
    appDataDir,
    statePath,
    lsClient,
    now: () => clock,
  });

  return {
    root,
    appDataDir,
    statePath,
    convs,
    rpcCalls,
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

test('MCP stdio server responds to initialize, tools/list, and resources/read', async () => {
  const serverPath = fileURLToPath(new URL('../../../mcp/server.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });

  const responses = [];
  let buf = '';
  const waitForCount = (n) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP response timeout')), 5000);
    const check = () => {
      if (responses.length >= n) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) responses.push(JSON.parse(line));
      }
      check();
    });
    check();
  });

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://archive-manager/app.html' } }) + '\n');

  await waitForCount(3);
  child.kill();

  assert.equal(responses[0].result.serverInfo.name, 'agy-archive-manager');
  const toolNames = responses[1].result.tools.map((t) => t.name);
  assert.ok(toolNames.includes('open_archive_manager'));
  assert.ok(toolNames.includes('delete_archived_conversations'));
  assert.ok(toolNames.includes('preview_auto_cleanup'));
  assert.equal(responses[2].result.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(responses[2].result.contents[0].text, /ui\/initialize/);
  assert.match(buildSharedHtml({ isMcp: true }), /escapeHtml/);
});
