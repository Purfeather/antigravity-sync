import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { httpRequest } from './http-client.mjs';

const PYPI_URL = 'https://pypi.org/pypi/google-colab-cli/json';

function findBinaryOnPath(binaryBaseName, platform, env) {
  if (platform === 'win32') {
    const pathVal = env.PATH ?? env.Path ?? '';
    const dirs = pathVal.match(/(?:"[^"]*"|[^;"])+/g) || [];
    const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';');
    for (const dir of dirs) {
      const cleanDir = dir.replace(/^"|"$/g, '').trim();
      if (!cleanDir) continue;
      for (const ext of ['', ...exts]) {
        const candidate = resolve(cleanDir, binaryBaseName + ext.toLowerCase());
        try {
          if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
            return candidate;
          }
        } catch {
          // Ignore inaccessible PATH entries
        }
      }
    }
    return null;
  }

  try {
    const out = execFileSync('which', [binaryBaseName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    return out.split(/\r?\n/).map((s) => s.trim()).find((p) => p && existsSync(p)) || null;
  } catch {
    return null;
  }
}

/**
 * Locate google-colab-cli executable across env override, PATH, F:\AIToolKit\bin, and standard uv/pip locations.
 * Returns { path, source } or { path: null, source: null }.
 */
export function findColabExecutable(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const home = options.home || homedir();

  if (env.COLAB_CLI_PATH && statSync(env.COLAB_CLI_PATH, { throwIfNoEntry: false })?.isFile()) {
    return { path: resolve(env.COLAB_CLI_PATH), source: 'env' };
  }

  const onPath = findBinaryOnPath('colab', platform, env);
  if (onPath) {
    return { path: onPath, source: 'path' };
  }

  if (platform === 'win32') {
    const candidates = [
      { path: 'F:\\AIToolKit\\bin\\colab.exe', source: 'aitoolkit' },
      { path: join(home, '.local', 'bin', 'colab.exe'), source: 'uv-local-bin' },
      {
        path: env.UV_TOOL_BIN_DIR?.trim() && join(env.UV_TOOL_BIN_DIR, 'colab.exe'),
        source: 'uv-tool-bin-dir',
      },
      {
        path: join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'uv', 'tools', 'google-colab-cli', 'Scripts', 'colab.exe'),
        source: 'uv-tools',
      },
      {
        path: join(home, '.local', 'pipx', 'venvs', 'google-colab-cli', 'Scripts', 'colab.exe'),
        source: 'pipx',
      },
    ];
    for (const c of candidates) {
      if (c.path && statSync(c.path, { throwIfNoEntry: false })?.isFile()) {
        return c;
      }
    }
  } else {
    const unixCandidates = [
      { path: join(home, '.local', 'bin', 'colab'), source: 'local-bin' },
      { path: '/usr/local/bin/colab', source: 'usr-local' },
    ];
    for (const c of unixCandidates) {
      if (existsSync(c.path)) return c;
    }
  }

  return { path: null, source: null };
}

export function findUvExecutable(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const home = options.home || homedir();

  if (env.UV_PATH && existsSync(env.UV_PATH)) {
    return env.UV_PATH;
  }

  const onPath = findBinaryOnPath('uv', platform, env);
  if (onPath) return onPath;

  const candidates = platform === 'win32'
    ? [
        join(home, '.local', 'bin', 'uv.exe'),
        'F:\\AIToolKit\\bin\\uv.exe',
        join(home, '.cargo', 'bin', 'uv.exe'),
      ]
    : [join(home, '.local', 'bin', 'uv'), '/usr/local/bin/uv'];

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

/**
 * Locate the Python interpreter belonging to the google-colab-cli environment,
 * plus its bundled colab_cli/oauth_config.json (so we never hardcode Google OAuth client config).
 */
export function findColabRuntimeFiles(colabPath, options = {}) {
  const env = options.env || process.env;
  const home = options.home || homedir();
  const isWin = (options.platform || process.platform) === 'win32';
  const pyName = isWin ? 'python.exe' : 'python';

  const venvRoots = [];
  if (env.UV_TOOL_DIR) {
    venvRoots.push(join(env.UV_TOOL_DIR, 'google-colab-cli'));
  }
  if (colabPath) {
    const binDir = dirname(colabPath);
    // e.g. F:\AIToolKit\bin\colab.exe -> F:\AIToolKit\uv-tools\google-colab-cli
    venvRoots.push(join(dirname(binDir), 'uv-tools', 'google-colab-cli'));
    // e.g. ...\google-colab-cli\Scripts\colab.exe -> ...\google-colab-cli
    venvRoots.push(dirname(binDir));
  }
  if (isWin) {
    venvRoots.push('F:\\AIToolKit\\uv-tools\\google-colab-cli');
    venvRoots.push(join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'uv', 'tools', 'google-colab-cli'));
    venvRoots.push(join(home, '.local', 'share', 'uv', 'tools', 'google-colab-cli'));
    venvRoots.push(join(home, '.local', 'pipx', 'venvs', 'google-colab-cli'));
  } else {
    venvRoots.push(join(home, '.local', 'share', 'uv', 'tools', 'google-colab-cli'));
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

/**
 * Run decoupled official CLI upgrade via `uv tool install -U google-colab-cli`.
 * Preserves F:\AIToolKit installation directories when colab.exe is located there.
 */
export function upgradeColabCli({ colabPath = null, env = process.env } = {}) {
  const uvPath = findUvExecutable({ env });
  if (!uvPath) {
    return Promise.resolve({
      ok: false,
      message: '未检测到 uv，请手动运行 `uv tool install -U google-colab-cli` 或 `pip install -U google-colab-cli`。',
    });
  }

  const nextEnv = { ...env };
  const normalized = String(colabPath || '').toLowerCase();
  if (normalized.startsWith('f:\\aitoolkit\\')) {
    nextEnv.UV_TOOL_DIR = nextEnv.UV_TOOL_DIR || 'F:\\AIToolKit\\uv-tools';
    nextEnv.UV_TOOL_BIN_DIR = nextEnv.UV_TOOL_BIN_DIR || 'F:\\AIToolKit\\bin';
  }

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
