import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cdp from '../src/cdp.js';
import {
  installedFileMenuTools, parseMenuUri, planFileMenuLaunch, copyWindowsFile, performFileMenuAction,
} from '../sidecars/studio/server/file-menu.mjs';
import { registerStudioApis } from '../sidecars/studio/main.mjs';

const enabled = () => ({ fileLinkContextMenu: true, fileTreeContextMenu: true, pluginCardContextMenu: true });
const settings = { config: enabled, stillCurrent: () => true };
const cid = '12345678-1234-1234-1234-123456789abc';

function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'file-menu-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  const sibling = path.join(dir, 'project-archive');
  for (const p of [root, sibling]) mkdirSync(p);
  const filename = path.join(root, "notes; Alice's $5 (五月).md");
  const outside = path.join(sibling, 'notes.md');
  writeFileSync(filename, 'fixture'); writeFileSync(outside, 'fixture');
  return { dir, root, sibling, filename, uri: pathToFileURL(filename).href, outside };
}

test('menu URI parsing is literal, rejects traversal / ambiguous schemes and accepts bounded locations', () => {
  for (const hash of ['#L27:8', '#27:C8', '#L27:8-L30'])
    assert.deepEqual(parseMenuUri('file:///a.md' + hash, 'linux'), { filename: '/a.md', line: 27, column: 8 });
  for (const hash of ['#L4:C2-L6:C5', '#L4:C2-6:C5'])
    assert.deepEqual(parseMenuUri('file:///a.md' + hash, 'linux'), { filename: '/a.md', line: 4, column: 2 });
  assert.equal(parseMenuUri('file:///a.md#L5-L9', 'linux').column, 1);
  for (const u of [
    'file://localhost/a', 'https://example.test/a', 'file:////server/share/a', 'file:///root/../file',
    'file:///root/%2e%2e/file', 'file:///root//file', 'file:///root%2ffile', 'file:///root%5cfile',
    'file:///a?b', 'file:///a#L0', 'file:///a#L100000000', 'file:///a#L1:-1', 'file:///a#L10-L5', 'file:///a#L10-5', 'file:///a#L10:C1-L5:C9', 'file:///a%00b',
    'file:///a%22b', 'file:///a%xx', 'file:///a' + 'b'.repeat(4096),
  ]) assert.equal(parseMenuUri(u, 'linux'), null, u);
  for (const u of ['file:///C:/a/CON.txt', 'file:///C:/a.md:data','file:///C:/a%20/b','file:///C:/a./b'])
    assert.equal(parseMenuUri(u, 'win32'), null, u);
});

