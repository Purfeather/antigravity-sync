import { existsSync, opendirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function decodeFileUriToPath(rawUri) {
  if (!rawUri || typeof rawUri !== 'string') return '';
  let s = rawUri.trim();
  if (!s) return '';
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:\/\//i, '');
    try {
      s = decodeURIComponent(s);
    } catch {}
    if (/^\/[a-zA-Z]:/.test(s)) {
      s = s.slice(1);
    }
  }
  s = s.replace(/[\\/]+$/, '');
  if (process.platform === 'win32' && /^[a-zA-Z]:/.test(s)) {
    s = s[0].toUpperCase() + s.slice(1).replace(/\//g, '\\');
  }
  return s;
}

function readGitBranchFast(workspaceDir, fallbackBranch = '') {
  return inspectWorkspaceGitMeta(workspaceDir, { branchName: fallbackBranch }).branch;
}

function normalizeGitRemoteToWebUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s || /[\x00-\x1f\x7f\s"'`<>]/.test(s)) {
    return { url: '', host: '', isGitHub: false };
  }
  let candidate = '';
  const scpMatch = s.match(/^(?:git@|[^@:/\s]+@)([a-zA-Z0-9.-]+):([^/\s].*)$/);
  if (scpMatch) {
    const host = scpMatch[1].toLowerCase();
    const repoPath = scpMatch[2].replace(/\.git$/i, '').replace(/^\/+/, '');
    if (host && repoPath) candidate = `https://${host}/${repoPath}`;
  } else if (/^ssh:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      const host = parsed.hostname.toLowerCase();
      const repoPath = parsed.pathname.replace(/\.git$/i, '').replace(/^\/+/, '');
      if (host && repoPath) candidate = `https://${host}/${repoPath}`;
    } catch {
      return { url: '', host: '', isGitHub: false };
    }
  } else if (/^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { url: '', host: '', isGitHub: false };
      }
      const host = parsed.hostname.toLowerCase();
      const repoPath = parsed.pathname.replace(/\.git$/i, '').replace(/\/+$/, '');
      if (!host || !repoPath || repoPath === '/') return { url: '', host: '', isGitHub: false };
      candidate = `${parsed.protocol}//${parsed.host}${repoPath}`;
    } catch {
      return { url: '', host: '', isGitHub: false };
    }
  } else {
    return { url: '', host: '', isGitHub: false };
  }

  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { url: '', host: '', isGitHub: false };
    const host = u.hostname.toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost') return { url: '', host: '', isGitHub: false };
    const cleanUrl = `${u.protocol}//${u.host}${u.pathname}`.replace(/\/+$/, '');
    return { url: cleanUrl, host, isGitHub: host === 'github.com' };
  } catch {
    return { url: '', host: '', isGitHub: false };
  }
}

function readGitConfigOriginUrl(gitDir, commonDir) {
  const candidates = [];
  if (commonDir) candidates.push(join(commonDir, 'config'));
  if (gitDir && gitDir !== commonDir) candidates.push(join(gitDir, 'config'));
  for (const cfgPath of candidates) {
    try {
      if (!existsSync(cfgPath)) continue;
      const content = readFileSync(cfgPath, 'utf8');
      const lines = content.split(/\r?\n/);
      let inOrigin = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        if (line.startsWith('[')) {
          inOrigin = /^\[remote\s+"origin"\]$/i.test(line);
          continue;
        }
        if (inOrigin) {
          const m = line.match(/^url\s*=\s*(.+)$/i);
          if (m && m[1]) return m[1].trim();
        }
      }
    } catch {}
  }
  return '';
}

function parseGitHeadBranch(gitDir) {
  try {
    const headPath = join(gitDir, 'HEAD');
    if (!existsSync(headPath)) return '';
    const head = readFileSync(headPath, 'utf8').trim();
    const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    if (refMatch) return refMatch[1].trim();
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7);
  } catch {}
  return '';
}

