import { execFileSync, spawn } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { httpRequest } from './http-client.mjs';

const PYPI_URL = 'https://pypi.org/pypi/google-colab-cli/json';

function isFile(candidate) {
  try {
    return typeof candidate === 'string' && statSync(candidate, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false;
  }
}

function findBinaryOnPath(name, platform, env) {
  const isWin = platform === 'win32';
  const searchPath = env.PATH ?? (isWin ? env.Path : '') ?? '';
  const dirs = isWin ? searchPath.match(/(?:"[^"]*"|[^;"])+/g) || [] : searchPath.split(':');
  const extensions = isWin ? ['', ...(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';')] : [''];
  for (const entry of dirs) {
    const dir = isWin ? entry.replace(/^"|"$/g, '').trim() : entry;
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = resolve(dir, name + ext);
      if (!isFile(candidate)) continue;
      if (!isWin) {
        try { accessSync(candidate, constants.X_OK); } catch { continue; }
      }
      return candidate;
    }
  }
  return null;
}

function readCache(cachePath) {
  try {
    const data = JSON.parse(readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''));
    if (data?.version === 1) return data;
  } catch {
    // A missing or unreadable cache is a normal first lookup.
  }
  return {};
}

// Both locators reserve the same staging file before merging. Renaming it
// publishes the update and releases the reservation in one operation.
function reserveCacheTemp(temp) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      return openSync(temp, 'wx', 0o600);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const stat = statSync(temp, { throwIfNoEntry: false });
      if (!stat) continue;
      if (Date.now() - stat.mtimeMs > 60_000) {
        rmSync(temp, { force: true });
      } else {
        Atomics.wait(wait, 0, 0, 10);
      }
    }
  }
  return null;
}

function updateCache(cachePath, key, path) {
  const temp = cachePath + '.locator-tmp';
  let reserved = false;
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const fd = reserveCacheTemp(temp);
    if (fd === null) return;
    reserved = true;
    try {
      const cache = readCache(cachePath);
      if (cache[key] === path) return;
      const data = { ...cache, version: 1, [key]: path, updatedAt: new Date().toISOString() };
      writeFileSync(fd, JSON.stringify(data, null, 2));
    } finally {
      closeSync(fd);
    }
    renameSync(temp, cachePath);
    reserved = false;
  } catch {
    // A cache write failure must not hide a working executable.
  } finally {
    if (reserved) {
      try { rmSync(temp, { force: true }); } catch {}
    }
  }
}

function standardToolRoots(home, env, isWin) {
  const roots = [];
  if (isWin || env.APPDATA) {
    roots.push([join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'uv', 'tools', 'google-colab-cli'), 'uv-tools']);
  }
  roots.push([join(home, '.local', 'share', 'uv', 'tools', 'google-colab-cli'), 'uv-tools']);
  roots.push([join(home, '.local', 'pipx', 'venvs', 'google-colab-cli'), 'pipx']);
  return roots;
}

function locateExecutable(name, options) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const isWin = platform === 'win32';
  const home = options.home || (isWin ? env.USERPROFILE : env.HOME) || homedir();
  const cachePath = options.cachePath ?? join(home, '.gemini', 'antigravity', 'plugin_data', 'local-colab-cli', 'locator-cache.json');
  const key = name + 'Path';
  const cached = readCache(cachePath)[key];
  const isColab = name === 'colab';
  const file = isWin ? name + '.exe' : name;
  const explicit = isColab ? env.COLAB_CLI_PATH : env.UV_PATH;

  function found(candidate, source) {
    const path = resolve(candidate);
    if (cached !== path && options.persistCache !== false && options.readOnly !== true) {
      updateCache(cachePath, key, path);
    }
    return { path, source };
  }

  if (isFile(explicit)) return found(explicit, 'env');
  const onPath = findBinaryOnPath(name, platform, env);
  if (onPath) return found(onPath, 'path');
  if (isColab && env.UV_TOOL_BIN_DIR) {
    const candidate = join(env.UV_TOOL_BIN_DIR, file);
    if (isFile(candidate)) return found(candidate, 'uv-tool-bin-dir');
  }
  if (typeof cached === 'string' && isAbsolute(cached) && isFile(cached)) return found(cached, 'cache');

  const dirs = [[join(home, '.local', 'bin'), isWin ? 'uv-local-bin' : 'local-bin']];
  if (isColab) {
    for (const [root, source] of standardToolRoots(home, env, isWin)) {
      dirs.push([join(root, isWin ? 'Scripts' : 'bin'), source]);
    }
  } else {
    dirs.push([join(home, '.cargo', 'bin'), 'cargo-bin']);
  }
  if (!isWin) dirs.push(['/usr/local/bin', 'usr-local']);
  for (const [dir, source] of dirs) {
    const candidate = join(dir, file);
    if (isFile(candidate)) return found(candidate, source);
  }
  return { path: null, source: null };
}

