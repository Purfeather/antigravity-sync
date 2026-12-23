#!/usr/bin/env node
import fs from 'node:fs';
import { win32 as path } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES_DB_DIR, loadAllRules, readMetadata, daysSince, formatBytes } from '../../../lib/rules.mjs';

export function parseArgs(argv) {
  const opts = { minMb: 10, top: 40, source: 'all', risk: 'all', search: '', json: false, dbDir: RULES_DB_DIR };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else {
      const v = argv[++i];
      if (!v?.trim() || v.startsWith('--')) throw new Error('Missing value for ' + arg);
      if (arg === '--min-mb' && /^\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v) * 1048576)) opts.minMb = Number(v);
      else if (arg === '--top' && /^\d+$/.test(v) && Number.isSafeInteger(+v) && +v > 0) opts.top = +v;
      else if (arg === '--source' && ['all', 'winapp2', 'cn', 'dev'].includes(v)) opts.source = v;
      else if (arg === '--risk' && ['all', 'safe', 'caution', 'sensitive'].includes(v)) opts.risk = v;
      else if (arg === '--search') opts.search = v;
      else if (arg === '--db-dir') opts.dbDir = path.resolve(v);
      else throw new Error('Invalid argument: ' + arg + ' ' + v);
    }
  }
  return opts;
}

const wildcard = s => /[*?]/.test(s);
const allFiles = patterns => patterns.some(p => p === '*' || p === '*.*');

function glob(pattern) {
  const escaped = pattern.replace(/[.+^$(){}|[\]\\]/g, '\\$&')
    .replace(/\*+/g, '[^\\\\]*').replace(/\?/g, '[^\\\\]');
  return new RegExp('^' + escaped + '$', 'i');
}

function matcher(patterns) {
  if (allFiles(patterns)) return () => true;
  const masks = patterns.map(glob);
  return name => masks.some(re => re.test(name));
}

function exclusions(rule) {
  const list = (rule.excludes || []).map(e => ({
    tree: e.kind === 'PATH', dir: glob(e.dir), all: allFiles(e.patterns), matches: matcher(e.patterns),
  }));
  return (dir, name) => list.some(e => {
    if (name === undefined ? !e.tree || !e.all : !e.matches(name)) return false;
    for (let cur = dir; ; cur = path.dirname(cur)) {
      if (e.dir.test(cur)) return true;
      if (!e.tree || cur === path.dirname(cur)) return false;
    }
  });
}

function counters() {
  return { visitedEntries: 0, readErrors: 0, depthTruncated: false, truncated: false, skippedLinks: 0 };
}

