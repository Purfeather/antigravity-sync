import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { syncBuiltinESMExports } from 'node:module';
import vm from 'node:vm';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import {
  buildConnectUrl,
  computeRefreshCycle,
  createRemoteAuthSession,
  exchangeAuthCode,
  fetchAccountLiveMetrics,
  fetchTokenInfo,
  refreshOAuthToken,
  parseAssignmentsPayload,
  parseCcuInfoPayload,
  stripXssiPrefix,
} from '../lib/colab-api.mjs';
import { compareVersions, findColabExecutable, findColabRuntimeFiles, findUvExecutable, isStableVersion,
  loadColabOAuthClientConfig, resolveUpgradeEnv, resolveUpgradePlan, upgradeColabCli } from '../lib/colab-locator.mjs';
import { httpRequest, isBypassedHost, parseProxyString, resolveProxyForUrl } from '../lib/http-client.mjs';
import { createAccountStore, dpapiDecrypt, dpapiEncrypt, normalizeIsoDate, normalizeResetDay,
  readActiveCliKeyringToken, writeActiveCliKeyringToken } from '../lib/token-vault.mjs';
import {
  createMonitorService,
  isAllowedExternalUrl,
  registerMonitorRoutes,
  startStandalone,
} from '../sidecars/monitor/main.mjs';

import { resolveSwitchTarget } from '../skills/local-colab-cli/scripts/colab-status.mjs';

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'agy-colab-monitor-test-'));
  return realpathSync.native ? realpathSync.native(dir) : realpathSync(dir);
}

test('http-client: parseProxyString and isBypassedHost handle Windows proxy formats', () => {
  const p1 = parseProxyString('127.0.0.1:7897', 'https:');
  assert.equal(p1.hostname, '127.0.0.1');
  assert.equal(p1.port, 7897);

  const p2 = parseProxyString('http=127.0.0.1:8080;https=127.0.0.1:8443', 'https:');
  assert.equal(p2.port, 8443);

  assert.equal(parseProxyString('socks5://127.0.0.1:1080', 'https:'), null);
  assert.equal(isBypassedHost('localhost', 'localhost;127.0.0.1;<local>'), true);
  assert.equal(isBypassedHost('intranet', '<local>'), true);
  assert.equal(isBypassedHost('colab.research.google.com', 'localhost;*.corp.local'), false);
});

test('colab-locator: version comparison and stable release filtering', () => {
  assert.equal(compareVersions('0.9.0', '0.8.1'), 1);
  assert.equal(compareVersions('0.8.1', '0.8.1'), 0);
  assert.equal(compareVersions('0.8.1', '0.10.0'), -1);
  assert.equal(isStableVersion('0.8.1'), true);
  assert.equal(isStableVersion('0.9.0rc1'), false);
  assert.equal(isStableVersion('1.0.0.dev1'), false);
});

function locatorFixture(t) {
  const home = makeTempDir();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cachePath = join(home, 'cache', 'locator-cache.json');
  const options = { home, env: { PATH: '' }, cachePath };
  function file(...parts) {
    const path = join(home, ...parts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '', { mode: 0o755 });
    return path;
  }
  return { options, cachePath, file, readCache: () => JSON.parse(readFileSync(cachePath, 'utf8')) };
}

test('locator remembers both PATH hits and reuses them with an empty PATH', (t) => {
  const { options, cachePath, file, readCache } = locatorFixture(t);
  const ext = process.platform === 'win32' ? '.exe' : '';
  const colab = file('my tools', 'colab' + ext);
  const uv = file('my tools', 'uv' + ext);
  options.env.PATH = dirname(colab);
  assert.deepEqual(findColabExecutable(options), { path: colab, source: 'path' });
  assert.equal(readCache().colabPath, colab);
  assert.equal(findUvExecutable(options), uv);
  assert.equal(readCache().version, 1);
  assert.ok(Number.isFinite(Date.parse(readCache().updatedAt)));
  options.env.PATH = '';
  const snapshot = { ...readCache(), updatedAt: '2000-01-01T00:00:00Z', extra: 'keep' };
  writeFileSync(cachePath, JSON.stringify(snapshot));
  assert.deepEqual(findColabExecutable(options), { path: colab, source: 'cache' });
  assert.equal(findUvExecutable(options), uv);
  assert.deepEqual(readCache(), snapshot);
  options.env.COLAB_CLI_PATH = file('custom', 'colab' + ext);
  assert.equal(findColabExecutable(options).source, 'env');
  assert.equal(readCache().uvPath, uv);
  assert.equal(readCache().extra, 'keep');
});

test('independent locator processes merge colab and uv into a new cache', async (t) => {
  const { options, file, readCache } = locatorFixture(t);
  options.env.COLAB_CLI_PATH = file('custom-colab');
  options.env.UV_PATH = file('custom-uv');
  const moduleUrl = new URL('../lib/colab-locator.mjs', import.meta.url);
  const run = promisify(childProcess.execFile);
  await Promise.all(['findColabExecutable', 'findUvExecutable'].map((name) =>
    run(process.execPath, ['--input-type=module', '-e',
      `import { ${name} } from ${JSON.stringify(moduleUrl.href)}; ${name}(JSON.parse(process.argv[1]));`,
      JSON.stringify(options)])));
  assert.equal(readCache().colabPath, options.env.COLAB_CLI_PATH);
  assert.equal(readCache().uvPath, options.env.UV_PATH);
});

test('locator prefers overrides and PATH to UV_TOOL_BIN_DIR, then cache to standard directories', (t) => {
  const { options, file, readCache } = locatorFixture(t);
  options.platform = 'win32';
  file('.local', 'bin', 'colab.exe');
  const preferred = file('uv tools', 'colab.exe');
  const onPath = file('path tools', 'colab.exe');
  const uv = file('path tools', 'uv.exe');
  const env = options.env;
  env.UV_TOOL_BIN_DIR = dirname(preferred);
  env.PATH = dirname(onPath);
  env.COLAB_CLI_PATH = file('override', 'custom-colab');
  env.UV_PATH = file('override', 'custom-uv');
  assert.deepEqual(findColabExecutable(options), { path: env.COLAB_CLI_PATH, source: 'env' });
  assert.equal(findUvExecutable(options), env.UV_PATH);
  delete env.COLAB_CLI_PATH;
  delete env.UV_PATH;
  assert.deepEqual(findColabExecutable(options), { path: onPath, source: 'path' });
  assert.equal(findUvExecutable(options), uv);
  env.PATH = '';
  assert.deepEqual(findColabExecutable(options), { path: preferred, source: 'uv-tool-bin-dir' });
  delete env.UV_TOOL_BIN_DIR;
  assert.deepEqual(findColabExecutable(options), { path: preferred, source: 'cache' });
  assert.equal(readCache().uvPath, uv);
});