export function findColabExecutable(options = {}) {
  return locateExecutable('colab', options);
}

export function findUvExecutable(options = {}) {
  return locateExecutable('uv', options).path;
}

/**
 * Locate the Python interpreter belonging to the google-colab-cli environment,
 * plus its bundled colab_cli/oauth_config.json (so we never hardcode Google OAuth client config).
 */
export function findColabRuntimeFiles(colabPath, options = {}) {
  const env = options.env || process.env;
  const isWin = (options.platform || process.platform) === 'win32';
  const home = options.home || (isWin ? env.USERPROFILE : env.HOME) || homedir();
  const pyName = isWin ? 'python.exe' : 'python';

  const venvRoots = [];
  if (env.UV_TOOL_DIR) {
    venvRoots.push(join(env.UV_TOOL_DIR, 'google-colab-cli'));
  }
  if (colabPath) {
    const binDir = dirname(colabPath);
    venvRoots.push(join(dirname(binDir), 'uv-tools', 'google-colab-cli'));
    venvRoots.push(dirname(binDir));
  }
  for (const [root] of standardToolRoots(home, env, isWin)) {
    venvRoots.push(root);
  }

  let pythonPath = null;
  let oauthConfigPath = null;

  const userOauthOverride = join(home, '.colab-cli-oauth-config.json');
  if (existsSync(userOauthOverride)) {
    oauthConfigPath = userOauthOverride;
  }

  for (const root of venvRoots) {
    if (!root) continue;
    const pyCandidate = isWin
      ? join(root, 'Scripts', pyName)
      : join(root, 'bin', pyName);
    if (!pythonPath && existsSync(pyCandidate)) {
      pythonPath = pyCandidate;
    }
    if (!oauthConfigPath) {
      const cfgWin = join(root, 'Lib', 'site-packages', 'colab_cli', 'oauth_config.json');
      if (existsSync(cfgWin)) {
        oauthConfigPath = cfgWin;
      }
    }
  }

  return { pythonPath, oauthConfigPath };
}

export function loadColabOAuthClientConfig(colabPath, options = {}) {
  const { oauthConfigPath, pythonPath } = findColabRuntimeFiles(colabPath, options);
  if (oauthConfigPath && existsSync(oauthConfigPath)) {
    try {
      const raw = JSON.parse(readFileSync(oauthConfigPath, 'utf8'));
      const cfg = raw.installed || raw.web || raw;
      if (!cfg?.client_id || !cfg?.token_uri) throw new Error();
      return { ...cfg, sourcePath: oauthConfigPath };
    } catch {
      (options.onError || console.warn)('OAuth 配置文件损坏或无法读取，请检查 ' + oauthConfigPath);
      return null;
    }
  }

  // Fallback: ask the colab venv python via importlib.resources
  if (pythonPath && existsSync(pythonPath)) {
    try {
      const out = execFileSync(
        pythonPath,
        [
          '-I', '-c',
          'from importlib import resources; print(resources.files("colab_cli").joinpath("oauth_config.json").read_text(encoding="utf-8"))',
        ],
        { cwd: dirname(pythonPath), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }
      );
      const raw = JSON.parse(out);
      const cfg = raw.installed || raw.web || raw;
      if (cfg?.client_id && cfg?.token_uri) {
        return { ...cfg, sourcePath: 'importlib.resources' };
      }
    } catch {
      // fall through
    }
  }

  return null;
}