function readGitDirActivityMs(gitDir) {
  let latest = 0;
  for (const rel of ['index', 'HEAD', join('logs', 'HEAD')]) {
    try {
      const p = join(gitDir, rel);
      if (!existsSync(p)) continue;
      const mtime = Number(statSync(p).mtimeMs || 0);
      if (mtime > latest) latest = mtime;
    } catch {}
  }
  return latest;
}

function isPathSameOrInside(rootCanonical, candidateCanonical, win = process.platform === 'win32') {
  if (!rootCanonical || !candidateCanonical) return false;
  const a = win ? rootCanonical.toLowerCase() : rootCanonical;
  const b = win ? candidateCanonical.toLowerCase() : candidateCanonical;
  const rel = relative(a, b);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function getWorktreeBranchTieRank(branch) {
  const b = String(branch || '').trim().toLowerCase();
  if (!b) return -1;
  if (b === 'main' || b === 'master') return 0;
  if (b === 'dev' || b === 'develop') return 1;
  return 2;
}

const MAX_WORKTREE_SCAN_ENTRIES = 64;
const MAX_GIT_POINTER_BYTES = 4096;
const WORKSPACE_GIT_META_CACHE_TTL_MS = 4000;
const workspaceGitMetaDisplayCache = new Map();

function readSmallTextFile(filePath, maxBytes = MAX_GIT_POINTER_BYTES) {
  const st = statSync(filePath);
  if (!st.isFile() || st.size > maxBytes) return '';
  return readFileSync(filePath, 'utf8').trim();
}

function discoverContainerWorktrees(workspaceDir) {
  const found = new Map();
  let commonDir = '';
  let rootReal = '';
  const win = process.platform === 'win32';
  try {
    rootReal = realpathSync.native(resolve(workspaceDir));
  } catch {
    return { worktrees: [], commonDir: '' };
  }

  const registerWorktree = (rawWtPath, rawGitDir, rawCommonDir = '') => {
    if (!rawWtPath || !rawGitDir) return;
    let wtReal = '';
    try {
      wtReal = realpathSync.native(resolve(rawWtPath));
      if (!statSync(wtReal).isDirectory()) return;
    } catch {
      return;
    }
    if (!isPathSameOrInside(rootReal, wtReal, win)) return;
    if (!existsSync(rawGitDir)) return;

    const branch = parseGitHeadBranch(rawGitDir);
    if (!branch) return;

    let resolvedCommon = rawCommonDir;
    if (!resolvedCommon && existsSync(join(rawGitDir, 'commondir'))) {
      try {
        const relCommon = readSmallTextFile(join(rawGitDir, 'commondir'));
        if (relCommon) resolvedCommon = resolve(rawGitDir, relCommon);
      } catch {}
    }
    if (!commonDir && resolvedCommon && existsSync(resolvedCommon)) {
      commonDir = resolvedCommon;
    }

    const key = win ? wtReal.toLowerCase() : wtReal;
    const mtimeMs = readGitDirActivityMs(rawGitDir);
    const relPath = relative(rootReal, wtReal).split(sep).join('/');
    const prev = found.get(key);
    if (!prev || mtimeMs > prev.mtimeMs) {
      found.set(key, {
        name: basename(wtReal),
        branch,
        path: wtReal,
        relPath,
        mtimeMs,
        active: false,
        inferredRecent: false,
      });
    }
  };

  // Source 1: .repo/.git/worktrees/*
  const repoGitDir = join(rootReal, '.repo', '.git');
  const repoWorktreesDir = join(repoGitDir, 'worktrees');
  if (existsSync(repoWorktreesDir)) {
    if (!commonDir && existsSync(repoGitDir)) commonDir = repoGitDir;
    let dir = null;
    try {
      dir = opendirSync(repoWorktreesDir);
      let scanned = 0;
      let ent = null;
      while ((ent = dir.readSync()) !== null) {
        if (++scanned > MAX_WORKTREE_SCAN_ENTRIES) break;
        if (!ent.isDirectory()) continue;
        const wtGitDir = join(repoWorktreesDir, ent.name);
        const gitdirFile = join(wtGitDir, 'gitdir');
        if (!existsSync(gitdirFile)) continue;
        try {
          const ptr = readSmallTextFile(gitdirFile);
          if (!ptr) continue;
          const resolvedGitFile = resolve(wtGitDir, ptr);
          const wtPath = basename(resolvedGitFile).toLowerCase() === '.git' ? dirname(resolvedGitFile) : resolvedGitFile;
          registerWorktree(wtPath, wtGitDir, repoGitDir);
        } catch {}
      }
    } catch {} finally {
      try { dir?.closeSync(); } catch {}
    }
  }

  // Source 2: worktree/*/.git and worktrees/*/.git
  for (const containerName of ['worktree', 'worktrees']) {
    const containerDir = join(rootReal, containerName);
    if (!existsSync(containerDir)) continue;
    let dir = null;
    try {
      dir = opendirSync(containerDir);
      let scanned = 0;
      let ent = null;
      while ((ent = dir.readSync()) !== null) {
        if (++scanned > MAX_WORKTREE_SCAN_ENTRIES) break;
        if (!ent.isDirectory()) continue;
        const wtPath = join(containerDir, ent.name);
        const dotGit = join(wtPath, '.git');
        if (!existsSync(dotGit)) continue;
        try {
          const ptr = readSmallTextFile(dotGit);
          const m = ptr.match(/^gitdir:\s*(.+)$/i);
          if (!m) continue;
          const wtGitDir = resolve(wtPath, m[1].trim());
          if (!/[\\/]worktrees[\\/]/i.test(wtGitDir) && !existsSync(join(wtGitDir, 'commondir'))) continue;
          registerWorktree(wtPath, wtGitDir);
        } catch {}
      }
    } catch {} finally {
      try { dir?.closeSync(); } catch {}
    }
  }

  const list = Array.from(found.values()).sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    const rankDiff = getWorktreeBranchTieRank(b.branch) - getWorktreeBranchTieRank(a.branch);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });

  return { worktrees: list, commonDir };
}