test('locator skips deleted files, directories and corrupt cache data', (t) => {
  const { options, cachePath, file, readCache } = locatorFixture(t);
  options.platform = 'win32';
  const colab = file('old', 'colab.exe');
  const uv = file('old', 'uv.exe');
  options.env.PATH = dirname(colab);
  findColabExecutable(options);
  findUvExecutable(options);
  options.env.PATH = '';
  rmSync(colab);
  rmSync(uv);
  mkdirSync(uv);
  const standard = file('.local', 'share', 'uv', 'tools', 'google-colab-cli', 'Scripts', 'colab.exe');
  const cargo = file('.cargo', 'bin', 'uv.exe');
  assert.deepEqual(findColabExecutable(options), { path: standard, source: 'uv-tools' });
  assert.equal(findUvExecutable(options), cargo);
  assert.equal(readCache().colabPath, standard);
  assert.equal(readCache().uvPath, cargo);
  writeFileSync(cachePath, '{');
  assert.equal(findColabExecutable(options).source, 'uv-tools');
  assert.equal(readCache().colabPath, standard);
  options.cachePath = join(cargo, 'unwritable.json');
  assert.equal(findUvExecutable(options), cargo);
});

test('locator read-only options neither create a cache nor change an existing one', (t) => {
  const { options, cachePath, file } = locatorFixture(t);
  options.env.COLAB_CLI_PATH = file('colab');
  options.env.UV_PATH = file('uv');
  for (const flag of [{ persistCache: false }, { readOnly: true }]) {
    assert.equal(findColabExecutable({ ...options, ...flag }).path, options.env.COLAB_CLI_PATH);
    assert.equal(findUvExecutable({ ...options, ...flag }), options.env.UV_PATH);
    assert.equal(existsSync(dirname(cachePath)), false);
  }
  findColabExecutable(options);
  const snapshot = readFileSync(cachePath);
  options.env.COLAB_CLI_PATH = file('another-colab');
  for (const flag of [{ persistCache: false }, { readOnly: true }]) {
    findColabExecutable({ ...options, ...flag });
    findUvExecutable({ ...options, ...flag });
    assert.deepEqual(readFileSync(cachePath), snapshot);
  }
});

test('upgrade infers sibling uv-tools for custom bin layouts and honors each explicit setting', (t) => {
  const { options: { home }, file } = locatorFixture(t);
  const tools = join(home, 'custom root', 'uv-tools');
  const bin = join(home, 'custom root', 'bin');
  const exe = file('custom root', 'bin', 'colab.exe');
  const unix = file('custom root', 'bin', 'colab');
  assert.deepEqual(resolveUpgradeEnv(exe, {}), {});
  mkdirSync(tools);
  for (const colab of [exe, unix]) {
    assert.deepEqual(resolveUpgradeEnv(colab, {}), { UV_TOOL_DIR: tools, UV_TOOL_BIN_DIR: bin });
    for (const overrides of [{ UV_TOOL_DIR: 'tools' }, { UV_TOOL_BIN_DIR: 'bin' },
      { UV_TOOL_DIR: 'tools', UV_TOOL_BIN_DIR: 'bin' }]) {
      const env = Object.freeze({ KEEP: 'yes', ...overrides });
      assert.deepEqual(resolveUpgradeEnv(colab, env), { UV_TOOL_DIR: tools, UV_TOOL_BIN_DIR: bin, ...env });
    }
  }
  if (process.platform === 'win32') {
    assert.deepEqual(resolveUpgradeEnv(exe, { uv_tool_dir: 'custom' }), { uv_tool_dir: 'custom', UV_TOOL_BIN_DIR: bin });
  }
  assert.deepEqual(resolveUpgradeEnv(join(bin, 'unrelated.exe'), {}), {});
  assert.deepEqual(resolveUpgradeEnv(join(home, 'custom root', 'Scripts', 'colab.exe'), {}), {});
});

test('upgrade plan upgrades uv layouts in-place and refuses non-uv installs to prevent duplicates', async (t) => {
  const { options: { home }, file } = locatorFixture(t);
  const isWin = process.platform === 'win32';
  const ext = isWin ? '.exe' : '';

  // Direct uv tool venv with uv-receipt.toml
  const directBin = join(home, 'entry-bin');
  const directTools = join(home, 'alt-uv-tools');
  const directColab = file('alt-uv-tools', 'google-colab-cli', isWin ? 'Scripts' : 'bin', 'colab' + ext);
  const directEntry = join(directBin, 'colab' + ext).replace(/\\/g, '/');
  writeFileSync(
    join(directTools, 'google-colab-cli', 'uv-receipt.toml'),
    `[tool]\nentrypoints = [{ name = "colab", install-path = "${directEntry}" }]\n`
  );
  const directPlan = resolveUpgradePlan(directColab, { home, env: {} });
  assert.equal(directPlan.ok, true);
  assert.equal(directPlan.kind, 'uv-tool');
  assert.equal(directPlan.env.UV_TOOL_DIR, directTools);
  assert.equal(directPlan.env.UV_TOOL_BIN_DIR, directBin);

  // Standard entrypoint matched via uv-receipt.toml under APPDATA/uv/tools
  const stdBinColab = file('.local', 'bin', 'colab' + ext);
  const appData = join(home, 'roaming');
  const receiptFile = file('roaming', 'uv', 'tools', 'google-colab-cli', 'uv-receipt.toml');
  writeFileSync(
    receiptFile,
    `[tool]\nentrypoints = [{ name = "colab", install-path = "${stdBinColab.replace(/\\/g, '/')}" }]\n`
  );
  const receiptPlan = resolveUpgradePlan(stdBinColab, { home, env: { APPDATA: appData } });
  assert.equal(receiptPlan.ok, true);
  assert.equal(receiptPlan.kind, 'uv-tool');
  assert.equal(receiptPlan.env.UV_TOOL_DIR, join(appData, 'uv', 'tools'));
  assert.equal(receiptPlan.env.UV_TOOL_BIN_DIR, dirname(stdBinColab));

  // pipx install is refused cleanly without spawning uv
  const pipxColab = file('.local', 'pipx', 'venvs', 'google-colab-cli', isWin ? 'Scripts' : 'bin', 'colab' + ext);
  file('.local', 'pipx', 'venvs', 'google-colab-cli', 'pipx_metadata.json');
  const pipxRes = await upgradeColabCli({ colabPath: pipxColab, home, env: {} });
  assert.equal(pipxRes.ok, false);
  assert.match(pipxRes.message, /pipx upgrade google-colab-cli/);

  // Unmanaged custom venv is refused cleanly with in-place pip hint
  const venvColab = file('my-venv', isWin ? 'Scripts' : 'bin', 'colab' + ext);
  const venvPy = file('my-venv', isWin ? 'Scripts' : 'bin', 'python' + ext);
  const venvRes = await upgradeColabCli({ colabPath: venvColab, home, env: {} });
  assert.equal(venvRes.ok, false);
  assert.ok(venvRes.message.includes(venvPy));
});