test('fixed tool discovery only tests installed absolute allowlist entries and pins terminal cwd', () => {
  const env = { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local', PATH: '.', ProgramFiles: 'C:\\Program Files' };
  const probes = [];
  const tools = installedFileMenuTools({ platform: 'win32', env, executable: p => { probes.push(p); return true; } });
  assert.ok(probes.every(p => /^[A-Z]:\\/i.test(p)));
  assert.deepEqual(tools.map(t => t.id), ['vscode', 'cursor', 'antigravity', 'notepad-plus-plus', 'windows-terminal', 'powershell', 'explorer']);
  const node = { canonical: "C:\\May; notes\\Alice's draft.md", directory: false };
  const plan = id => planFileMenuLaunch(tools.find(x => x.id === id), { line: 19, column: 4 }, node, 'win32');
  assert.deepEqual(plan('vscode').args, ['-g', node.canonical + ':19:4']);
  assert.deepEqual(plan('windows-terminal'), { args: ['-d', '.'], options: { cwd: 'C:\\May; notes' } });
  assert.deepEqual(plan('powershell'), { args: ['-NoProfile', '-NoLogo', '-NoExit'], options: { cwd: 'C:\\May; notes' } });
  assert.deepEqual(plan('notepad-plus-plus').args, [node.canonical]);
  assert.deepEqual(installedFileMenuTools({ platform: 'linux', executable: () => false }), []);
});

test('launch is limited to a freshly known host workspace and re-detected software', async t => {
  const f = fixture(t);
  let workspace = f.root, lookups = 0, installed = true;
  const launched = [];
  const platform = process.platform;
  const bin = platform === 'win32' ? 'C:\\Program Files\\Microsoft VS Code\\Code.exe' : platform === 'darwin' ?
    '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' : '/usr/bin/code';
  const opts = { ...settings, platform, env: {
    HOME: f.dir, GEMINI_API_KEY: 'fixture', GOOGLE_API_KEY: 'fixture', STUDIO_PRIVATE_FIXTURE: 'fixture',
    ProgramFiles: 'C:\\Program Files', ANTIGRAVITY_LS_ADDRESS: 'stub', ANTIGRAVITY_CSRF_TOKEN: 'stub', ELECTRON_RUN_AS_NODE: '1',
  }, executable: p => installed && p === bin,
  fetchFn: async () => {
    lookups++;
    return { ok: true, json: async () => ({ trajectorySummaries: {
      [cid]: { workspaces: [{ workspaceFolderAbsoluteUri: pathToFileURL(workspace).href }] },
    } }) };
  }, conversationId: cid, appDataDir: f.dir,
  launch: async (cmd, args, options) => { launched.push({ cmd, args, options }); return { ok: true }; },
  };
  const data = { source: 'tree', uri: f.uri + '#L4:C2', mode: 'list-tools' };
  assert.deepEqual(await performFileMenuAction(data, opts), { ok: true, tools: [{ id: 'vscode', label: 'VS Code' }] });
  assert.equal(launched.length, 0);
  assert.equal((await performFileMenuAction({ ...data, mode: 'open-with', toolId: 'vscode' }, opts)).ok, true);
  assert.equal(launched[0].cmd, bin);
  assert.deepEqual(launched[0].args, ['-g', f.filename + ':4:2']);
  assert.ok(!('ANTIGRAVITY_CSRF_TOKEN' in launched[0].options.env) && !('ELECTRON_RUN_AS_NODE' in launched[0].options.env));
  assert.equal(launched[0].options.env.HOME, f.dir);
  for (const key of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'STUDIO_PRIVATE_FIXTURE']) {
    assert.equal(key in launched[0].options.env, false);
  }
  installed = false;
  assert.equal((await performFileMenuAction({ ...data, mode: 'open-with', toolId: 'vscode' }, opts)).reason, 'tool-unavailable');
  workspace = f.sibling;
  assert.equal((await performFileMenuAction({ ...data, roots: [f.root], allowedRoots: [f.root], conversationId: 'other' }, opts)).reason, 'path-not-allowed');
  assert.equal((await performFileMenuAction({ ...data, uri: pathToFileURL(f.outside).href }, { ...opts, conversationId: 'different' })).reason, 'path-not-allowed');
  assert.equal(lookups, 5);
  assert.equal(launched.length, 1);
});

test('unknown tool, outside paths, links, disallowed modes and switched-off sources never launch', async t => {
  const f = fixture(t);
  const opts = { ...settings, allowedRoots: [f.root], executable: () => true,
    launch: () => assert.fail('unexpected app'), nativeAction: () => assert.fail('unexpected open'), clipboard: () => assert.fail('unexpected clipboard') };
  const data = { source: 'tree', uri: f.uri, mode: 'open-with', toolId: 'custom-editor' };
  assert.equal((await performFileMenuAction(data, opts)).reason, 'tool-unavailable');
  assert.equal((await performFileMenuAction({ ...data, source: 'constructor' }, opts)).reason, 'disabled');
  for (const mode of ['open-plugin', 'open'])
    assert.equal((await performFileMenuAction({ ...data, mode }, opts)).reason, 'invalid-mode');
  assert.equal((await performFileMenuAction({ ...data, source: 'plugin', mode: 'open' }, opts)).reason, 'invalid-mode');
  assert.equal((await performFileMenuAction({ ...data, mode: 'reveal', uri: pathToFileURL(f.outside).href }, opts)).reason, 'path-not-allowed');
  assert.equal((await performFileMenuAction(data, { ...opts, config: () => ({ fileLinkContextMenu: true, fileTreeContextMenu: false }) })).reason, 'disabled');
  assert.equal((await performFileMenuAction({ ...data, source: 'chat', mode: 'list-tools' }, { ...opts, config: () => ({ fileLinkContextMenu: false }) })).reason, 'disabled');
  assert.equal((await performFileMenuAction({ mode: 'open-plugin', source: 'plugin', uri: f.uri }, { ...opts, config: () => ({ pluginCardContextMenu: false }) })).reason, 'disabled');
  assert.equal((await performFileMenuAction({ ...data, source: 'chat', mode: 'list-tools' }, { ...opts, config: () => ({}) })).ok, true);
  assert.equal((await performFileMenuAction({ ...data, mode: 'list-tools' }, { ...opts, config: () => ({}) })).ok, true);
  assert.equal((await performFileMenuAction(data, { ...opts, stillCurrent: () => false })).reason, 'disabled');
  if (process.platform !== 'win32') {
    symlinkSync(f.sibling, path.join(f.root, 'link'));
    assert.equal((await performFileMenuAction({ ...data, uri: pathToFileURL(path.join(f.root, 'link', 'notes.md')).href }, opts)).reason, 'path-not-allowed');
    assert.equal((await performFileMenuAction({ ...data, mode: 'copy-file' }, opts)).reason, 'unsupported-platform');
  }
});

