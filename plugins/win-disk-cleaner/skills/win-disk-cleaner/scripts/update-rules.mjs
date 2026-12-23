#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  RULES_DB_DIR,
  parseWinapp2Ini,
  readMetadata,
  writeMetadataAtomic,
  daysSince,
  formatBytes,
} from '../../../lib/rules.mjs';

function parseArgs(argv) {
  const opts = { mode: 'check', json: false, dbDir: RULES_DB_DIR };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--status') opts.mode = 'status';
    else if (arg === '--check') opts.mode = 'check';
    else if (arg === '--apply') opts.mode = 'apply';
    else if (arg === '--json') opts.json = true;
    else if (arg === '--db-dir' && argv[i + 1]) opts.dbDir = path.resolve(argv[++i]);
    else if (arg === '--help' || arg === '-h') opts.mode = 'help';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function inspectLocal(meta, dbDir, io = fs) {
  try {
    const bytes = io.readFileSync(path.join(dbDir, 'winapp2.ini'));
    const actual = sha256(bytes);
    return { actual, valid: actual === meta.winapp2?.sha256 && bytes.length === meta.winapp2?.sizeBytes };
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { actual: null, valid: false };
  }
}

export function validateDownload(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const sections = (text.match(/^\[.+\]\s*$/gm) || []).length;
  const rules = parseWinapp2Ini(text);
  const keys = rules.reduce((n, r) => n + r.fileKeys.length, 0);
  if (bytes.length < 100000 || sections < 2000 || rules.length < 2000 || keys < 8000) {
    throw new Error('Invalid Winapp2.ini: bytes=' + bytes.length + ', sections=' + sections +
      ', file rules=' + rules.length + ', FileKeys=' + keys);
  }
  return { bytes, sections, sizeBytes: bytes.length, sha256: sha256(bytes) };
}

async function request(url, endpoint, accept, timeout, parse, { fetcher = fetch, run = execFileSync } = {}) {
  const maxBuffer = 16 * 1024 * 1024;
  try {
    const res = await fetcher(url, {
      headers: { 'User-Agent': 'win-disk-cleaner/1.1.0', Accept: accept },
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + res.statusText);
    if (Number(res.headers.get('content-length')) > maxBuffer) throw new Error('Response too large');
    const chunks = [];
    let length = 0;
    for await (const chunk of res.body) {
      length += chunk.length;
      if (length > maxBuffer) throw new Error('Response too large');
      chunks.push(chunk);
    }
    return parse(Buffer.concat(chunks));
  } catch (err) {
    try {
      const raw = run('gh', ['api', endpoint, '-H', 'Accept: ' + accept],
        { timeout, maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
      return parse(raw);
    } catch (fallback) {
      throw new Error('fetch: ' + err.message + ' ' + (err.cause?.message || '') +
        ' | gh: ' + fallback.message + ' ' + (fallback.stderr?.toString().trim() || ''));
    }
  }
}

export function fetchLatestWinapp2Commit(repo, file, branch, deps) {
  const query = new URLSearchParams({ path: file, sha: branch, per_page: '1' });
  const endpoint = 'repos/' + repo + '/commits?' + query;
  return request('https://api.github.com/' + endpoint, endpoint, 'application/vnd.github+json', 15000, bytes => {
    const data = JSON.parse(bytes.toString('utf8'))[0];
    if (!/^[a-f0-9]{40}$/i.test(data?.sha)) throw new Error('Invalid commit SHA');
    return { sha: data.sha, commitDate: data.commit?.committer?.date || data.commit?.author?.date || null,
      message: String(data.commit?.message || '').split('\n')[0] };
  }, deps);
}

export function downloadWinapp2Ini(repo, sha, file, deps) {
  const name = file.split('/').map(encodeURIComponent).join('/');
  const url = 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/' + name;
  const endpoint = 'repos/' + repo + '/contents/' + name + '?ref=' + sha;
  return request(url, endpoint, 'application/vnd.github.raw+json', 30000, validateDownload, deps);
}

function buildStatusSummary(meta, integrity) {
  const w = meta?.winapp2 || {};
  const custom = meta?.customTables || {};
  const customCount = Object.values(custom).reduce((acc, c) => acc + (Number(c?.entryCount) || 0), 0);
  const ageDays = daysSince(w.lastUpdatedAt);
  return {
    winapp2: {
      repo: w.repo || 'MoscaDotTo/Winapp2',
      branch: w.branch || 'master',
      sha256: w.sha256 || null,
      integrity,
      commitSha: w.commitSha || null,
      commitDate: w.commitDate || null,
      lastUpdatedAt: w.lastUpdatedAt || null,
      lastCheckedAt: w.lastCheckedAt || null,
      entryCount: w.entryCount || 0,
      sizeBytes: w.sizeBytes || 0,
      daysSinceUpdate: ageDays,
      stale: ageDays !== null && ageDays >= 30,
    },
    customTables: custom,
    totalEntries: (w.entryCount || 0) + customCount,
  };
}

function printHuman(result) {
  const s = result.status;
  console.log('=== Win Disk Cleaner 规则库状态 ===');
  console.log(`总规则条目: ${s.totalEntries} 条 (Winapp2: ${s.winapp2.entryCount}, 自定义补充表: ${s.totalEntries - s.winapp2.entryCount})`);
  console.log(`Winapp2 上游: https://github.com/${s.winapp2.repo}`);
  console.log(`本地提交:   ${s.winapp2.commitSha ? s.winapp2.commitSha.slice(0, 10) : '(未知)'} (${s.winapp2.commitDate || '未知'})`);
  console.log(`最后更新:   ${s.winapp2.lastUpdatedAt || '从未'} (${s.winapp2.daysSinceUpdate ?? '?'} 天前, ${formatBytes(s.winapp2.sizeBytes)})`);
  console.log(`最后检查:   ${s.winapp2.lastCheckedAt || '从未'}`);
  console.log('本地完整性 ' + (s.winapp2.integrity.valid ? '通过' : '缺失或不匹配，请运行 --apply 修复'));
  console.log('本地 SHA-256 ' + (s.winapp2.integrity.actual || '(缺失)'));
  if (result.remote) {
    console.log(`远端最新:   ${result.remote.sha.slice(0, 10)} (${result.remote.commitDate || '未知'}) — ${result.remote.message}`);
    if (result.updated) {
      console.log('结果:       已更新到最新 Winapp2.ini！');
    } else if (!s.winapp2.integrity.valid) {
      console.log('本地规则库需要修复。');
    } else if (result.updateAvailable) {
      console.log('结果:       发现新版本规则库，可运行 --apply 更新。');
    } else {
      console.log('结果:       当前规则库已是最新版本。');
    }
  } else if (s.winapp2.stale) {
    console.log('提示:       规则库已超过 30 天未更新，建议运行 --check 检查更新。');
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'help') {
    console.log('Usage: node update-rules.mjs [--status | --check | --apply] [--json]');
    return;
  }

  const meta = readMetadata(opts.dbDir) || {
    schemaVersion: 1,
    winapp2: { repo: 'MoscaDotTo/Winapp2', branch: 'master', file: 'Winapp2.ini' },
    customTables: {},
  };

  const integrity = inspectLocal(meta, opts.dbDir);
  if (opts.mode === 'status') {
    const out = { ok: true, mode: 'status', status: buildStatusSummary(meta, integrity) };
    if (opts.json) console.log(JSON.stringify(out, null, 2));
    else printHuman(out);
    return;
  }

  const out = await updateRules(meta, opts);
  if (opts.json) console.log(JSON.stringify(out, null, 2));
  else printHuman(out);
}

export async function updateRules(meta, opts, deps = {}) {
  const { io = fs, save = writeMetadataAtomic } = deps;
  let integrity = inspectLocal(meta, opts.dbDir, io);
  const repo = meta.winapp2?.repo || 'MoscaDotTo/Winapp2';
  const file = meta.winapp2?.file || 'Winapp2.ini';
  const branch = meta.winapp2?.branch || 'master';
  const remote = await fetchLatestWinapp2Commit(repo, file, branch, deps);
  const nowIso = new Date().toISOString();
  const updateAvailable = remote.sha !== meta.winapp2?.commitSha;

  meta.winapp2 = { ...(meta.winapp2 || {}), repo, file, branch, lastCheckedAt: nowIso };
  let updated = false;

  if (opts.mode === 'apply' && (updateAvailable || !integrity.valid)) {
    const dl = await downloadWinapp2Ini(repo, remote.sha, file, deps);
    const iniPath = path.join(opts.dbDir, 'winapp2.ini');
    const tmpPath = `${iniPath}.${process.pid}.${Date.now()}.tmp`;
    io.writeFileSync(tmpPath, dl.bytes, { flag: 'wx' });
    if (sha256(io.readFileSync(tmpPath)) !== dl.sha256) throw new Error('Temporary INI digest mismatch');
    io.renameSync(tmpPath, iniPath);
    meta.winapp2.commitSha = remote.sha;
    meta.winapp2.commitDate = remote.commitDate;
    meta.winapp2.lastUpdatedAt = nowIso;
    meta.winapp2.entryCount = dl.sections;
    meta.winapp2.sizeBytes = dl.sizeBytes;
    meta.winapp2.sha256 = dl.sha256;
    integrity = inspectLocal(meta, opts.dbDir, io);
    if (!integrity.valid) throw new Error('Installed INI digest mismatch');
    updated = true;
  }

  save(meta, opts.dbDir);
  return {
    ok: true,
    mode: opts.mode,
    updateAvailable: updated ? false : updateAvailable,
    updated,
    remote,
    status: buildStatusSummary(meta, integrity),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