test('runtime files follow UV_TOOL_DIR, the launcher layout and the venv executable', (t) => {
  const { options, file } = locatorFixture(t);
  options.platform = 'win32';
  const colab = file('custom', 'bin', 'colab.exe');
  const python = file('custom', 'uv-tools', 'google-colab-cli', 'Scripts', 'python.exe');
  const oauth = file('custom', 'uv-tools', 'google-colab-cli', 'Lib', 'site-packages', 'colab_cli', 'oauth_config.json');
  for (const launcher of [colab, join(dirname(python), 'colab.exe')]) {
    assert.deepEqual(findColabRuntimeFiles(launcher, options), { pythonPath: python, oauthConfigPath: oauth });
  }
  options.env.UV_TOOL_DIR = join(options.home, 'explicit');
  const override = file('explicit', 'google-colab-cli', 'Scripts', 'python.exe');
  assert.equal(findColabRuntimeFiles(colab, options).pythonPath, override);
});

test('PowerShell and Node share the default cache across PATH changes',
  { skip: process.platform !== 'win32' }, (t) => {
    const { options: { home }, file } = locatorFixture(t);
    const env = { ...process.env, USERPROFILE: home, APPDATA: join(home, 'roaming'),
      COLAB_CLI_PATH: '', UV_TOOL_BIN_DIR: '', UV_PATH: file('custom', 'uv.exe') };
    // Windows environment variable names are case-insensitive in the child.
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    const colab = file('some tools', 'colab.exe');
    env.PATH = dirname(colab);
    const cachePath = join(home, '.gemini', 'antigravity', 'plugin_data', 'local-colab-cli', 'locator-cache.json');
    const shell = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = fileURLToPath(new URL('../skills/local-colab-cli/scripts/find-colab.ps1', import.meta.url));
    const run = () => execFileSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { env, encoding: 'utf8' }).trim();
    assert.equal(findUvExecutable({ env }), env.UV_PATH);
    assert.equal(run(), colab);
    env.PATH = '';
    assert.deepEqual(findColabExecutable({ env }), { path: colab, source: 'cache' });
    const snapshot = readFileSync(cachePath);
    assert.equal(run(), colab);
    assert.deepEqual(readFileSync(cachePath), snapshot);
    env.UV_TOOL_BIN_DIR = dirname(file('custom', 'colab.exe'));
    assert.equal(run(), join(env.UV_TOOL_BIN_DIR, 'colab.exe'));
    const cache = JSON.parse(readFileSync(cachePath));
    assert.equal(cache.colabPath, join(env.UV_TOOL_BIN_DIR, 'colab.exe'));
    assert.equal(cache.uvPath, env.UV_PATH);
  });

test('colab-api: XSSI stripping, CCU & assignment parsing, connect URL', () => {
  assert.equal(stripXssiPrefix(")]}'\n{\"ok\":true}"), '{"ok":true}');

  const ccu = parseCcuInfoPayload(
    ")]}'\n{\"currentBalance\":198.45,\"consumptionRateHourly\":5.37,\"assignmentsCount\":1}"
  );
  assert.deepEqual(ccu, {
    balance: 198.45,
    burnRateHourly: 5.37,
    assignmentsCount: 1,
  });

  const assignments = parseAssignmentsPayload(
    ")]}'\n{\"assignments\":[{\"endpoint\":\"m-s-abc123\",\"accelerator\":\"A100\",\"variant\":1,\"machineShape\":1}]}"
  );
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].accelerator, 'A100');
  assert.equal(assignments[0].variant, 'GPU');
  assert.equal(assignments[0].machineShape, 'High-RAM');
  assert.match(assignments[0].connectUrl, /^https:\/\/colab\.research\.google\.com\/notebooks\/empty\.ipynb\?dbu=/);

  const url = buildConnectUrl('m-s-xyz');
  assert.ok(url.includes('#datalabBackendUrl=https://colab.research.google.com/tun/m/m-s-xyz'));
});

test('colab-api: computeRefreshCycle handles upcoming day, passed day, and Feb month-end clamp', () => {
  // Dec 7 -> resetDay 24 => Dec 24 (17 days)
  const c1 = computeRefreshCycle({
    resetDay: 24,
    subscriptionEnd: '2027-11-24',
    nowMs: new Date(2026, 11, 7, 10, 0, 0).getTime(),
  });
  assert.equal(c1.configured, true);
  assert.equal(c1.nextResetDate, '2026-12-24');
  assert.equal(c1.daysUntilReset, 17);
  assert.equal(c1.unitExpiryDaysNote, 90);
  assert.ok(c1.daysUntilSubEnd > 300);

  // Feb 10, 2027 -> resetDay 31 clamps to Feb 28, 2027
  const c2 = computeRefreshCycle({
    resetDay: 31,
    nowMs: new Date(2027, 1, 10, 12, 0, 0).getTime(),
  });
  assert.equal(c2.nextResetDate, '2027-02-28');

  // Unconfigured
  const c3 = computeRefreshCycle({ resetDay: null });
  assert.equal(c3.configured, false);
  assert.equal(c3.nextResetDate, null);
});

test('colab-api: createRemoteAuthSession builds PKCE Google OAuth URL', () => {
  const sess = createRemoteAuthSession({
    client_id: 'test-client-id.apps.googleusercontent.com',
    auth_uri: 'https://accounts.google.com/o/oauth2/auth',
  });
  assert.ok(sess.sessionId);
  assert.ok(sess.codeVerifier.length >= 43);
  const u = new URL(sess.authUrl);
  assert.equal(u.searchParams.get('client_id'), 'test-client-id.apps.googleusercontent.com');
  assert.equal(u.searchParams.get('token_usage'), 'remote');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
});

