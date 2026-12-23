#!/usr/bin/env node
import fs from 'node:fs';
import { win32 as path } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const AI_ROOT = 'H:\\AI';
const AI_PROTECTED_TOP = new Set(['projects', 'apps', 'toolkit', 'cache', '.trash']);

function parseArgs(argv) {
  const opts = { apply: false, paths: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--dry-run') opts.apply = false;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--batch-id' && argv[i + 1]) opts.batchId = argv[++i];
    else if (arg === '--path' && argv[i + 1]) opts.paths.push(argv[++i]);
    else if (arg === '--paths-file' && argv[i + 1]) {
      const raw = fs.readFileSync(argv[++i], 'utf8').replace(/^\uFEFF/, '');
      if (raw.trimStart().startsWith('[')) {
        for (const item of JSON.parse(raw)) {
          if (typeof item !== 'string' || !item.trim()) throw new Error('Invalid path in batch');
          opts.paths.push(item);
        }
      } else {
        for (const line of raw.split(/\r?\n/)) {
          if (line.trim()) opts.paths.push(line);
        }
      }
    } else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

const TRASH = path.join(AI_ROOT, '.trash');
const within = (p, root) => p === root || p.startsWith(root + '\\');

function checkPath(raw, env) {
  if (typeof raw !== 'string' || !/^[a-z]:[\\/]/i.test(raw) ||
      /[:*?"<>|\x00-\x1f]/.test(raw.slice(2)) ||
      raw.slice(3).split(/[\\/]/).some(s => /[ .]$/.test(s) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) {
    throw new Error('Expected an unambiguous, fully qualified local drive path');
  }
  const p = path.normalize(raw).replace(/\\+$/, '');
  const key = p.toLowerCase();
  const ai = AI_ROOT.toLowerCase();
  const parts = key.split('\\');
  if (parts.length === 1 || parts.includes('.trash') || key === ai ||
      (within(key, ai) && parts.length === 3 && AI_PROTECTED_TOP.has(parts[2]))) {
    throw new Error('Protected drive, AI root or .trash path');
  }
  const norm = s => path.normalize(s).replace(/\\+$/, '').toLowerCase();
  for (const win of new Set(['c:\\windows', norm(env.WINDIR || 'C:\\Windows')])) {
    if (within(key, win) && !['temp', 'softwaredistribution\\download'].some(s => within(key, win + '\\' + s))) {
      throw new Error('Protected Windows directory');
    }
  }
  const roots = ['C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\Users', 'C:\\ProgramData',
    env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData];
  if (env.USERPROFILE) {
    const user = norm(env.USERPROFILE);
    for (const sub of ['appdata', 'appdata\\local', 'appdata\\roaming', 'desktop', 'documents']) {
      roots.push(path.join(user, sub));
    }
    for (const sub of ['documents\\wechat files', 'documents\\xwechat_files', 'documents\\tencent files',
      '.codex\\sessions', '.codex\\archived_sessions', '.gemini\\antigravity\\brain']) {
      const sensitive = path.join(user, sub);
      if (within(key, sensitive) || within(sensitive, key)) throw new Error('Sensitive data or its ancestor');
    }
  }
  if (roots.filter(Boolean).some(s => norm(s) === key)) throw new Error('Protected system/user root');
  return { path: p, strategy: within(key, ai) ? 'ai-trash' : 'recycle-bin' };
}

function lookup(io, p) {
  try { return io.lstatSync(p, { bigint: true }); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

function parents(p) {
  const dirs = [];
  for (let dir = path.dirname(p); ; dir = path.dirname(dir)) {
    dirs.unshift(dir);
    if (dir === path.dirname(dir)) return dirs;
  }
}

function inspect(raw, env, io, allowMissing = false) {
  const input = checkPath(raw, env);
  for (const dir of parents(input.path)) {
    const st = lookup(io, dir);
    if (!st && allowMissing) return input;
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error('Missing or linked parent: ' + dir);
  }
  const st = lookup(io, input.path);
  if (!st && allowMissing) return input;
  if (!st) throw new Error('Path does not exist');
  const link = st.isSymbolicLink();
  const parent = path.dirname(input.path);
  const name = path.basename(input.path);
  if (link && /~\d/.test(name)) throw new Error('Ambiguous short link name');
  const canonical = link ? path.join(io.realpathSync.native(parent), name) : io.realpathSync.native(input.path);
  const target = checkPath(canonical, env);
  if (target.strategy !== input.strategy) throw new Error('Workspace boundary changed');
  if (link && target.strategy === 'recycle-bin') throw new Error('Recycle Bin refused link; handle the link item explicitly');
  if (!link && !st.isDirectory() && !st.isFile()) throw new Error('Unsupported object type');
  return { ...target, isDirectory: st.isDirectory(), isSymlink: link, st };
}

export function validateCleanTarget(raw, env = process.env, io = fs) {
  try {
    const { path, strategy } = inspect(raw, env, io, true);
    return { ok: true, path, strategy };
  } catch (e) { return { ok: false, reason: e.message }; }
}

function checkStaging(io, source, dest, create = false, freshBatch = true) {
  const volume = io.statSync(path.dirname(source), { bigint: true }).dev;
  for (const dir of parents(dest)) {
    let st = lookup(io, dir);
    if (freshBatch && st && path.dirname(dir) === TRASH) throw new Error('Staging batch already exists');
    if (!st) {
      if (dir === AI_ROOT || dir === 'H:\\') throw new Error('Missing AI root');
      if (!create) break;
      io.mkdirSync(dir);
      st = lookup(io, dir);
    }
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error('Unsafe staging parent: ' + dir);
    if (volume == null || io.statSync(dir, { bigint: true }).dev !== volume) throw new Error('EXDEV: staging volume mismatch');
  }
  if (lookup(io, dest)) throw new Error('Staging destination already exists: ' + dest);
}

function sendToRecycleBin(targetPath, isDirectory, run = execFileSync) {
  const method = isDirectory ? 'DeleteDirectory' : 'DeleteFile';
  const psScript = "$ErrorActionPreference = 'Stop'; " +
    "if (-not [Environment]::UserInteractive) { throw 'Non-interactive session: refusing Recycle Bin call to prevent permanent deletion' }; " +
    "Add-Type -AssemblyName Microsoft.VisualBasic; " +
    "if ((Get-Item -Force -LiteralPath $env:WDC_TARGET).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Link refused' }; " +
    '[Microsoft.VisualBasic.FileIO.FileSystem]::' + method +
    '($env:WDC_TARGET, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)';
  run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    env: { ...process.env, WDC_TARGET: targetPath }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
  });
}

function makeBatchId() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stamp}_${randomUUID()}`;
}

function sameObject(a, b) {
  return b && a.ino === b.ino && a.size === b.size && a.dev === b.dev;
}

export function executeCleanup(rawPaths, { apply = false, env = process.env, io = fs, run = execFileSync, batchId = makeBatchId() } = {}) {
  if (!/^\d{8}-\d{6}_[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(batchId)) {
    throw new Error('Invalid staging batch ID');
  }
  const plans = [];
  const results = rawPaths.map(raw => {
    try {
      const { st, ...item } = inspect(raw, env, io);
      const key = item.path.toLowerCase();
      if (plans.some(p => within(key, p.key) || within(p.key, key))) throw new Error('Duplicate or overlapping targets');
      if (item.strategy === 'ai-trash') {
        item.destination = path.join(TRASH, batchId, path.relative(AI_ROOT, item.path));
        checkStaging(io, item.path, item.destination);
      }
      Object.assign(item, { ok: !apply, dryRun: !apply, status: apply ? 'remaining' : 'preview' });
      plans.push({ item, st, key });
      return item;
    } catch (e) { return { path: raw, ok: false, status: 'failed', reason: e.message }; }
  });
  const preflightFailed = results.some(r => r.status === 'failed');
  if (apply && !preflightFailed) {
    let freshBatch = true;
    for (const { item, st } of plans) {
      try {
        const current = inspect(item.path, env, io);
        if (!sameObject(st, current.st) || current.path !== item.path || current.isSymlink !== item.isSymlink) {
          throw new Error('Source changed after preflight');
        }
        if (item.destination) {
          checkStaging(io, item.path, item.destination, true, freshBatch);
          freshBatch = false;
          io.renameSync(item.path, item.destination);
        } else {
          sendToRecycleBin(item.path, item.isDirectory, run);
          item.recycleRequested = true;
        }
        if (lookup(io, item.path)) throw new Error('Source still exists');
        item.verifiedSourceAbsent = true;
        if (item.destination) {
          if (!sameObject(st, lookup(io, item.destination))) throw new Error('Staged identity mismatch');
          item.verifiedDestination = true;
        }
        item.ok = true;
        item.status = 'completed';
      } catch (e) {
        item.status = 'failed';
        item.reason = e.message;
        break;
      }
    }
  }
  const group = status => results.filter(r => r.status === status).map(r => r.path);
  const failed = group('failed');
  const remaining = group('remaining');
  return {
    ok: !failed.length, apply, batchId, preflightFailed, stoppedEarly: apply && !!failed.length,
    totalRequested: results.length, processed: results.length - remaining.length,
    completed: group('completed'), failed, remaining, results,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.paths.length === 0) {
    console.log('Usage: node clean.mjs --path <absPath> [--path <absPath> ...] [--batch-id <preview-id>] [--dry-run | --apply] [--json]');
    process.exit(opts.help ? 0 : 1);
  }
  const out = executeCleanup(opts.paths, { apply: opts.apply, batchId: opts.batchId });
  console.log(JSON.stringify(out, null, 2));
  if (!out.ok) process.exitCode = 1;
}