test('plugin folder must be one installed direct child with a regular manifest', async t => {
  const f = fixture(t);
  const pluginsRoot = path.join(f.dir, 'plugins');
  const folder = path.join(pluginsRoot, 'studio');
  const nested = path.join(folder, 'nested');
  mkdirSync(nested, { recursive: true });
  const log = [];
  const opts = { ...settings, pluginsRoot, nativeAction: async args => { log.push(args); return { ok: true }; } };
  const open = p => performFileMenuAction({ mode: 'open-plugin', source: 'plugin', uri: pathToFileURL(p).href }, opts);
  for (const p of [pluginsRoot, folder, nested, f.root]) assert.equal((await open(p)).reason, 'path-not-allowed');
  writeFileSync(path.join(folder, 'plugin.json'), '{}');
  assert.equal((await open(folder)).ok, true);
  assert.equal(log.length, 1);
  assert.equal(log[0].mode, 'open'); assert.equal(log[0].target, pathToFileURL(folder).href);
});

test('STA clipboard command waits for completion and keeps path data out of PowerShell source', async () => {
  const uri = "file:///C:/work/Alice's%20May;%20%245.md";
  let pending, call;
  const promise = copyWindowsFile(uri, {}, (bin, args, options, done) => { call = { bin, args, options }; pending = done; });
  assert.ok(call.bin.toLowerCase().endsWith('\\powershell.exe'));
  assert.ok(call.args.includes('-STA') && call.args.at(-1).includes('SetFileDropList'));
  assert.ok(call.args.every(a => !a.includes('Alice'))); assert.equal(call.options.env.AGY_FILE_URI, uri);
  assert.equal(call.options.shell, false);
  pending(null); assert.equal((await promise).ok, true);
  assert.equal((await copyWindowsFile(uri, {}, (_bin, _args, _opts, done) => done(Error('busy')))).reason, 'clipboard-failed');
});

test('file-menu POST is token-checked by Sidecar; Node reply targets only its originating live context', async () => {
  const routes = new Map();
  registerStudioApis({ api: (route, handler, method) => routes.set(route, method) });
  assert.equal(routes.get('/api/file-menu/action'), 'POST');
  const sent = [];
  let token = 'world-1';
  let live = { id: 'main', url: 'https://localhost/c/' + cid, loaderId: 'first' };
  const opts = {
    msg: { mode: 'list-tools', source: 'tree', requestId: 'file-1-1', conversationId: 'not-trusted' },
    session: { send: async (method, params) => sent.push({ method, params }) }, executionContextId: 9,
    trustedSource: { contextToken: id => id === 9 ? token : null, documentFor: async id => id === 9 ? live : null }, enabled: () => true,
    action: async (_data, host) => {
      assert.equal(host.conversationId, cid);
      assert.equal(await host.stillCurrent(), true);
      assert.equal(typeof host.fallbackWorkspaceUris, 'function');
      return { ok: true, tools: [] };
    },
  };
  await cdp.handleFileMenuBinding(opts);
  assert.equal(sent[0].params.uniqueContextId, token); assert.equal('contextId' in sent[0].params, false); assert.equal(sent[0].method, 'Runtime.evaluate');
  await cdp.handleFileMenuBinding({ ...opts, action: async (_data, host) => {
    live = { ...live, loaderId: 'second' };
    assert.equal(await host.stillCurrent(), false);
    return { ok: false };
  } });
  await cdp.handleFileMenuBinding({ ...opts, executionContextId: 8, action: () => assert.fail('foreign world') });
  await cdp.handleFileMenuBinding({ ...opts, action: async (_data, host) => {
    token = 'world-2';
    assert.equal(await host.stillCurrent(), false);
    return { ok: true };
  } });
  live.loaderId = '';
  await cdp.handleFileMenuBinding({ ...opts, action: () => assert.fail('no document identity') });
  assert.equal(sent.length, 1);
});