function selectActiveContainerWorktree(worktrees, wsMeta = null) {
  if (!Array.isArray(worktrees) || worktrees.length === 0) return null;
  const promote = (hit, inferredRecent) => {
    hit.active = true;
    hit.inferredRecent = inferredRecent;
    const idx = worktrees.indexOf(hit);
    if (idx > 0) {
      worktrees.splice(idx, 1);
      worktrees.unshift(hit);
    }
    return hit;
  };
  const win = process.platform === 'win32';
  const explicitCwdRaw = String(wsMeta?.cwd || wsMeta?.worktreePath || '').trim();
  if (explicitCwdRaw) {
    try {
      const cwdReal = realpathSync.native(resolve(explicitCwdRaw));
      const cwdNorm = win ? cwdReal.toLowerCase() : cwdReal;
      const matches = worktrees.filter((wt) => {
        const wtNorm = win ? wt.path.toLowerCase() : wt.path;
        if (cwdNorm === wtNorm) return true;
        const prefix = wtNorm.endsWith(sep) ? wtNorm : `${wtNorm}${sep}`;
        return cwdNorm.startsWith(prefix);
      });
      if (matches.length > 0) {
        matches.sort((a, b) => b.path.length - a.path.length);
        return promote(matches[0], false);
      }
    } catch {}
  }

  const fallbackBranch = String(wsMeta?.branchName || '').trim();
  if (fallbackBranch) {
    const branchMatches = worktrees.filter((wt) => wt.branch === fallbackBranch);
    if (branchMatches.length === 1) return promote(branchMatches[0], false);
  }

  return promote(worktrees[0], true);
}

