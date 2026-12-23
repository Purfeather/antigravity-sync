import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  PLUGIN_ROOT,
  RULES_DB_DIR,
  buildEnvMap,
  expandWinEnv,
  parseWinapp2Ini,
  readMetadata,
  loadAllRules,
} from '../lib/rules.mjs';
import { parseArgs, scanRules } from '../skills/win-disk-cleaner/scripts/scan.mjs';
import { inspectLocal, validateDownload, updateRules, downloadWinapp2Ini } from '../skills/win-disk-cleaner/scripts/update-rules.mjs';
import { validateCleanTarget, executeCleanup } from '../skills/win-disk-cleaner/scripts/clean.mjs';

const UPDATE_SCRIPT = path.join(PLUGIN_ROOT, 'skills', 'win-disk-cleaner', 'scripts', 'update-rules.mjs');
const SCAN_SCRIPT = path.join(PLUGIN_ROOT, 'skills', 'win-disk-cleaner', 'scripts', 'scan.mjs');

test('expandWinEnv resolves case-insensitive Windows variables and rejects unknown ones', () => {
  const envMap = buildEnvMap({
    USERPROFILE: 'C:\\Users\\Tester',
    LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local',
    HF_HOME: 'H:\\AI\\Cache\\hf',
  });
  assert.equal(expandWinEnv('%LocalAppData%\\Temp\\Foo', envMap), 'C:\\Users\\Tester\\AppData\\Local\\Temp\\Foo');
  assert.equal(expandWinEnv('%hf_home%\\hub', envMap), 'H:\\AI\\Cache\\hf\\hub');
  assert.equal(expandWinEnv('%UNKNOWN_VAR%\\bar', envMap), null);
});

test('parseWinapp2Ini parses sections, DetectFile, FileKey flags, and Warning risk', () => {
  const sample = `
; comment
[Test Safe App *]
LangSecRef=3021
DetectFile=%LocalAppData%\\SafeApp\\app.exe
FileKey1=%LocalAppData%\\SafeApp\\Cache|*.*|RECURSE

[Test Caution App *]
Section=Games
Warning=This clears shader cache and may increase next load time.
DetectFile=%AppData%\\CautionApp
FileKey1=%AppData%\\CautionApp\\Shaders|*.bin;*.tmp|REMOVESELF

[Registry Only App *]
RegKey1=HKCU\\Software\\OnlyReg
`;
  const envMap = buildEnvMap({
    USERPROFILE: 'C:\\Users\\Tester',
    LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local',
    APPDATA: 'C:\\Users\\Tester\\AppData\\Roaming',
  });
  const parsed = parseWinapp2Ini(sample, envMap);
  assert.equal(parsed.length, 2);

  assert.equal(parsed[0].name, 'Test Safe App');
  assert.equal(parsed[0].risk, 'caution');
  assert.equal(parsed[0].detectFiles[0], 'C:\\Users\\Tester\\AppData\\Local\\SafeApp\\app.exe');
  assert.equal(parsed[0].fileKeys[0].recurse, true);
  assert.equal(parsed[0].fileKeys[0].removeSelf, false);

  assert.equal(parsed[1].name, 'Test Caution App');
  assert.equal(parsed[1].risk, 'caution');
  assert.equal(parsed[1].fileKeys[0].removeSelf, true);
  assert.deepEqual(parsed[1].fileKeys[0].patterns, ['*.bin', '*.tmp']);
});

test('bundled rules-db metadata and winapp2.ini load with 4000+ rules', () => {
  const meta = readMetadata(RULES_DB_DIR);
  assert.ok(meta?.winapp2?.lastUpdatedAt, 'lastUpdatedAt must be recorded');
  assert.ok(meta?.winapp2?.lastCheckedAt, 'lastCheckedAt must be recorded');
  assert.ok(meta?.winapp2?.commitSha?.length === 40, 'commitSha must be 40-char git SHA');
  assert.ok(meta.winapp2.entryCount >= 3000, `expected >=3000 Winapp2 sections, got ${meta.winapp2.entryCount}`);

  const all = loadAllRules({ dbDir: RULES_DB_DIR });
  assert.ok(all.length >= 2500, `expected >=2500 file-based rules, got ${all.length}`);
  assert.ok(all.some(r => r.source === 'cn'), 'must include cn-apps rules');
  assert.ok(all.some(r => r.source === 'dev'), 'must include dev-ai rules');
  assert.ok(all.some(r => r.source === 'winapp2'), 'must include winapp2 rules');
});