test('token-vault: account CRUD, encrypted token storage, refill detection, and sessions swap', () => {
  const tmp = makeTempDir();
  const fakeColabCfg = join(tmp, 'colab-cfg');
  try {
    const store = createAccountStore({
      dataDir: join(tmp, 'plugin-data'),
      colabConfigDir: fakeColabCfg,
      encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'),
      decrypt: (b) => Buffer.from(b, 'base64').toString('utf8'),
    });

    const r1 = store.upsertAccount({
      email: 'Main@Example.com',
      alias: '主号',
      resetDay: 24,
      monthlyQuotaCu: 200,
      tokenObj: { token: 't1', refresh_token: 'r1' },
      setActive: true,
    });
    assert.equal(r1.account.email, 'main@example.com');
    assert.equal(r1.activeAccountId, r1.account.id);

    // Ensure accounts.json does NOT contain secret tokens
    const rawMeta = readFileSync(store.accountsFile, 'utf8');
    assert.equal(rawMeta.includes('r1'), false);
    assert.deepEqual(store.getToken(r1.account.id), { token: 't1', refresh_token: 'r1' });

    // Refill detection (+150 CU jump)
    store.recordBalanceObservation(r1.account.id, 40);
    const obs = store.recordBalanceObservation(r1.account.id, 200);
    assert.equal(obs.refillDetected, true);
    assert.ok(obs.lastRefillDetectedAt);

    // Second account & sessions.json swap
    const r2 = store.upsertAccount({
      email: 'alt@example.com',
      alias: '副号',
      resetDay: 10,
      tokenObj: { token: 't2', refresh_token: 'r2' },
      setActive: false,
    });
    store.swapCliSessionsFile(null, r1.account.id);
    mkdirSync(fakeColabCfg, { recursive: true });
    const liveSess = join(fakeColabCfg, 'sessions.json');
    writeFileSync(liveSess, JSON.stringify({ s1: { name: 's1' } }), 'utf8');
    store.swapCliSessionsFile(r1.account.id, r2.account.id);
    assert.equal(readFileSync(liveSess, 'utf8'), '{}');
    store.swapCliSessionsFile(r2.account.id, r1.account.id);
    assert.ok(readFileSync(liveSess, 'utf8').includes('s1'));

    assert.equal(normalizeResetDay(24), 24);
    assert.equal(normalizeResetDay(99), null);
    assert.equal(normalizeIsoDate('2027-11-24'), '2027-11-24');
    assert.equal(normalizeIsoDate('not-a-date'), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('monitor service: dual-account totals, switch warning on active VM, stop confirmation, and routes', async () => {
  const tmp = makeTempDir();
  try {
    const store = createAccountStore({
      dataDir: join(tmp, 'plugin-data'),
      colabConfigDir: join(tmp, 'colab-cfg'),
      encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'),
      decrypt: (b) => Buffer.from(b, 'base64').toString('utf8'),
    });

    const a1 = store.upsertAccount({
      email: 'one@example.com',
      alias: '主号',
      resetDay: 24,
      monthlyQuotaCu: 200,
      tokenObj: { token: 'tok1', refresh_token: 'ref1' },
      setActive: true,
    }).account;
    const a2 = store.upsertAccount({
      email: 'two@example.com',
      alias: '副号',
      resetDay: 12,
      monthlyQuotaCu: 200,
      tokenObj: { token: 'tok2', refresh_token: 'ref2' },
      setActive: false,
    }).account;

    let writtenKeyringToken = null;
    let stoppedEndpoints = [];

    const service = createMonitorService({
      store,
      findColabExecutable: () => ({ path: join(tmp, 'bin', 'colab.exe'), source: 'path' }),
      findUvExecutable: () => join(tmp, 'bin', 'uv.exe'),
      getColabVersion: () => '0.8.1',
      loadColabOAuthClientConfig: () => ({ client_id: 'cid', token_uri: 'https://oauth2.googleapis.com/token' }),
      fetchLatestPyPiVersion: async () => '0.8.2',
      readActiveCliKeyringToken: () => ({ token: 'tok1', refresh_token: 'ref1' }),
      writeActiveCliKeyringToken: (_p, tok) => {
        writtenKeyringToken = tok;
        return { ok: true, method: 'keyring' };
      },
      fetchAccountLiveMetrics: async (tok) => {
        if (tok.refresh_token === 'ref1') {
          return {
            balance: 180.5,
            burnRateHourly: 5.5,
            assignmentsCount: 1,
            estimatedHoursLeft: 32.8,
            assignments: [
              {
                endpoint: 'm-s-a100',
                accelerator: 'A100',
                variant: 'GPU',
                machineShape: 'High-RAM',
                connectUrl: buildConnectUrl('m-s-a100'),
              },
            ],
            updatedToken: null,
          };
        }
        return {
          balance: 200,
          burnRateHourly: 0,
          assignmentsCount: 0,
          estimatedHoursLeft: null,
          assignments: [],
          updatedToken: null,
        };
      },
      stopAssignment: async (_tok, _cfg, ep) => {
        stoppedEndpoints.push(ep);
        return { ok: true, endpoint: ep, updatedToken: null };
      },
      now: () => new Date(2026, 11, 7, 12, 0, 0).getTime(),
    });

    const st = await service.getStatus({ force: true });
    assert.equal(st.ok, true);
    assert.equal(st.cli.updateAvailable, true);
    assert.equal(st.summary.accountCount, 2);
    assert.equal(st.summary.totalBalance, 380.5);
    assert.equal(st.summary.totalMonthlyQuota, 400);
    assert.equal(st.summary.totalActiveAssignments, 1);
    assert.equal(st.summary.soonestReset.accountAlias, '副号');
    assert.equal(st.workState.state, 'working');

    // Switch blocked when old account has active GPU unless confirmIfActive: true
    const warnSwitch = await service.switchActiveAccount({ accountId: a2.id, confirmIfActive: false });
    assert.equal(warnSwitch.ok, false);
    assert.equal(warnSwitch.outcome, 'activeSessionsWarning');

    const okSwitch = await service.switchActiveAccount({ accountId: a2.id, confirmIfActive: true });
    assert.equal(okSwitch.ok, true);
    assert.equal(writtenKeyringToken.refresh_token, 'ref2');

    // Stop requires explicit confirm
    const blockedStop = await service.stopSession({ accountId: a1.id, endpoint: 'm-s-a100', confirm: false });
    assert.equal(blockedStop.ok, false);
    assert.equal(blockedStop.outcome, 'confirmationRequired');

    const okStop = await service.stopSession({ accountId: a1.id, endpoint: 'm-s-a100', confirm: true });
    assert.equal(okStop.ok, true);
    assert.deepEqual(stoppedEndpoints, ['m-s-a100']);

    // External URL allowlist check
    assert.equal(isAllowedExternalUrl('https://accounts.google.com/o/oauth2/auth'), true);
    assert.equal(isAllowedExternalUrl('https://colab.research.google.com/signup'), true);
    assert.equal(isAllowedExternalUrl('https://evil.example.com/phish'), false);
    assert.equal(isAllowedExternalUrl('file:///example/program'), false);

    // Route registration smoke test
    const routes = [];
    const fakeApp = {
      page: (p) => routes.push(`PAGE ${p}`),
      api: (p, _fn, m) => routes.push(`${m} ${p}`),
    };
    registerMonitorRoutes(fakeApp, class {}, service);
    assert.ok(routes.includes('PAGE /'));
    assert.ok(routes.includes('GET /api/status'));
    assert.ok(routes.includes('POST /api/accounts/switch'));
    assert.ok(routes.includes('POST /api/sessions/stop'));
    assert.ok(routes.includes('POST /api/cli/upgrade'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

const idle = { balance: 50, burnRateHourly: 0, assignmentsCount: 0, assignments: [] };

function monitorFixture(t, overrides = {}) {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const colabConfigDir = join(dir, 'cli');
  const store = createAccountStore({
    dataDir: join(dir, 'data'), colabConfigDir,
    encrypt: (s) => Buffer.from(s).toString('base64'),
    decrypt: (s) => Buffer.from(s, 'base64').toString(),
  });
  const token = (key) => ({ token: key, refresh_token: 'r-' + key, client_id: 'client' });
  const add = (key, fields = {}) => store.upsertAccount({
    email: key + '@example.test', tokenObj: token(key), ...fields,
  }).account;
  let keyring = null;
  const deps = {
    store,
    findColabExecutable: () => ({ path: 'test-cli' }),
    findUvExecutable: () => null,
    getColabVersion: () => '1.0',
    loadColabOAuthClientConfig: () => ({ client_id: 'client' }),
    readActiveCliKeyringToken: () => keyring,
    writeActiveCliKeyringToken: (_path, value) => { keyring = value; return { ok: true }; },
    fetchLatestPyPiVersion: async () => '1.0',
    fetchAccountLiveMetrics: async () => idle,
    exchangeAuthCode: async () => token('bound'),
    fetchTokenInfo: async () => ({ email: 'bound@example.test' }),
    ...overrides,
  };
  const service = createMonitorService(deps);
  const bind = (options) => service.completeAuthFlow({
    sessionId: service.startAuthFlow().sessionId, code: 'test-code', ...options,
  });
  return { dir, colabConfigDir, store, service, deps, token, add, bind };
}

test('stop requires explicit booleans, an exclusive target, and a complete enumeration', async (t) => {
  let live = idle;
  let queries = 0;
  const stopped = [];
  const f = monitorFixture(t, {
    fetchAccountLiveMetrics: async () => { queries++; return live; },
    stopAssignment: async (_t, _c, ep) => { stopped.push(ep); return { ok: true }; },
  });
  const accountId = f.add('a').id;
  const stop = (args) => f.service.stopSession({ accountId, confirm: true, ...args });
  for (const bad of [
    { confirm: 'true', endpoint: 'ep' }, { stopAll: 'false' }, { stopAll: 1 },
    { stopAll: null }, { stopAll: true, endpoint: 'ep' }, { stopAll: false, endpoint: 'ep' },
    { stopAll: true, endpoint: null }, { endpoint: ' ' }, { endpoint: 1 }, {},
  ]) assert.equal((await stop(bad)).ok, false);
  assert.equal(queries, 0);
  assert.deepEqual(stopped, []);
  for (live of [
    { ...idle, assignmentsError: 'HTTP 503' },
    { ...idle, assignmentsCount: 2, assignments: [{ endpoint: 'ep' }] },
  ]) assert.equal((await stop({ stopAll: true })).ok, false);
  assert.deepEqual(stopped, []);
  assert.equal((await stop({ endpoint: 'one' })).ok, true);
  live = { ...idle, assignmentsCount: 2, assignments: [{ endpoint: 'two' }, { endpoint: 'three' }] };
  assert.equal((await stop({ stopAll: true })).stoppedCount, 2);
  assert.deepEqual(stopped, ['one', 'two', 'three']);
});

test('failed keyring sync keeps metadata, vault and live sessions consistent for bind, switch and remove', async (t) => {
  const f = monitorFixture(t, { writeActiveCliKeyringToken: () => ({ ok: false, error: '读回失败' }) });
  mkdirSync(f.colabConfigDir);
  const sessions = join(f.colabConfigDir, 'sessions.json');
  writeFileSync(sessions, '{"original":true}');
  assert.equal((await f.bind()).ok, false);
  assert.equal(f.store.listAccounts().activeAccountId, null);
  assert.equal(existsSync(f.store.vaultFile), false);
  const a = f.add('a');
  const b = f.add('b');
  const snapshot = () => [f.store.accountsFile, f.store.vaultFile, sessions].map((p) => readFileSync(p, 'utf8'));
  const before = snapshot();
  assert.equal((await f.bind()).ok, false);
  assert.equal((await f.service.switchActiveAccount({ accountId: b.id, confirmIfActive: true })).ok, false);
  assert.equal(f.service.removeAccount({ accountId: a.id, confirm: true }).ok, false);
  assert.deepEqual(snapshot(), before);
  assert.equal(readFileSync(sessions, 'utf8'), '{"original":true}');
  assert.equal(existsSync(join(f.colabConfigDir, 'token.json')), false);
});

test('metadata commit failure restores the old keyring and sessions', async (t) => {
  const f = monitorFixture(t);
  const a = f.add('a'), b = f.add('b');
  const before = f.token('a');
  f.deps.writeActiveCliKeyringToken(null, before);
  mkdirSync(f.colabConfigDir);
  const sessions = join(f.colabConfigDir, 'sessions.json');
  writeFileSync(sessions, '{"a":true}');
  f.store.setActiveAccountId = () => { throw new Error('模拟保存失败'); };
  assert.equal((await f.service.switchActiveAccount({ accountId: b.id, confirmIfActive: true })).ok, false);
  assert.deepEqual(f.deps.readActiveCliKeyringToken(), before);
  assert.equal(f.store.listAccounts().activeAccountId, a.id);
  assert.equal(readFileSync(sessions, 'utf8'), '{"a":true}');
});

test('late metrics cannot restore removed credentials or replace a fresh binding or stop result', async (t) => {
  for (const action of ['remove', 'rebind', 'stop', 'shutdown']) {
    const pending = Promise.withResolvers();
    const f = monitorFixture(t, {
      fetchAccountLiveMetrics: () => pending.promise,
      stopAssignment: async () => ({ ok: true, updatedToken: { token: 'after-stop' } }),
    });
    const a = f.add('bound');
    const inFlight = f.service.getStatus({ force: true });
    if (action === 'remove') assert.equal(f.service.removeAccount({ accountId: a.id, confirm: true }).ok, true);
    if (action === 'rebind') assert.equal((await f.bind()).ok, true);
    if (action === 'stop') assert.equal((await f.service.stopSession({ accountId: a.id, endpoint: 'one', confirm: true })).ok, true);
    if (action === 'shutdown') f.service.shutdown();
    const expected = f.store.getToken(a.id);
    pending.resolve({ ...idle, updatedToken: { token: 'stale' } });
    const status = await inFlight;
    assert.deepEqual(f.store.getToken(a.id), expected, action);
    assert.equal(status.accounts[0]?.live ?? null, null, action);
  }
});

test('cold switch probes the previous account and requires confirmation on an uncertain result', async (t) => {
  const seen = [];
  const f = monitorFixture(t, { fetchAccountLiveMetrics: async (token) => {
    seen.push(token.token);
    return { ...idle, assignmentsError: 'HTTP 503' };
  } });
  const a = f.add('a'), b = f.add('b');
  const res = await f.service.switchActiveAccount({ accountId: b.id });
  assert.deepEqual(seen, ['a']);
  assert.match(res.message, /无法确认旧号是否仍在计费/);
  assert.equal(res.outcome, 'activeSessionsWarning');
  assert.equal(f.store.listAccounts().activeAccountId, a.id);
  assert.equal((await f.service.switchActiveAccount({ accountId: b.id, confirmIfActive: true })).ok, true);
});

test('first binding needs a refresh token and only the same client and email can reuse one', async (t) => {
  let client = 'client';
  let email = 'bound@example.test';
  const f = monitorFixture(t, {
    exchangeAuthCode: async () => ({ token: 'new-access', client_id: client }),
    fetchTokenInfo: async () => ({ email }),
  });
  assert.match((await f.bind()).message, /refresh_token/);
  assert.equal(f.store.listAccounts().accounts.length, 0);
  const a = f.add('bound');
  assert.equal((await f.bind()).ok, true);
  assert.deepEqual(f.store.getToken(a.id), { token: 'new-access', client_id: client, refresh_token: 'r-bound' });
  client = 'other';
  assert.match((await f.bind()).message, /refresh_token/);
  client = 'client';
  email = 'other@example.test';
  assert.match((await f.bind()).message, /refresh_token/);
});

test('duplicate imports preserve account settings and zero quota is excluded from the paid percentage', async (t) => {
  const f = monitorFixture(t, { fetchAccountLiveMetrics: async (tok) => ({ ...idle, balance: tok.token === 'bound' ? 40 : 100 }) });
  const a = f.add('bound', { alias: '免费号', resetDay: 12, monthlyQuotaCu: 0, subscriptionEnd: '2027-06-12' });
  f.add('paid', { monthlyQuotaCu: 200 });
  f.deps.writeActiveCliKeyringToken(null, f.token('bound'));
  assert.equal((await f.service.importActiveCliAccount()).ok, true);
  const status = await f.service.getStatus();
  const free = status.accounts.find((acct) => acct.id === a.id);
  assert.deepEqual([free.alias, free.resetDay, free.monthlyQuotaCu, free.subscriptionEnd, free.remainingPercent],
    ['免费号', 12, 0, '2027-06-12', null]);
  assert.equal(status.summary.totalBalance, 140);
  assert.equal(status.summary.totalRemainingPercent, 50);
  assert.equal(f.service.updateAccount({ accountId: a.id, monthlyQuotaCu: 30 }).account.monthlyQuotaCu, 30);
  assert.equal(f.service.updateAccount({ accountId: a.id, monthlyQuotaCu: 0 }).account.monthlyQuotaCu, 0);
});


test('OAuth tokens travel in the userinfo header and can only refresh or exchange at trusted endpoints', async () => {
  const cfg = { client_id: 'cid', token_uri: 'https://example.test/token' };
  const deps = { httpRequest: () => assert.fail('unexpected outbound request') };
  await assert.rejects(exchangeAuthCode(cfg, { code: 'code' }, deps), /token_uri/);
  await assert.rejects(refreshOAuthToken({ ...cfg, refresh_token: 'refresh' }, null, deps), /token_uri/);
  const info = await fetchTokenInfo('access', { httpRequest(url, options) {
    assert.equal(url, 'https://openidconnect.googleapis.com/v1/userinfo');
    assert.equal(options.headers.Authorization, 'Bearer access');
    return { ok: true, json: () => ({ email: 'test@example.test' }) };
  } });
  assert.equal(info.email, 'test@example.test');
});

test('ccu-info requires finite numeric fields, including valid zeros', () => {
  const good = { currentBalance: 0, consumptionRateHourly: 0, assignmentsCount: 0 };
  for (const bad of [{}, null, { ...good, currentBalance: null }, { ...good, consumptionRateHourly: '0' },
    { ...good, assignmentsCount: -1 }, { ...good, currentBalance: undefined }]) {
    assert.throws(() => parseCcuInfoPayload(JSON.stringify(bad)), /ccu-info/);
  }
  assert.equal(parseCcuInfoPayload(JSON.stringify(good)).balance, 0);
  assert.throws(() => parseAssignmentsPayload('{}'), /会话列表/);
});

test('a 401 on assignments propagates the refreshed token even if the retry fails', async () => {
  for (const finalStatus of [200, 503, null]) {
    const seen = [];
    const out = await fetchAccountLiveMetrics({ token: 'old', refresh_token: 'r', client_id: 'cid' }, null, {
      httpRequest: async (url, opts) => {
        const path = new URL(url).pathname;
        seen.push(path);
        if (path === '/tun/m/ccu-info') return { ok: true, text: '{"currentBalance":20,"consumptionRateHourly":0,"assignmentsCount":0}' };
        if (path === '/token') return { ok: true, json: () => ({ access_token: 'fresh', refresh_token: 'rotated' }) };
        assert.equal(path, '/tun/m/assignments');
        if (opts.headers.Authorization === 'Bearer old') return { status: 401 };
        assert.equal(opts.headers.Authorization, 'Bearer fresh');
        if (finalStatus === null) throw new Error('connection closed');
        return { status: finalStatus, ok: finalStatus === 200, text: '{"assignments":[]}' };
      },
    });
    assert.deepEqual(seen, ['/tun/m/ccu-info', '/tun/m/assignments', '/token', '/tun/m/assignments']);
    assert.equal(out.updatedToken.refresh_token, 'rotated');
    assert.equal(out.updatedToken.token, 'fresh');
    assert.equal(Boolean(out.assignmentsError), finalStatus !== 200);
  }
});

test('reset day and real calendar dates are strict and countdown uses local days across DST', () => {
  for (const input of ['12junk', 1.1, -1, 32, true, '1e1']) assert.equal(normalizeResetDay(input), null);
  assert.equal(normalizeResetDay('12'), 12);
  for (const input of ['2027-02-31', '2027-02-29', '2027-13-01']) assert.equal(normalizeIsoDate(input), null);
  assert.equal(normalizeIsoDate('2028-02-29'), '2028-02-29');
  const module = new URL('../lib/colab-api.mjs', import.meta.url).href;
  const script = `import { computeRefreshCycle } from ${JSON.stringify(module)};
    console.log(computeRefreshCycle({ resetDay: 2, nowMs: new Date(2026, 9, 31, 0, 1).getTime() }).daysUntilReset)`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' },
  }).trim(), '2');
});

test('external launcher accepts only normalized URLs on approved HTTPS hosts', async (t) => {
  const calls = [];
  const f = monitorFixture(t, { openExternalUrl: (url) => { calls.push(url); return { ok: true }; } });
  const raw = 'https://ACCOUNTS.google.com:443/o/oauth2/auth?a=1&b=2';
  assert.equal((await f.service.openExternalUrl({ url: raw })).ok, true);
  for (const bad of ['https://u@github.com/', 'https://u:p@github.com/', 'https://github.com:444/',
    'http://github.com/', 'https://github.com.example.test/', 'https://github.com@evil.test/',
    'https://github.com/%0d%0a', 'https://git\thub.com/', 'https://github.com/\r\n', 'https://github.com/\u0000']) {
    assert.equal(isAllowedExternalUrl(bad), false);
    assert.equal((await f.service.openExternalUrl({ url: bad })).ok, false);
  }
  assert.deepEqual(calls, ['https://accounts.google.com/o/oauth2/auth?a=1&b=2']);
});

test('proxy defaults and port-specific NO_PROXY distinguish HTTP, HTTPS and custom ports', () => {
  for (const [raw, port] of [['http://proxy:80', 80], ['proxy', 80], ['https://proxy', 443], ['https://proxy:443', 443]]) {
    assert.equal(parseProxyString(raw).port, port);
  }
  const env = { HTTPS_PROXY: 'http://proxy', HTTP_PROXY: 'http://proxy', NO_PROXY: '.example.test:443,[::1]:8080' };
  assert.equal(resolveProxyForUrl('https://a.example.test', env), null);
  assert.equal(resolveProxyForUrl('https://a.example.test:444', env).port, 80);
  assert.equal(resolveProxyForUrl('http://a.example.test', env).port, 80);
  assert.equal(resolveProxyForUrl('http://[::1]:8080', env), null);
});

async function localServer(t, server) {
  await once(server, 'listening');
  t.after(() => new Promise((done) => { server.close(done); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}

test('HTTP caps incoming and inflated bodies and times out despite a trickling response', async (t) => {
  const url = await localServer(t, createServer((req, res) => {
    if (req.url === '/slow') {
      res.write('1');
      const timer = setInterval(() => res.write('1'), 10);
      res.on('close', () => clearInterval(timer));
    } else if (req.url === '/gzip') {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      res.end(gzipSync(Buffer.alloc(4096)));
    } else {
      res.end(Buffer.alloc(512));
    }
  }).listen(0, '127.0.0.1'));
  const opts = { maxResponseBytes: 128, env: { NO_PROXY: '*' } };
  await assert.rejects(httpRequest(url, opts), /大小限制/);
  await assert.rejects(httpRequest(url + '/gzip', opts), { code: 'ERR_BUFFER_TOO_LARGE' });
  await assert.rejects(httpRequest(url + '/slow', { ...opts, timeoutMs: 100 }), /时限|timed out/);
});

test('first takeover backs up unknown sessions and a backup failure preserves the original', (t) => {
  const f = monitorFixture(t);
  const a = f.add('a');
  mkdirSync(f.colabConfigDir);
  const sessions = join(f.colabConfigDir, 'sessions.json');
  const backupDir = join(f.store.dataDir, 'sessions');
  writeFileSync(sessions, '{"unknown":true}');
  writeFileSync(backupDir, 'blocked directory');
  assert.throws(() => f.store.swapCliSessionsFile(null, a.id));
  assert.equal(readFileSync(sessions, 'utf8'), '{"unknown":true}');
  rmSync(backupDir);
  f.store.swapCliSessionsFile(null, a.id);
  const [backup] = readdirSync(backupDir);
  assert.match(backup, /^_unassigned-backup-.*\.json$/);
  assert.equal(readFileSync(join(backupDir, backup), 'utf8'), '{"unknown":true}');
  writeFileSync(join(backupDir, a.id + '.json'), '{}');
  assert.equal(f.store.removeAccount(a.id).removed, true);
  assert.deepEqual(readdirSync(backupDir), [backup]);
});

test('corrupt accounts and OAuth override are reported without overwriting the source', (t) => {
  const f = monitorFixture(t);
  f.add('a');
  for (const invalid of ['{', '{"accounts":{}}']) {
    writeFileSync(f.store.accountsFile, invalid);
    assert.throws(() => f.add('b'), /accounts.json/);
    assert.equal(readFileSync(f.store.accountsFile, 'utf8'), invalid);
  }
  writeFileSync(join(f.dir, '.colab-cli-oauth-config.json'), '{');
  const warnings = [];
  assert.equal(loadColabOAuthClientConfig(null, { home: f.dir, onError: (msg) => warnings.push(msg) }), null);
  assert.match(warnings[0], /OAuth/);
  const locator = findColabExecutable({ platform: 'win32', env: { COLAB_CLI_PATH: f.dir, PATH: '', UV_TOOL_BIN_DIR: '' }, home: f.dir });
  assert.notEqual(locator.path, f.dir);
  assert.notEqual(locator.path, 'colab.exe');
});

test('standalone status refresh writes only to memory and cannot launch URLs', async (t) => {
  let seen = [];
  const f = monitorFixture(t, { fetchAccountLiveMetrics: async (tok) => {
    seen.push(tok.token);
    return { ...idle, updatedToken: { ...tok, token: 'preview' } };
  }, openExternalUrl: () => assert.fail('preview launched a URL') });
  f.add('a');
  const snapshot = () => [f.store.accountsFile, f.store.vaultFile].map((p) => readFileSync(p));
  const before = snapshot();
  const { options, cachePath, file } = locatorFixture(t);
  options.env.COLAB_CLI_PATH = file('colab');
  options.env.UV_PATH = file('uv');
  f.deps.findColabExecutable = (flags) => findColabExecutable({ ...options, ...flags });
  f.deps.findUvExecutable = (flags) => findUvExecutable({ ...options, ...flags });
  const url = await localServer(t, startStandalone(0, f.deps));
  for (let i = 0; i < 2; i++) {
    const response = await fetch(url + '/api/refresh', { method: 'POST' });
    assert.equal((await response.json()).accounts[0].balance, 50);
  }
  assert.deepEqual(seen, ['a', 'preview']);
  assert.deepEqual(snapshot(), before);
  assert.equal(existsSync(dirname(cachePath)), false);
  assert.equal((await fetch(url + '/api/open-url', { method: 'POST' })).status, 403);
});

test('switch lookup prioritizes ID and email and reports every ambiguous alias', () => {
  const accounts = [
    { id: 'a', email: 'one@test', alias: 'shared' },
    { id: 'b', email: 'two@test', alias: 'shared' },
    { id: 'c', email: 'three@test', alias: 'b' },
    { id: 'd', email: 'four@test', alias: 'one@test' },
  ];
  assert.equal(resolveSwitchTarget(accounts, 'b').id, 'b');
  assert.equal(resolveSwitchTarget(accounts, 'ONE@test').id, 'a');
  assert.throws(() => resolveSwitchTarget(accounts, 'SHARED'), /one@test \(a\).*two@test \(b\)/);
});

function mockChildProcess(t, method, replacement) {
  const mock = t.mock.method(childProcess, method, replacement);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('isolated Python keyring detects a silent write failure and verifies the target value', (t) => {
  const realSpawn = childProcess.spawnSync;
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const probe = realSpawn(python, ['-I', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
  if (probe.status !== 0) return t.skip('Python unavailable');
  const realPython = probe.stdout.trim();
  const f = monitorFixture(t);
  const bin = join(f.dir, 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin');
  mkdirSync(bin, { recursive: true });
  const interpreter = join(bin, process.platform === 'win32' ? 'python.exe' : 'python');
  writeFileSync(interpreter, '');
  const prevRoot = process.env.UV_TOOL_DIR;
  process.env.UV_TOOL_DIR = f.dir;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.UV_TOOL_DIR;
    else process.env.UV_TOOL_DIR = prevRoot;
  });
  let ignoreWrites = true;
  mockChildProcess(t, 'spawnSync', (path, args, opts) => {
    assert.equal(path, interpreter);
    assert.equal(opts.cwd, bin);
    assert.deepEqual(args.slice(0, -1), ['-I', '-c']);
    // Supply an in-memory keyring module only for this one Python process.
    const fake = [
      'import sys, types',
      'k = sys.modules["keyring"] = types.ModuleType("keyring")',
      'k.value = \'{"token":"old"}\'',
      'k.get_password = lambda *_: k.value',
      'k.set_password = lambda service, key, value: ' + (ignoreWrites ? 'None' : 'setattr(k, "value", value)'),
    ].join('\n');
    return realSpawn(realPython, ['-I', '-c', fake + '\n' + args.at(-1)], opts);
  });
  assert.deepEqual(readActiveCliKeyringToken(null), { token: 'old' });
  assert.equal(writeActiveCliKeyringToken(null, { token: '新凭据' }).ok, false);
  ignoreWrites = false;
  assert.equal(writeActiveCliKeyringToken(null, { token: '新凭据' }).ok, true);
});

test('Windows launcher sends the whole URL on stdin and suppresses raw errors',
  { skip: process.platform !== 'win32' }, async (t) => {
    const f = monitorFixture(t);
    const url = 'https://accounts.google.com/o/oauth2/auth?a=1&b=two';
    let delivered, failure = false;
    mockChildProcess(t, 'execFile', (bin, args, _opts, done) => {
      assert.equal(bin, 'powershell.exe');
      assert.equal(args.some((arg) => arg.includes(url)), false);
      assert.match(args.at(-1), /\[Console\]::In.ReadToEnd\(\).Trim\(\); Start-Process -FilePath \$u$/);
      return { stdin: { on() {}, end(input) {
        delivered = input;
        done(failure ? new Error('raw PowerShell stderr') : null);
      } } };
    });
    assert.equal((await f.service.openExternalUrl({ url })).ok, true);
    assert.equal(delivered, url);
    failure = true;
    const error = await f.service.openExternalUrl({ url });
    assert.equal(error.ok, false);
    assert.doesNotMatch(error.message, /raw PowerShell stderr/);
  });

test('DPAPI pipes transport ASCII and suppress diagnostics containing plaintext',
  { skip: process.platform !== 'win32' }, (t) => {
    const plain = '中文与表情 🌙';
    let fail = false;
    mockChildProcess(t, 'spawnSync', (_bin, args, opts) => {
      if (!opts.input) return { status: 0 };
      if (fail) return { status: 1, stdout: plain, stderr: plain };
      if (args.at(-1).includes('::Unprotect(')) {
        assert.equal(opts.input, 'cipher');
        assert.match(args.at(-1), /ToBase64String\(\$dec\)/);
        return { status: 0, stdout: Buffer.from(plain).toString('base64') };
      }
      assert.equal(opts.input, Buffer.from(plain).toString('base64'));
      assert.match(args.at(-1), /FromBase64String\(\$raw\)/);
      return { status: 0, stdout: 'cipher' };
    });
    assert.equal(dpapiDecrypt(dpapiEncrypt(plain)), plain);
    fail = true;
    for (const call of [() => dpapiEncrypt(plain), () => dpapiDecrypt('cipher')]) {
      assert.throws(call, (err) => !err.message.includes(plain) && err.message.includes('失败'));
    }
  });

test('sidebar retains the last successful status and auth session across failed or stale requests', async () => {
  const html = readFileSync(new URL('../sidecars/monitor/index.html', import.meta.url), 'utf8');
  const elements = new Map(), requests = [];
  const element = (id) => {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        style: {}, classList: { add: (v) => classes.add(v), remove: (v) => classes.delete(v),
          contains: (v) => classes.has(v), toggle() {} },
        addEventListener() {}, setAttribute() {}, querySelectorAll: () => [],
        insertAdjacentHTML(_position, content) { this.innerHTML = content + this.innerHTML; },
      });
    }
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { body: element('body'), getElementById: element, addEventListener() {}, querySelectorAll: () => [] },
    window: { sidecar: { fetch() {
      const pending = Promise.withResolvers();
      requests.push((ok, data) => pending.resolve({ ok, status: ok ? 200 : 500, json: async () => data }));
      return pending.promise;
    } } }, setInterval() {},
  });
  const run = (js) => vm.runInContext(js, context);
  run(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
  const good = { ok: true, workState: { label: '最新' }, accounts: [{ id: 'a', alias: '测试账号',
    monthlyQuotaCu: 0, remainingPercent: null, live: { ...idle, assignmentsError: 'HTTP 503' } }] };
  const newer = run('loadStatus(true)');
  requests[1](true, good);
  await newer;
  requests[0](true, { ok: true, workState: { label: '过期' } });
  await new Promise(setImmediate);
  assert.equal(element('stateLabel').textContent, '最新');
  for (const tab of ['accounts', 'sessions', 'overview']) {
    run(`applyTab('${tab}')`);
    assert.match(element('sbTabBody').innerHTML, /会话列表查询失败/);
    assert.doesNotMatch(element('sbTabBody').innerHTML, /0 实例|0 消耗|零 CU 消耗|0 CU\/hr/);
  }
  assert.match(element('sbTabBody').innerHTML, /无月度配额/);
  assert.match(element('cardSessionsBody').innerHTML, /会话列表查询失败/);
  for (const [httpOk, dataOk] of [[false, true], [true, false]]) {
    const failed = run('loadStatus(true)');
    requests.at(-1)(httpOk, { ok: dataOk, message: '刷新失败' });
    await failed;
    assert.match(element('toastText').textContent, /刷新失败/);
    assert.equal(element('stateLabel').textContent, '最新');
  }
  const first = run('startAuthModal()'), second = run('startAuthModal()');
  requests.at(-1)(true, { ok: true, sessionId: 'new', authUrl: 'new-url' });
  await second;
  requests.at(-2)(true, { ok: true, sessionId: 'old', authUrl: 'old-url' });
  await first;
  assert.equal(run('currentAuthSession.sessionId'), 'new');
  const failed = run('startAuthModal()');
  requests.at(-1)(false, { ok: true, message: '授权链接失败' });
  await failed;
  assert.equal(run('currentAuthSession.sessionId'), 'new');
  assert.equal(element('authOpenUrlBtn').disabled, false);
  assert.match(element('authModalErr').textContent, /授权链接失败/);
});