export function getColabVersion(colabPath) {
  if (!colabPath) return null;
  try {
    const out = execFileSync(colabPath, ['version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8000,
      windowsHide: true,
    }).trim();
    const m = out.match(/(\d+\.\d+\.\d+(?:[a-zA-Z0-9.-]+)?)/);
    return m ? m[1] : out || null;
  } catch {
    return null;
  }
}

export function compareVersions(a, b) {
  const parse = (v) =>
    String(v || '')
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

export function isStableVersion(v) {
  return /^\d+\.\d+(?:\.\d+)?$/.test(String(v || '').trim());
}

export async function fetchLatestPyPiVersion(options = {}) {
  const reqFn = options.httpRequest || httpRequest;
  const res = await reqFn(PYPI_URL, {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': 'agy-colab-monitor/1.0' },
    timeoutMs: 8000,
  });
  if (!res.ok) {
    throw new Error(`PyPI returned HTTP ${res.status}`);
  }
  const payload = res.json();
  const releases = payload?.releases;
  if (releases && typeof releases === 'object') {
    const stable = Object.entries(releases)
      .filter(([ver, files]) => {
        if (!isStableVersion(ver)) return false;
        if (!Array.isArray(files) || files.length === 0) return false;
        return files.some((f) => f && !f.yanked);
      })
      .map(([ver]) => ver)
      .sort(compareVersions);
    if (stable.length > 0) {
      return stable[stable.length - 1];
    }
  }
  const infoVer = payload?.info?.version;
  return isStableVersion(infoVer) ? infoVer : null;
}

function normalizePathKey(p, isWin) {
  const resolved = resolve(p);
  return isWin ? resolved.toLowerCase() : resolved;
}

function readUvReceiptInstallPaths(receiptPath) {
  try {
    const text = readFileSync(receiptPath, 'utf8');
    const matches = [];
    const re = /install-path\s*=\s*"([^"]+)"/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      matches.push(m[1]);
    }
    return matches;
  } catch {
    return [];
  }
}

function applyUvEnvDefaults(env, { toolsDir, binDir }, isWin) {
  const nextEnv = { ...env };
  const keys = new Set(Object.keys(env).map((key) => (isWin ? key.toUpperCase() : key)));
  if (toolsDir && !keys.has('UV_TOOL_DIR')) nextEnv.UV_TOOL_DIR = toolsDir;
  if (binDir && !keys.has('UV_TOOL_BIN_DIR')) nextEnv.UV_TOOL_BIN_DIR = binDir;
  return nextEnv;
}

