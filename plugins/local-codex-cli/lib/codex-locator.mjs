import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Locate codex executable across PATH, Codex Desktop bundled bins, and MSIX WindowsApps.
 * Returns { path, source } or { path: null, source: null }.
 */
export function findCodexExecutable(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;

  // 0. Explicit override via environment variable
  if (env.CODEX_CLI_PATH && existsSync(env.CODEX_CLI_PATH)) {
    return { path: env.CODEX_CLI_PATH, source: 'env' };
  }

  // 1. Check PATH
  const onPath = findCodexOnPath(platform, env);
  if (onPath) return { path: onPath, source: 'path' };

  if (platform === 'win32') {
    // 2. Codex Desktop bundled binary: %LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe
    const localAppData = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const desktopBinRoot = join(localAppData, 'OpenAI', 'Codex', 'bin');
    const desktopCandidate = findNewestBinaryInSubdirs(desktopBinRoot, 'codex.exe');
    if (desktopCandidate) {
      return { path: desktopCandidate, source: 'codex-desktop' };
    }

    // 3. WindowsApps MSIX fallback: C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const winAppsRoot = join(programFiles, 'WindowsApps');
    const msixCandidate = findNewestMsixBinary(winAppsRoot);
    if (msixCandidate) {
      return { path: msixCandidate, source: 'windowsapps' };
    }
  }

  return { path: null, source: null };
}

function findCodexOnPath(platform, env) {
  if (platform === 'win32') {
    // Keep paths as Unicode strings instead of decoding where.exe's console output.
    const path = env.PATH ?? env.Path ?? '';
    const dirs = path.match(/(?:"[^"]*"|[^;"])+/g) || [];
    const extensions = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';');
    for (const dir of [process.cwd(), ...dirs]) {
      for (const ext of ['', ...extensions]) {
        const candidate = resolve(dir.replace(/^"|"$/g, ''), 'codex' + ext.toLowerCase());
        try {
          if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
        } catch {
          // Skip inaccessible PATH entries.
        }
      }
    }
    return null;
  }

  try {
    const out = execFileSync('which', ['codex'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    return out.split(/\r?\n/).map((s) => s.trim()).find((p) => p && existsSync(p));
  } catch {
    return null;
  }
}

function findNewestBinaryInSubdirs(rootDir, binaryName) {
  try {
    if (!existsSync(rootDir)) return null;
    const entries = readdirSync(rootDir, { withFileTypes: true });
    const hits = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = join(rootDir, entry.name, binaryName);
      if (existsSync(candidate)) {
        const st = statSync(candidate);
        hits.push({ path: candidate, mtimeMs: st.mtimeMs });
      }
    }
    hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return hits[0]?.path || null;
  } catch {
    return null;
  }
}

function findNewestMsixBinary(winAppsRoot) {
  try {
    if (!existsSync(winAppsRoot)) return null;
    const entries = readdirSync(winAppsRoot, { withFileTypes: true });
    const hits = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('OpenAI.Codex_')) continue;
      const candidate = join(winAppsRoot, entry.name, 'app', 'resources', 'codex.exe');
      if (existsSync(candidate)) {
        const st = statSync(candidate);
        hits.push({ path: candidate, mtimeMs: st.mtimeMs });
      }
    }
    hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return hits[0]?.path || null;
  } catch {
    return null;
  }
}

export function getCodexVersion(codexPath) {
  if (!codexPath) return null;
  try {
    return execFileSync(codexPath, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return null;
  }
}

export function getCodexLoginStatus(codexPath) {
  if (!codexPath) return { loggedIn: false, raw: 'Codex CLI not found' };
  try {
    const res = spawnSync(codexPath, ['login', 'status'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      windowsHide: true,
    });
    const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    const loggedIn =
      res.status === 0 &&
      /logged\s+in/i.test(combined) &&
      !/not\s+logged\s+in/i.test(combined);
    return { loggedIn, raw: combined || (loggedIn ? 'Logged in' : 'Not logged in') };
  } catch (err) {
    const msg = String(err?.message || '').trim();
    return { loggedIn: false, raw: msg || 'Not logged in' };
  }
}