test('returning to the same SPA URL does not revive an outstanding file action', async () => {
  const url = 'https://localhost/c/' + cid;
  const events = new Map(), frame = { url, id: 'main', loaderId: 'document' };
  const session = { on: (name, cb) => events.set(name, cb), send: async () => ({ frameTree: { frame } }) };
  const source = cdp.trackBindingSource(session, { type: 'page', url, title: 'Antigravity', webSocketDebuggerUrl: 'fixture' });
  events.get('Runtime.executionContextCreated')({ context: {
    id: 5, uniqueId: 'one-world', auxData: { isDefault: true, frameId: 'main' },
  } });
  const origin = await cdp.captureBindingDocument(session, source, 5);
  assert.equal(await origin.current(), true);
  events.get('Page.navigatedWithinDocument')({ frameId: 'main', url: url + '?tab=notes' });
  events.get('Page.navigatedWithinDocument')({ frameId: 'main', url });
  assert.equal(await origin.current(), false);
  assert.equal(await (await cdp.captureBindingDocument(session, source, 5)).current(), true);
});

test('MCP host fallback workspace roots authorize active workspace when LS CSRF env is absent and stay skipped when LS succeeds', async t => {
  const f = fixture(t);
  let fallbackCalls = 0;
  const opened = [];
  const baseOpts = {
    ...settings,
    conversationId: cid,
    appDataDir: f.dir,
    env: { HOME: f.dir, ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999' }, // no ANTIGRAVITY_CSRF_TOKEN (MCP host shape)
    nativeAction: async args => { opened.push(args); return { ok: true }; },
    fallbackWorkspaceUris: async () => {
      fallbackCalls++;
      return [
        pathToFileURL(f.root).href,
        pathToFileURL(f.filename).href, // file, not a directory -> ignored
        'file:///root/../escape',       // traversal -> ignored
        pathToFileURL(f.sibling).href + '#L1', // fragment -> ignored
        'https://example.test/not-local',
      ];
    },
  };
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'open', uri: f.uri }, baseOpts)).ok, true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].mode, 'open');
  assert.equal(fallbackCalls, 1);
  // Outside sibling path remains strictly blocked even though a #L1 fragment URI was in fallback list
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'open', uri: pathToFileURL(f.outside).href }, baseOpts)).reason, 'path-not-allowed');
  assert.equal(fallbackCalls, 2);

  // When LS RPC succeeds, fallbackWorkspaceUris is never invoked
  let lsFallbackCalls = 0;
  const lsOpts = {
    ...baseOpts,
    env: { HOME: f.dir, ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
    fetchFn: async () => ({ ok: true, json: async () => ({ trajectorySummaries: {
      [cid]: { workspaces: [{ workspaceFolderAbsoluteUri: pathToFileURL(f.root).href }] },
    } }) }),
    fallbackWorkspaceUris: async () => { lsFallbackCalls++; return []; },
  };
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'reveal', uri: f.uri }, lsOpts)).ok, true);
  assert.equal(lsFallbackCalls, 0);
});

test('trusted CDP chat binding allows reveal/open/copy-file outside workspace while keeping open-with, tree, and Sidecar restricted', async t => {
  const f = fixture(t);
  const nativeCalls = [];
  const clipCalls = [];
  const baseOpts = {
    ...settings,
    conversationId: cid,
    appDataDir: f.dir,
    env: { HOME: f.dir, ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
    fetchFn: async () => ({ ok: true, json: async () => ({ trajectorySummaries: {
      [cid]: { workspaces: [{ workspaceFolderAbsoluteUri: pathToFileURL(f.root).href }] },
    } }) }),
    nativeAction: async args => { nativeCalls.push(args); return { ok: true }; },
    clipboard: async (uri) => { clipCalls.push(uri); return { ok: true }; },
    executable: () => true,
    launch: () => assert.fail('open-with outside workspace must not launch'),
  };
  const outsideUri = pathToFileURL(f.outside).href;
  const outsideDirUri = pathToFileURL(f.sibling).href;
  const missingUri = pathToFileURL(path.join(f.sibling, 'does-not-exist.md')).href;

  // Default (Sidecar HTTP): outside paths remain blocked
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'reveal', uri: outsideUri }, baseOpts)).reason, 'path-not-allowed');

  // Trusted CDP binding (allowExternalChatActions: true): chat reveal/open/copy-file succeed outside workspace
  const trustedOpts = { ...baseOpts, allowExternalChatActions: true };
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'reveal', uri: outsideDirUri }, trustedOpts)).ok, true);
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'open', uri: outsideUri }, trustedOpts)).ok, true);
  if (process.platform === 'win32') {
    assert.equal((await performFileMenuAction({ source: 'chat', mode: 'copy-file', uri: outsideUri }, trustedOpts)).ok, true);
    assert.equal(clipCalls.length, 1);
  }
  assert.equal(nativeCalls.length, 2);
  assert.equal(nativeCalls[0].mode, 'reveal');
  assert.equal(nativeCalls[1].mode, 'open');

  // Missing external path reports not-found rather than silently succeeding
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'reveal', uri: missingUri }, trustedOpts)).reason, 'not-found');

  // open-with, list-tools, and tree actions still enforce workspace roots even with allowExternalChatActions
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'list-tools', uri: outsideUri }, trustedOpts)).reason, 'path-not-allowed');
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'open-with', toolId: 'vscode', uri: outsideUri }, trustedOpts)).reason, 'path-not-allowed');
  assert.equal((await performFileMenuAction({ source: 'tree', mode: 'reveal', uri: outsideUri }, trustedOpts)).reason, 'path-not-allowed');

  // Payload cannot self-grant allowExternalChatActions, and omitted source does not qualify
  assert.equal((await performFileMenuAction({ source: 'chat', mode: 'reveal', uri: outsideUri, allowExternalChatActions: true }, baseOpts)).reason, 'path-not-allowed');
  assert.equal((await performFileMenuAction({ mode: 'reveal', uri: outsideUri }, trustedOpts)).reason, 'path-not-allowed');
});