export function resolveUpgradePlan(colabPath, options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const isWin = platform === 'win32';
  const home = options.home || (isWin ? env.USERPROFILE : env.HOME) || homedir();

  if (!colabPath) {
    return { ok: true, kind: 'uv-fresh', env: { ...env } };
  }

  const resolvedColab = resolve(colabPath);
  const colabName = basename(resolvedColab);
  if (!/^colab(?:\.exe)?$/i.test(colabName)) {
    return { ok: true, kind: 'uv-default', env: { ...env } };
  }

  const binDir = dirname(resolvedColab);
  const parentDir = dirname(binDir);
  const binBase = basename(binDir).toLowerCase();

  // 1. Direct uv tool venv executable: <toolsDir>/google-colab-cli/(Scripts|bin)/colab(.exe)
  const directReceipt = join(parentDir, 'uv-receipt.toml');
  if ((binBase === 'scripts' || binBase === 'bin') && isFile(directReceipt)) {
    const toolsDir = dirname(parentDir);
    const receiptPaths = readUvReceiptInstallPaths(directReceipt);
    const receiptBinDir = receiptPaths.length > 0 ? dirname(resolve(receiptPaths[0])) : null;
    return {
      ok: true,
      kind: 'uv-tool',
      env: applyUvEnvDefaults(env, { toolsDir, binDir: receiptBinDir }, isWin),
    };
  }

  // 2. Custom toolkit layout: <root>/bin/colab(.exe) with sibling <root>/uv-tools
  if (binBase === 'bin') {
    const siblingToolsDir = join(parentDir, 'uv-tools');
    try {
      if (statSync(siblingToolsDir, { throwIfNoEntry: false })?.isDirectory()) {
        return {
          ok: true,
          kind: 'uv-tool',
          env: applyUvEnvDefaults(env, { toolsDir: siblingToolsDir, binDir }, isWin),
        };
      }
    } catch {
      // Fall through to receipt matching.
    }
  }

  // 3. Standard or configured uv tool roots whose uv-receipt.toml points to this colabPath
  const targetKey = normalizePathKey(resolvedColab, isWin);
  const candidateToolsDirs = [];
  if (env.UV_TOOL_DIR) candidateToolsDirs.push(resolve(env.UV_TOOL_DIR));
  if (isWin || env.APPDATA) {
    candidateToolsDirs.push(join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'uv', 'tools'));
  }
  candidateToolsDirs.push(join(home, '.local', 'share', 'uv', 'tools'));

  for (const toolsDir of candidateToolsDirs) {
    const receiptPath = join(toolsDir, 'google-colab-cli', 'uv-receipt.toml');
    if (!isFile(receiptPath)) continue;
    const installPaths = readUvReceiptInstallPaths(receiptPath);
    if (installPaths.some((p) => normalizePathKey(p, isWin) === targetKey)) {
      return {
        ok: true,
        kind: 'uv-tool',
        env: applyUvEnvDefaults(env, { toolsDir, binDir }, isWin),
      };
    }
  }

  // 4. Detect pipx installation — refuse to scatter a second uv-managed copy
  const pipxMeta = join(parentDir, 'pipx_metadata.json');
  const normLower = resolvedColab.replace(/\\/g, '/').toLowerCase();
  if (isFile(pipxMeta) || normLower.includes('/pipx/venvs/')) {
    return {
      ok: false,
      kind: 'pipx',
      env: { ...env },
      message: `检测到当前 colab 位于 pipx 环境（${resolvedColab}），为避免用 uv 另装重复副本，请在终端执行 \`pipx upgrade google-colab-cli\` 原地升级。`,
    };
  }

  // 5. Existing colabPath is not recognized as uv-managed (e.g., custom venv/conda/pip)
  const siblingPy = join(binDir, isWin ? 'python.exe' : 'python');
  const hintCmd = isFile(siblingPy)
    ? `"${siblingPy}" -m pip install -U google-colab-cli`
    : 'pip install -U google-colab-cli';
  return {
    ok: false,
    kind: 'external',
    env: { ...env },
    message: `检测到当前 colab 不在已识别的 uv tool 目录中（${resolvedColab}），为避免另装一份重复副本，请使用原环境原地升级：\`${hintCmd}\``,
  };
}

export function resolveUpgradeEnv(colabPath, env = process.env, options = {}) {
  return resolveUpgradePlan(colabPath, { ...options, env }).env;
}

export function upgradeColabCli({ colabPath = null, env = process.env, ...options } = {}) {
  const plan = resolveUpgradePlan(colabPath, { ...options, env });
  if (!plan.ok) {
    return Promise.resolve({
      ok: false,
      message: plan.message,
    });
  }

  const uvPath = findUvExecutable({ ...options, env });
  if (!uvPath) {
    return Promise.resolve({
      ok: false,
      message: '未检测到 uv，请手动运行 `uv tool install -U google-colab-cli` 或 `pip install -U google-colab-cli`。',
    });
  }

  const nextEnv = plan.env;

  return new Promise((resolvePromise) => {
    const child = spawn(uvPath, ['tool', 'install', '-U', 'google-colab-cli'], {
      env: nextEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolvePromise({
        ok: false,
        message: '升级超时（>90s），请在终端手动执行 `uv tool install -U google-colab-cli`。',
      });
    }, 90_000);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, message: `调用 uv 失败：${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const output = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
      if (code === 0) {
        const newVer = colabPath ? getColabVersion(colabPath) : null;
        resolvePromise({
          ok: true,
          version: newVer,
          message: newVer
            ? `官方 google-colab-cli 已更新至 v${newVer}`
            : '官方 google-colab-cli 升级完成',
          output,
        });
      } else {
        resolvePromise({
          ok: false,
          message: `升级失败（exit ${code}）：${output.slice(0, 240) || '未知错误'}`,
          output,
        });
      }
    });
  });
}