function walker(io, ancestors, stats, limits) {
  function stat(p) {
    try {
      const st = io.lstatSync(p);
      if (!st.isSymbolicLink()) return st;
      stats.skippedLinks++;
      stats.truncated = true;
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
        stats.readErrors++;
        stats.truncated = true;
      }
    }
    return null;
  }
  function safeParent(p) {
    const dir = path.dirname(p);
    if (dir === p) return true;
    if (ancestors.has(dir)) return ancestors.get(dir);
    if (!safeParent(dir)) return false;
    const before = stats.readErrors + stats.skippedLinks;
    const ok = !!stat(dir)?.isDirectory();
    if (before === stats.readErrors + stats.skippedLinks) ancestors.set(dir, ok);
    return ok;
  }
  function* entries(dir) {
    let handle;
    try {
      handle = io.opendirSync(dir);
      for (;;) {
        const entry = handle.readSync();
        if (!entry) return;
        if (stats.visitedEntries >= limits.entries) {
          stats.truncated = true;
          return;
        }
        stats.visitedEntries++;
        if (entry.isSymbolicLink()) {
          stats.skippedLinks++;
          stats.truncated = true;
        } else yield entry;
      }
    } catch {
      stats.readErrors++;
      stats.truncated = true;
    } finally { handle?.closeSync(); }
  }
  function expand(pattern, excluded = () => false, detect = false) {
    if (!wildcard(pattern)) {
      if (excluded(pattern) || !safeParent(pattern)) return [];
      const st = stat(pattern);
      return st ? [{ dir: pattern, st }] : [];
    }
    const pieces = pattern.slice(3).split('\\');
    const start = pieces.findIndex(wildcard);
    const base = path.join(pattern.slice(0, 3), ...pieces.slice(0, start));
    if (excluded(base) || !safeParent(base) || !stat(base)?.isDirectory()) return [];
    let paths = [{ dir: base }];
    for (let i = start; i < pieces.length; i++) {
      const next = [];
      const mask = glob(pieces[i]);
      const last = i === pieces.length - 1;
      function add(dir) {
        if (excluded(dir)) return;
        const st = stat(dir);
        if (st && (st.isDirectory() || (detect && last && st.isFile()))) next.push({ dir, st });
      }
      outer: for (const { dir } of paths) {
        if (!wildcard(pieces[i])) add(path.join(dir, pieces[i]));
        else for (const e of entries(dir)) {
          if (!mask.test(e.name) || (!(detect && last) && !e.isDirectory())) continue;
          if (next.length === 64) { stats.truncated = true; break outer; }
          add(path.join(dir, e.name));
        }
      }
      paths = next;
      if (!paths.length) break;
    }
    return paths;
  }
  function measureTarget(fk, target, excluded, seen, hasExcludes) {
    const { dir, st } = target;
    const match = matcher(fk.patterns);
    const whole = allFiles(fk.patterns) && fk.recurse && !hasExcludes;
    const hit = { path: dir, patterns: fk.patterns, recurse: fk.recurse,
      matchKind: st.isFile() ? 'file' : whole ? 'directory' : 'filtered-files', files: 0, bytes: 0 };
    let canonical;
    try { canonical = io.realpathSync.native(dir); }
    catch { stats.readErrors++; stats.truncated = true; return null; }
    if (excluded(canonical)) return null;
    // TEMP and other environment paths may use 8.3 names even when traversal uses long paths.
    const skip = hasExcludes && canonical.toLowerCase() !== dir.toLowerCase()
      ? (p, name) => excluded(p, name) || excluded(path.join(dir, path.relative(canonical, p)), name)
      : excluded;
    const samples = [];
    function record(full, info) {
      const key = full.toLowerCase();
      if (seen.has(key)) return;
      seen.set(key, info.size);
      hit.files++;
      hit.bytes += info.size;
      if (samples.length < 10) samples.push(full);
    }
    if (st.isFile()) {
      const name = path.basename(canonical);
      if (match(name) && !excluded(path.dirname(canonical), name) &&
          !excluded(path.dirname(dir), path.basename(dir))) record(canonical, st);
    } else if (st.isDirectory()) {
      const stack = [{ dir: canonical, depth: 0 }];
      while (stack.length) {
        if (stats.visitedEntries >= limits.entries) { stats.truncated = true; break; }
        const current = stack.pop();
        for (const e of entries(current.dir)) {
          const full = path.join(current.dir, e.name);
          if (e.isDirectory() && fk.recurse && !skip(full)) {
            if (current.depth >= limits.depth) stats.truncated = stats.depthTruncated = true;
            else stack.push({ dir: full, depth: current.depth + 1 });
          } else if (e.isFile() && !skip(current.dir, e.name) && match(e.name)) {
            const info = stat(full);
            if (info?.isFile()) record(full, info);
          }
        }
      }
    }
    if (!hit.files) return null;
    if (!st.isFile() && stats.truncated) hit.matchKind = 'filtered-files';
    if (hit.matchKind === 'filtered-files') hit.sampleFiles = samples;
    return hit;
  }
  return { expand, measureTarget };
}

function describe(rule) {
  const { id, source, name, category, risk, notes, unsupportedExclude = false } = rule;
  return { id, source, name, category, risk, notes, unsupportedExclude };
}