test('update-rules.mjs --status --json returns valid freshness metadata offline', () => {
  const out = JSON.parse(execFileSync(process.execPath, [UPDATE_SCRIPT, '--status', '--json'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.equal(out.mode, 'status');
  assert.ok(out.status.totalEntries >= 4000);
  assert.ok(out.status.winapp2.lastUpdatedAt);
});

test('scan.mjs --search returns offline matches across custom and Winapp2 tables', () => {
  const out = JSON.parse(execFileSync(process.execPath, [SCAN_SCRIPT, '--search', 'WeChat', '--json'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.equal(out.mode, 'search');
  assert.ok(out.count >= 2);
});

test('validateCleanTarget enforces strict root, .trash, UNC, and H:\\AI top-level guards', () => {
  const env = { WINDIR: 'C:\\Windows', USERPROFILE: 'C:\\Users\\Tester' };
  assert.equal(validateCleanTarget('C:\\', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('H:\\AI', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('H:\\AI\\Cache', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('H:\\AI\\.trash\\old', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('C:\\Windows', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('C:\\Users\\Tester', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('\\\\server\\share\\foo', env, memoryFs()).ok, false);
  assert.equal(validateCleanTarget('relative\\path', env, memoryFs()).ok, false);

  const aiSub = validateCleanTarget('H:\\AI\\Cache\\pip\\wheels', env, memoryFs());
  assert.equal(aiSub.ok, true);
  assert.equal(aiSub.strategy, 'ai-trash');

  const ext = validateCleanTarget('C:\\Users\\Tester\\AppData\\Local\\Temp\\foo', env, memoryFs());
  assert.equal(ext.ok, true);
  assert.equal(ext.strategy, 'recycle-bin');
});


// All filesystem mutations below are Map operations. No real shell or cleanup runs.
function memoryFs() {
  const nodes = new Map();
  const opened = [];
  const moved = [];
  const aliases = new Map();
  let ino = 0;
  const key = p => path.win32.normalize(p).toLowerCase();
  function add(p, type = 'dir', size = 0, dev = 1) {
    const dir = path.win32.dirname(p);
    if (dir !== p && !nodes.has(key(dir))) add(dir);
    const node = { name: path.win32.basename(p), ino: ++ino, size, dev,
      isDirectory: () => type === 'dir', isSymbolicLink: () => type === 'link', isFile: () => type === 'file' };
    nodes.set(key(p), node);
    return node;
  }
  function stat(p) {
    const st = nodes.get(key(p));
    if (!st || st.error) {
      const code = st?.error || 'ENOENT';
      throw Object.assign(Error(code + ' ' + p), { code });
    }
    return st;
  }
  return {
    add, moved, opened, aliases, lstatSync: stat, statSync: stat,
    realpathSync: { native(p) { return aliases.get(p) || p; } },
    mkdirSync(p) { assert.ok(!nodes.has(key(p))); add(p); },
    renameSync(src, dest) {
      const st = stat(src);
      if (st.lock) throw Error(st.lock);
      assert.ok(!nodes.has(key(dest)));
      nodes.set(key(dest), { ...st });
      nodes.delete(key(src));
      moved.push(src);
    },
    opendirSync(dir) {
      opened.push(dir);
      if (stat(dir).deny) throw Error('EACCES');
      const children = [...nodes].filter(([k]) => k !== key(dir) && path.win32.dirname(k) === key(dir));
      let i = 0;
      return { readSync: () => children[i++]?.[1], closeSync() {} };
    },
  };
}

const env = { USERPROFILE: 'C:\\Users\\Tester', WINDIR: 'C:\\Windows' };
const cache = 'H:\\AI\\Cache\\';
const trash = 'H:\\AI\\.trash';
function staged() {
  const io = memoryFs();
  io.add(trash);
  for (const name of ['a', 'b', 'c']) io.add(cache + name, 'file', 8);
  return io;
}
function apply(io, paths = ['a', 'b', 'c'].map(name => cache + name)) {
  return executeCleanup(paths, { env, io, apply: true, recycle: () => assert.fail('unexpected recycle') });
}

test('system roots, Windows children, sensitive trees and aliases are blocked', () => {
  const io = staged();
  for (const p of ['', '/', 'C:', 'C:foo', '/Windows', '\\Windows', '//host/share', '//?/C:/Windows',
    '\\\\.\\C:\\Temp', 'C:\\Windows.', 'C:\\x ', 'C:\\a\\..\\b', 'C:\\x:ads', 'H:/aI/Cache///',
    'H:\\AI\\Apps', 'H:\\AI\\Toolkit', 'H:\\AI\\Projects', 'H:\\AI\\.TrAsH\\abc', 'C:\\foo\\.trash\\a',
    'C:\\Windows\\System32\\drivers', 'C:\\Windows\\SysWOW64\\etc', 'C:\\Windows\\WinSxS\\sub',
    ...['Documents', 'Documents\\WeChat Files', 'Documents\\xwechat_files\\file', 'Documents\\Tencent Files',
      '.codex', '.codex\\sessions\\a', '.codex\\archived_sessions', '.gemini', '.gemini\\antigravity',
      '.gemini\\antigravity\\brain'].map(s => env.USERPROFILE + '\\' + s)]) {
    assert.equal(validateCleanTarget(p, env, io).ok, false, p);
  }
  for (const p of ['C:\\Windows\\Temp\\x', 'C:\\Windows\\SoftwareDistribution\\Download\\x']) {
    assert.ok(validateCleanTarget(p, env, io).ok);
  }
  for (const [p, real] of [['C:\\PROGRA~1', 'C:\\Program Files'], ['H:\\AI\\TRASH~1', trash],
    ['C:\\Users\\Tester\\DOCUME~1', env.USERPROFILE + '\\Documents']]) {
    io.add(p);
    io.aliases.set(p, real);
    assert.equal(validateCleanTarget(p, env, io).ok, false);
    assert.equal(apply(io, [p]).ok, false);
  }
});

test('dry run is non-mutating, returns canonical plan and never follows link item', () => {
  const io = staged();
  io.add(cache + 'link', 'link');
  io.realpathSync.native = p => { assert.notEqual(p, cache + 'link'); return p; };
  const plan = executeCleanup([cache + 'link'], { io, env });
  assert.ok(plan.results[0].isSymlink && plan.results[0].dryRun);
  assert.ok(plan.results[0].destination.startsWith(trash + '\\'));
  assert.deepEqual(io.moved, []);
  assert.ok(apply(io, [cache + 'link']).ok);
  io.add('C:\\data\\junction', 'link');
  assert.match(apply(io, ['C:\\data\\junction']).results[0].reason, /link/);
  io.add('C:\\data\\junction\\child', 'file');
  assert.match(apply(io, ['C:\\data\\junction\\child']).results[0].reason, /parent/);
});

test('whole batch fails before mkdir on missing, inaccessible, overlapping or unsafe items', () => {
  for (const bad of ['missing', 'denied', 'a', 'b', 'linked', 'volume', 'trash', 'collision']) {
    const io = staged();
    let last = cache + bad;
    if (bad === 'denied') io.add(last).error = 'EACCES';
    if (bad === 'linked') io.add(trash, 'link');
    if (bad === 'volume') io.add(trash, 'dir', 0, 2);
    if (bad === 'trash') last = trash;
    if (['volume', 'linked', 'collision'].includes(bad)) last = cache + 'c';
    if (bad === 'collision') {
      const orig = io.lstatSync;
      io.lstatSync = p => p.startsWith(trash + '\\') && p.endsWith('\\a') ? orig(cache + 'a') : orig(p);
    }
    io.mkdirSync = () => assert.fail('mkdir during preflight');
    const res = apply(io, [cache + 'a', cache + 'b', last]);
    assert.ok(res.preflightFailed, bad);
    assert.equal(res.results.length, 3);
    assert.equal(res.failed.length + res.remaining.length, 3);
    assert.deepEqual(io.moved, []);
  }
});

test('EXDEV, lock and permission failures stop the batch and retain remaining paths', () => {
  for (const code of ['EXDEV', 'EACCES', 'EPERM', 'EBUSY']) {
    const io = staged();
    io.lstatSync(cache + 'b').lock = code;
    const res = apply(io);
    assert.ok(res.stoppedEarly && !res.preflightFailed && res.results[0].verifiedSourceAbsent);
    assert.ok(res.results[0].verifiedDestination);
    assert.deepEqual(res.completed, [cache + 'a']);
    assert.deepEqual(res.failed, [cache + 'b']);
    assert.deepEqual(res.remaining, [cache + 'c']);
    assert.deepEqual(io.moved, res.completed);
  }
});

test('post-move verification rejects residual sources and swapped or missing destinations', () => {
  for (const issue of ['source', 'ino', 'size', 'missing', 'denied']) {
    const io = staged();
    const rename = io.renameSync;
    io.renameSync = (s, d) => {
      rename(s, d);
      if (issue === 'source') io.add(s, 'link');
      else if (issue === 'denied') io.add(s).error = 'EACCES';
      else if (issue === 'missing') rename(d, 'H:\\other');
      else io.lstatSync(d)[issue]++;
    };
    assert.deepEqual(apply(io).failed, [cache + 'a']);
  }
});

test('recycle guard precedes VB, dispatches files and directories and reports only source absence', () => {
  for (const type of ['dir', 'file']) {
    const io = memoryFs();
    const target = 'C:\\Example\\item';
    io.add(target, type);
    const run = (_, args, opts) => {
      const ps = args.at(-1);
      assert.match(ps, /if \(-not \[Environment\]::UserInteractive\) \{ throw/);
      assert.ok(ps.indexOf('UserInteractive') < ps.indexOf('Microsoft.VisualBasic'));
      assert.match(ps, type === 'dir' ? /::DeleteDirectory/ : /::DeleteFile/);
      assert.match(ps, /SendToRecycleBin/);
      assert.equal(opts.env.WDC_TARGET, target);
      io.renameSync(target, 'C:\\simulated');
    };
    const res = executeCleanup([target], { apply: true, env, io, run });
    assert.ok(res.ok && res.results[0].recycleRequested && res.results[0].verifiedSourceAbsent);
    assert.equal(res.results[0].verifiedDestination, undefined);
  }
});

const parse = s => parseWinapp2Ini(s, buildEnvMap(env));
const opts = parseArgs(['--min-mb', '0']);
const scan = (io, s, limits) => scanRules(parse(s), opts, io, limits);

test('environment roots, LocalLow, syntax and parse skip counts', () => {
  const map = buildEnvMap(env);
  assert.equal(expandWinEnv('%SystemDrive%', map), 'C:\\');
  assert.equal(expandWinEnv('%LocalLowAppData%\\App', map), env.USERPROFILE + '\\AppData\\LocalLow\\App');
  for (const p of ['%Package\\bad', 'foo\\x', 'C:rel', 'C:\\x\\%oops']) assert.equal(expandWinEnv(p, map), null);
  const stats = {};
  parseWinapp2Ini('[bad]\nFileKey1=%Package\\bad|*\nFileKey2=oops', map, stats);
  assert.deepEqual(stats, { skippedKeys: 2, skippedEntries: 1 });
});

test('FILE and PATH exclusions scope, wildcard components, samples and unsupported syntax', () => {
  const io = memoryFs();
  const root = 'C:\\Foo\\p1';
  for (const file of ['Filters.csv', 'keep.tmp', 'sub\\private.db', '_Instances\\x.txt']) io.add(root + '\\' + file, 'file', 12);
  const rule = '[App]\nFileKey1=C:\\Foo\\*|*|RECURSE\nExcludeKey1=FILE|C:\\Foo\\p?\\|filters.csv\n' +
    'ExcludeKey2=PATH|C:\\Foo\\*\\_Instances\\|*\nExcludeKey3=PATH|C:\\Foo\\*\\|*.db';
  const hit = scan(io, rule).results[0];
  assert.equal(hit.bytes, 12);
  assert.equal(hit.paths[0].matchKind, 'filtered-files');
  assert.deepEqual(hit.paths[0].sampleFiles, [root + '\\keep.tmp']);
  assert.ok(!io.opened.some(p => p.endsWith('_Instances')));
  const bad = scan(io, rule + '\nExcludeKey4=REG|HKCU\\App').results[0];
  assert.ok(bad.unsupportedExclude && !bad.autoCleanable);
});

test('wildcard DetectFile, missing environment, registry status, junction and 64 directory cap', () => {
  const io = memoryFs();
  for (let i = 0; i < 66; i++) io.add('C:\\Foo\\p' + i + '\\f.log', 'file', 9);
  const rule = '\nFileKey1=C:\\Foo\\p*|*.log';
  const out = scan(io, '[App]\nDetectFile=C:\\Foo\\p?\\*.log' + rule);
  assert.equal(out.results[0].files, 64);
  assert.equal(out.results[0].detectStatus, 'matched');
  assert.ok(out.truncated);
  for (const detect of ['C:\\Foo\\z*', '%UNKNOWN%\\foo']) {
    assert.equal(scan(io, '[App]\nDetectFile=' + detect + rule).matchedRules, 0);
  }
  assert.equal(scan(io, '[App]\nDetect=HKCU\\Example' + rule).results[0].detectStatus, 'registry-unverified');
  io.add('C:\\Foo', 'link');
  assert.equal(scan(io, '[App]\nFileKey1=C:\\Foo\\p1|*').matchedRules, 0);
  assert.equal(scan(io, '[App]' + rule).matchedRules, 0);
});

test('unique file totals preserve WER overlap and nonrecursive/recursive per-rule results', () => {
  const io = memoryFs();
  io.add('C:\\Dumps\\a.dmp', 'file', 20 * 1048576);
  io.add('C:\\Dumps\\sub\\b.dmp', 'file', 8);
  const rules = '[WER]\nFileKey1=C:\\Dumps|*dmp*\nFileKey2=C:\\Dumps|*.dmp\n' +
    '[Other]\nFileKey1=C:\\dumps|*dmp*|RECURSE\nFileKey2=C:\\Dumps|*|RECURSE';
  const out = scan(io, rules);
  assert.equal(out.matchedRules, 2);
  assert.equal(out.uniqueTotalBytes, 20 * 1048576 + 8);
  assert.equal(out.totalBytes, 40 * 1048576 + 8);
  assert.deepEqual(out.results.map(r => r.files), [2, 1]);
  assert.equal(scanRules(parse(rules), { ...opts, minMb: 20.000001 }, io).matchedRules, 1);
});

test('entry budget counts nonmatches; depth, read errors, empty and direct file cases', () => {
  const io = memoryFs();
  for (let i = 0; i < 20; i++) io.add('C:\\Foo\\' + i + '.log', 'file', 5);
  io.add('C:\\Foo\\sub\\b.log', 'file', 1);
  const rule = '[App]\nFileKey1=C:\\Foo|*.log|RECURSE';
  assert.equal(scan(io, rule).results[0].paths[0].sampleFiles.length, 10);
  const none = scan(io, rule.replace('*.log', '*.tmp'), { entries: 5, depth: 8 });
  assert.equal(none.visitedEntries, 5);
  assert.ok(none.truncated && !none.matchedRules);
  assert.ok(scan(io, rule, { entries: 50, depth: 0 }).depthTruncated);
  assert.equal(scan(io, '[App]\nFileKey1=C:\\Foo\\0.log|*').results[0].paths[0].matchKind, 'file');
  io.lstatSync('C:\\Foo\\sub').deny = true;
  const out = scan(io, rule);
  assert.ok(out.truncated && out.readErrors === 1);
});

test('CLI validates enums and numbers; search respects risk without touching disk', () => {
  for (const arg of ['--source foo', '--risk any', '--top -1', '--top 1.1', '--top 0', '--min-mb NaN',
    '--min-mb Infinity', '--min-mb -5', '--top', '--search --json']) assert.throws(() => parseArgs(arg.split(' ')));
  const rules = parse('[App]\nFileKey1=C:\\Foo|*\n[App Saved Passwords]\nFileKey1=C:\\Bar|*');
  const out = scanRules(rules, parseArgs(['--search', 'App', '--risk', 'sensitive']), {});
  assert.deepEqual([out.rulesLoaded, out.rulesEvaluated, out.matchedRules], [2, 1, 1]);
  assert.equal(out.matches[0].risk, 'sensitive');
});

test('bundled risk defaults, exact counts, split targets and AMD-only custom detection', () => {
  const meta = readMetadata();
  const rules = loadAllRules({ env });
  const get = id => rules.find(r => r.id === id);
  for (const [file, source] of [['cn-apps.json', 'cn'], ['dev-ai.json', 'dev']]) {
    assert.equal(meta.customTables[file].entryCount, rules.filter(r => r.source === source).length);
  }
  assert.ok(rules.every(r => r.source !== 'winapp2' || r.risk !== 'safe'));
  for (const id of ['winapp2:Tencent QQ', 'winapp2:Google Chrome Saved Usernames & Passwords',
    'winapp2:qutIM Chat History', 'cn-wps-backup', 'dev-maven-local']) assert.equal(get(id).risk, 'sensitive');
  assert.ok(get('dev-jetbrains').notes.includes('LocalHistory'));
  assert.equal(get('dev-conda-pkgs').risk, 'caution');
  assert.ok(!get('cn-wps-cache').fileKeys.some(k => k.dir.endsWith('backup')));
  const io = memoryFs();
  io.add(env.USERPROFILE + '\\AppData\\Local\\AMD\\DxCache\\f', 'file', 1);
  const result = scanRules([get('sys-gpu-shader-cache')], opts, io);
  assert.equal(result.results[0].paths[0].matchKind, 'directory');
});

test('invalid download fails even with enough sections; installed digest and file size match', () => {
  const meta = readMetadata();
  const bytes = fs.readFileSync(path.join(RULES_DB_DIR, 'winapp2.ini'));
  const dl = validateDownload(bytes);
  assert.equal(dl.sha256, meta.winapp2.sha256);
  assert.equal(dl.sections, meta.winapp2.entryCount);
  assert.ok(inspectLocal(meta, RULES_DB_DIR).valid);
  assert.throws(() => validateDownload(Buffer.from('[x]\n;'.repeat(3000) + 'a'.repeat(100001))));
  assert.throws(() => validateDownload(Buffer.from('[x]\nFileKey1=C:\\Example\\LongLongLongLongName|*\n'.repeat(2500))));
});

test('same commit corrupted INI repairs through branch-aware gh fallback only in apply mode', async () => {
  const meta = readMetadata();
  meta.winapp2.branch = 'test/branch';
  const valid = fs.readFileSync(path.join(RULES_DB_DIR, 'winapp2.ini'));
  const files = new Map([['db\\winapp2.ini', Buffer.alloc(valid.length)]]);
  const io = {
    readFileSync: p => files.get(p),
    writeFileSync: (p, bytes) => files.set(p, bytes),
    renameSync: (p, d) => files.set(d, files.get(p)),
  };
  const calls = [];
  let saved;
  const deps = { io, save: m => { saved = m; }, fetcher: async () => { throw Error('timeout'); },
    run: (cmd, args) => {
      assert.equal(cmd, 'gh');
      calls.push(args[1]);
      return args[1].includes('/commits?') ? Buffer.from(JSON.stringify([{ sha: meta.winapp2.commitSha }])) : valid;
    } };
  const check = await updateRules(meta, { mode: 'check', dbDir: 'db' }, deps);
  assert.ok(!check.updated && !check.status.winapp2.integrity.valid);
  assert.match(calls[0], /sha=test%2Fbranch/);
  const out = await updateRules(meta, { mode: 'apply', dbDir: 'db' }, deps);
  assert.ok(out.updated && out.status.winapp2.integrity.valid);
  assert.match(calls.at(-1), /contents\/Winapp2.ini\?ref=/);
  assert.equal(saved.winapp2.sha256, validateDownload(valid).sha256);
  assert.equal((await updateRules(meta, { mode: 'apply', dbDir: 'db' }, deps)).updated, false);
  await assert.rejects(downloadWinapp2Ini('repo', 'sha', 'file', { ...deps, run() { throw Error('gh failed'); } }),
    /timeout.*gh failed/);
});

test('pre-approved batch destination remains stable and cannot be reused or escape trash', () => {
  const io = staged();
  const preview = executeCleanup([cache + 'a'], { io, env });
  const settings = { io, env, apply: true, batchId: preview.batchId };
  const moved = executeCleanup([cache + 'a'], settings);
  assert.ok(moved.ok);
  assert.equal(moved.results[0].destination, preview.results[0].destination);
  assert.ok(executeCleanup([cache + 'b'], settings).preflightFailed);
  assert.throws(() => executeCleanup([cache + 'c'], { ...settings, batchId: '..\\..' }), /batch ID/);
});

test('8.3 aliases preserve exclusions and deduplicate long path hits', () => {
  const io = memoryFs();
  io.add('C:\\TEMPRO~1');
  io.aliases.set('C:\\TEMPRO~1', 'C:\\TempRoot');
  io.add('C:\\TempRoot\\a.log', 'file', 20);
  io.add('C:\\TempRoot\\private\\b.log', 'file', 10);
  io.add('C:\\TempRoot\\keep.csv', 'file', 7);
  const out = scan(io, '[Short]\nFileKey1=C:\\TEMPRO~1|*|RECURSE\n' +
    'ExcludeKey1=FILE|C:\\TEMPRO~1\\|keep.csv\nExcludeKey2=PATH|C:\\TEMPRO~1\\private\\|*\n' +
    '[Long]\nFileKey1=C:\\TempRoot|*.log');
  assert.equal(out.uniqueTotalBytes, 20);
  assert.equal(out.totalBytes, 40);
  assert.equal(out.results[0].paths[0].sampleFiles[0], 'C:\\TempRoot\\a.log');
});