test('plugin route binding allows /customizations/installed for plugin source and blocks chat source there', async () => {
  const baseUrl = 'https://127.0.0.1:8345';
  const pluginUrl = baseUrl + '/customizations/installed';
  const events = new Map();
  let frameUrl = pluginUrl;
  const sent = [];
  const session = {
    on: (name, cb) => events.set(name, cb),
    send: async (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'doc-1', url: frameUrl } } };
      sent.push({ method, params });
      return {};
    },
  };
  const source = cdp.trackBindingSource(session, { type: 'page', url: baseUrl + '/', title: 'Antigravity', webSocketDebuggerUrl: 'fixture' });
  events.get('Runtime.executionContextCreated')({ context: {
    id: 7, uniqueId: 'world-7', auxData: { isDefault: true, frameId: 'main' },
  } });

  let pluginActionCalls = 0;
  await cdp.handleFileMenuBinding({
    msg: { source: 'plugin', mode: 'open-plugin', uri: 'file:///C:/fake', requestId: 'plug-1' },
    session, executionContextId: 7, trustedSource: source, enabled: () => true,
    action: async () => { pluginActionCalls++; return { ok: true }; },
  });
  assert.equal(pluginActionCalls, 1);
  assert.equal(sent.length, 1);

  await cdp.handleFileMenuBinding({
    msg: { source: 'chat', mode: 'reveal', uri: 'file:///C:/fake', requestId: 'chat-1' },
    session, executionContextId: 7, trustedSource: source, enabled: () => true,
    action: () => assert.fail('chat file action must not run on /customizations/installed'),
  });
  assert.equal(sent.length, 1);
});

test('Windows native local-drive and ReparsePoint validation gates every file-menu mode before traversal or launch', async t => {
  const f = fixture(t);
  let validateCalls = 0;
  let toolChecks = 0;
  const opts = {
    ...settings,
    platform: 'win32',
    allowedRoots: [f.root],
    validateWindowsPath: async (uri) => {
      validateCalls++;
      return uri.toLowerCase().includes('/z:/') ? { ok: false, reason: 'invalid-path' } : { ok: true };
    },
    executable: () => { toolChecks++; return true; },
    launch: () => assert.fail('rejected Windows path must never launch'),
    nativeAction: () => assert.fail('rejected Windows path must never dispatch native action'),
    clipboard: () => assert.fail('rejected Windows path must never touch clipboard'),
  };
  const mappedUri = 'file:///Z:/mapped/secret.md';
  for (const mode of ['reveal', 'open', 'copy-file', 'list-tools', 'open-with']) {
    const res = await performFileMenuAction({ source: 'chat', mode, uri: mappedUri, toolId: 'vscode' }, opts);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid-path', `${mode} must fail with invalid-path on mapped drive`);
  }
  assert.equal(validateCalls, 5);
  assert.equal(toolChecks, 0, 'tool discovery must not run after Windows drive/reparse rejection');
});

test('workspace reveal propagates native policy rejection without falling back to explorer.exe', async t => {
  const f = fixture(t);
  const { performEnvironmentActionApi } = await import('../sidecars/studio/server/workspace-inspector.mjs');
  t.mock.method(cdp, 'openLocalFileActionAsync', async () => ({ ok: false, mode: 'reveal', reason: 'invalid-path' }));
  const res = await performEnvironmentActionApi(
    { action: 'reveal', path: f.root },
    { platform: 'win32', allowedDirs: [f.root] }
  );
  assert.equal(res.ok, false);
  assert.equal(res.error, 'invalid_path');
});