export function scanRules(rules, opts, io = fs, limits = { entries: 30000, depth: 8 }) {
  const started = Date.now();
  const eligible = rules.filter(r => opts.risk === 'all' || r.risk === opts.risk);
  const summary = { ok: true, readOnly: true, rulesLoaded: rules.length, rulesEvaluated: eligible.length };
  if (opts.search) {
    const q = opts.search.toLowerCase();
    const found = eligible.filter(r => [r.name, r.category, r.notes, ...r.fileKeys.map(k => k.dir)]
      .some(s => s?.toLowerCase().includes(q)));
    const matches = found.slice(0, opts.top).map(r => ({ ...describe(r),
      detectStatus: r.unresolvedDetect ? 'unresolved' : r.registryDetect ? 'registry-unverified' : 'not-checked',
      paths: [...new Set(r.fileKeys.map(k => k.dir))], autoCleanable: false }));
    return { ...summary, mode: 'search', query: opts.search, matchedRules: found.length, count: matches.length, matches };
  }
  const ancestors = new Map();
  const unique = new Map();
  const hits = [];
  const totals = counters();
  const detectCounts = {};
  for (const rule of eligible) {
    const stats = counters();
    const { expand, measureTarget } = walker(io, ancestors, stats, limits);
    const detected = rule.detectFiles.some(p => expand(p, undefined, true).length);
    const detectStatus = detected ? 'matched' : rule.unresolvedDetect ? 'unresolved' :
      rule.registryDetect ? 'registry-unverified' : rule.detectFiles.length ? 'missing' : 'not-required';
    detectCounts[detectStatus] = (detectCounts[detectStatus] || 0) + 1;
    if (!['missing', 'unresolved'].includes(detectStatus)) {
      const seen = new Map();
      const paths = [];
      const excluded = exclusions(rule);
      const restricted = !!(rule.unsupportedExclude || rule.excludes?.length);
      for (const fk of rule.fileKeys) {
        if (stats.visitedEntries >= limits.entries) { stats.truncated = true; break; }
        for (const target of expand(fk.dir, excluded)) {
          const hit = measureTarget(fk, target, excluded, seen, restricted);
          if (hit) paths.push(hit);
        }
      }
      const bytes = paths.reduce((n, p) => n + p.bytes, 0);
      if (seen.size && bytes >= opts.minMb * 1048576) {
        for (const [key, size] of seen) unique.set(key, size);
        hits.push({ ...describe(rule), detectStatus, ...stats, bytes, sizeHuman: formatBytes(bytes), files: seen.size,
          autoCleanable: rule.risk === 'safe' && !restricted && !stats.truncated && detectStatus !== 'registry-unverified' &&
            paths.every(p => p.matchKind !== 'filtered-files'),
          paths: paths.sort((a, b) => b.bytes - a.bytes) });
      }
    }
    for (const key of ['visitedEntries', 'readErrors', 'skippedLinks']) totals[key] += stats[key];
    totals.truncated ||= stats.truncated;
    totals.depthTruncated ||= stats.depthTruncated;
  }
  hits.sort((a, b) => b.bytes - a.bytes);
  let uniqueTotalBytes = 0;
  for (const size of unique.values()) uniqueTotalBytes += size;
  return { ...summary, mode: 'scan', ...totals, detectCounts, matchedRules: hits.length, minMb: opts.minMb,
    uniqueTotalBytes, totalBytes: hits.reduce((n, h) => n + h.bytes, 0), elapsedMs: Date.now() - started,
    results: hits.slice(0, opts.top) };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) return console.log('Usage: node scan.mjs [--min-mb 10] [--top 40] [--source all|winapp2|cn|dev] [--risk all|safe|caution|sensitive] [--search <kw>] [--json]');
  const stats = { skippedEntries: 0, skippedKeys: 0 };
  const rules = loadAllRules({ dbDir: opts.dbDir, source: opts.source, stats });
  const out = scanRules(rules, opts);
  out.parseStats = stats;
  const meta = readMetadata(opts.dbDir)?.winapp2;
  if (meta) out.rulesFreshness = { lastUpdatedAt: meta.lastUpdatedAt, lastCheckedAt: meta.lastCheckedAt,
    daysSinceUpdate: daysSince(meta.lastUpdatedAt), winapp2Entries: meta.entryCount };
  if (opts.json) return console.log(JSON.stringify(out, null, 2));
  console.log('加载 %d 条，评估 %d 条，命中 %d 条。解析跳过 %d 个分段、%d 个键。',
    out.rulesLoaded, out.rulesEvaluated, out.matchedRules, stats.skippedEntries, stats.skippedKeys);
  if (out.mode === 'scan') {
    console.log('去重占用 %s（含仅统计项），耗时 %d ms，访问 %d 项，读取错误 %d，跳过链接 %d%s',
      formatBytes(out.uniqueTotalBytes), out.elapsedMs, out.visitedEntries, out.readErrors, out.skippedLinks,
      out.truncated ? '，结果不完整' : '');
  } else console.log('离线查表，目录不能直接作为清理清单。');
  for (const h of out.results || out.matches) {
    console.log('[%s] %s%s %s%s', h.risk, h.sizeHuman || '', h.truncated ? '+' : '', h.name,
      h.unsupportedExclude ? ' [排除规则不支持，禁止自动清理]' :
        h.detectStatus === 'registry-unverified' ? ' [注册表未验证]' : '');
    for (const p of h.paths.slice(0, 5)) {
      if (typeof p === 'string') console.log('  ', p);
      else console.log('  ', p.path, formatBytes(p.bytes), p.matchKind === 'filtered-files' ?
        '[仅匹配 ' + p.patterns.join(';') + ' 等子文件，切勿整目录删除]' : '[' + p.matchKind + ']');
    }
    if (h.paths.length > 5) console.log('  其余路径见 --json');
    if (h.notes) console.log('  ', h.notes);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