function inspectWorkspaceGitMeta(workspaceDir, wsMeta = null) {
  const fallbackBranch = String(wsMeta?.branchName || '').trim();
  const metaOriginUrl = String(wsMeta?.repository?.gitOriginUrl || '').trim();
  let branch = fallbackBranch;
  let isWorktree = false;
  let inferredRecent = false;
  let worktreePath = '';
  let worktreeName = '';
  let worktrees = [];
  let rawOriginUrl = metaOriginUrl;

  if (workspaceDir && existsSync(workspaceDir)) {
    try {
      let gitDir = join(workspaceDir, '.git');
      let commonDir = '';
      if (existsSync(gitDir)) {
        const st = statSync(gitDir);
        if (st.isFile()) {
          const ptr = readSmallTextFile(gitDir);
          const m = ptr.match(/^gitdir:\s*(.+)$/i);
          if (m) {
            gitDir = resolve(workspaceDir, m[1].trim());
            if (/[\\/]worktrees[\\/]/i.test(gitDir) || existsSync(join(gitDir, 'commondir'))) {
              isWorktree = true;
              try {
                worktreePath = realpathSync.native(resolve(workspaceDir));
              } catch {
                worktreePath = resolve(workspaceDir);
              }
              worktreeName = basename(worktreePath);
            }
          }
        }
        if (isWorktree && existsSync(join(gitDir, 'commondir'))) {
          try {
            const relCommon = readSmallTextFile(join(gitDir, 'commondir'));
            if (relCommon) commonDir = resolve(gitDir, relCommon);
          } catch {}
        }
        if (!commonDir) commonDir = gitDir;

        const parsedBranch = parseGitHeadBranch(gitDir);
        if (parsedBranch) branch = parsedBranch;
        if (!rawOriginUrl) {
          rawOriginUrl = readGitConfigOriginUrl(gitDir, commonDir);
        }
      } else {
        const discovered = discoverContainerWorktrees(workspaceDir);
        if (discovered.worktrees.length > 0) {
          const activeWt = selectActiveContainerWorktree(discovered.worktrees, wsMeta);
          branch = activeWt.branch;
          isWorktree = true;
          inferredRecent = Boolean(activeWt.inferredRecent);
          worktreePath = activeWt.path;
          worktreeName = activeWt.name;
          worktrees = discovered.worktrees;
          if (!rawOriginUrl && discovered.commonDir) {
            rawOriginUrl = readGitConfigOriginUrl(discovered.commonDir, discovered.commonDir);
          }
        }
      }
    } catch {}
  }

  const normalized = normalizeGitRemoteToWebUrl(rawOriginUrl);
  return {
    branch,
    isWorktree,
    inferredRecent,
    worktreePath,
    worktreeName,
    worktrees,
    repoWebUrl: normalized.url,
    repoHost: normalized.host,
    isGitHub: normalized.isGitHub,
  };
}

function getCachedWorkspaceGitMeta(workspaceDir, wsMeta = null) {
  const key = `${String(workspaceDir || '')}\0${String(wsMeta?.cwd || wsMeta?.worktreePath || '')}\0${String(wsMeta?.branchName || '')}\0${String(wsMeta?.repository?.gitOriginUrl || '')}`;
  const now = Date.now();
  const hit = workspaceGitMetaDisplayCache.get(key);
  if (hit && now - hit.at < WORKSPACE_GIT_META_CACHE_TTL_MS) {
    return hit.value;
  }
  const value = inspectWorkspaceGitMeta(workspaceDir, wsMeta);
  workspaceGitMetaDisplayCache.set(key, { at: now, value });
  if (workspaceGitMetaDisplayCache.size > 64) {
    const oldest = workspaceGitMetaDisplayCache.keys().next().value;
    if (oldest !== undefined) workspaceGitMetaDisplayCache.delete(oldest);
  }
  return value;
}

export {
  decodeFileUriToPath,
  normalizeGitRemoteToWebUrl,
  isPathSameOrInside,
  inspectWorkspaceGitMeta,
  getCachedWorkspaceGitMeta,
};
