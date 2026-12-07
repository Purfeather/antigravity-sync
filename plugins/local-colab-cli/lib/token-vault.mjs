import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  renameSync,
  rmSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { findColabRuntimeFiles } from './colab-locator.mjs';
import { normalizeIsoDate, normalizeResetDay } from './colab-api.mjs';

export { normalizeIsoDate, normalizeResetDay };

const DEFAULT_DATA_DIR = join(
  homedir(),
  '.gemini',
  'antigravity',
  'plugin_data',
  'local-colab-cli'
);

const DEFAULT_COLAB_CONFIG_DIR = join(homedir(), '.config', 'colab-cli');

let cachedPwsh = undefined;
function resolvePowerShell() {
  if (cachedPwsh !== undefined) return cachedPwsh;
  for (const bin of ['pwsh', 'powershell.exe']) {
    const r = spawnSync(bin, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
      windowsHide: true,
    });
    if (r.status === 0) {
      cachedPwsh = bin;
      return bin;
    }
  }
  cachedPwsh = null;
  return null;
}

/**
 * Encrypt UTF-8 text with Windows DPAPI (CurrentUser scope).
 * Secret plaintext is piped strictly via stdin; never passed on the command line.
 */
export function dpapiEncrypt(plaintext) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on win32');
  }
  const ps = resolvePowerShell();
  if (!ps) throw new Error('PowerShell is required for Windows DPAPI encryption');

  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd()',
    '$bytes = [Convert]::FromBase64String($raw)',
    '$enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('; ');

  const res = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: Buffer.from(plaintext, 'utf8').toString('base64'),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10_000,
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error('Windows DPAPI 加密失败。');
  }
  return res.stdout.trim();
}

/**
 * Decrypt Base64 DPAPI blob back to UTF-8 text (CurrentUser scope).
 */
export function dpapiDecrypt(base64Ciphertext) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on win32');
  }
  const ps = resolvePowerShell();
  if (!ps) throw new Error('PowerShell is required for Windows DPAPI decryption');

  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$b64 = [Console]::In.ReadToEnd().Trim()',
    '$enc = [Convert]::FromBase64String($b64)',
    '$dec = [Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($dec))',
  ].join('; ');

  const res = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: base64Ciphertext,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10_000,
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error('Windows DPAPI 解密失败。');
  }
  return Buffer.from(res.stdout.trim(), 'base64').toString('utf8');
}

function ensureDir(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function writeAtomic(filePath, data) {
  ensureDir(dirname(filePath));
  const temp = join(dirname(filePath), `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    renameSync(temp, filePath);
  } finally {
    rmSync(temp, { force: true });
  }
}

function writeJsonAtomic(filePath, data) {
  writeAtomic(filePath, JSON.stringify(data, null, 2));
}

/**
 * Create the multi-account metadata store + single-file DPAPI token vault.
 * Secrets are never written in plaintext to accounts.json.
 */
export function createAccountStore(options = {}) {
  const dataDir = options.dataDir || DEFAULT_DATA_DIR;
  const colabConfigDir = options.colabConfigDir || DEFAULT_COLAB_CONFIG_DIR;
  const encryptFn = options.encrypt || dpapiEncrypt;
  const decryptFn = options.decrypt || dpapiDecrypt;

  const accountsFile = join(dataDir, 'accounts.json');
  const vaultFile = join(dataDir, 'tokens.dpapi');
  const sessionsBackupDir = join(dataDir, 'sessions');

  function readMeta() {
    try {
      const raw = JSON.parse(readFileSync(accountsFile, 'utf8'));
      if (!Array.isArray(raw?.accounts)) throw new Error();
      return { version: 1, activeAccountId: raw.activeAccountId || null, accounts: raw.accounts };
    } catch (err) {
      if (err.code === 'ENOENT') return { version: 1, activeAccountId: null, accounts: [] };
      throw new Error('accounts.json 无法读取或格式损坏，请检查账号文件。');
    }
  }

  function writeMeta(meta) {
    writeJsonAtomic(accountsFile, {
      version: 1,
      activeAccountId: meta.activeAccountId || null,
      accounts: meta.accounts || [],
    });
  }

  function readTokens() {
    if (!existsSync(vaultFile)) return {};
    const cipher = readFileSync(vaultFile, 'utf8').trim();
    if (!cipher) return {};
    const plain = decryptFn(cipher);
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' ? parsed : {};
  }

  function writeTokens(tokenMap) {
    const cipher = encryptFn(JSON.stringify(tokenMap));
    writeAtomic(vaultFile, cipher);
  }

  function listAccounts() {
    return readMeta();
  }

  function getAccount(accountId) {
    const meta = readMeta();
    return meta.accounts.find((a) => a.id === accountId) || null;
  }

  function getToken(accountId) {
    const tokens = readTokens();
    return tokens[accountId] || null;
  }

  function setToken(accountId, tokenObj) {
    if (!getAccount(accountId)) throw new Error('账号已解绑。');
    const tokens = readTokens();
    tokens[accountId] = tokenObj;
    writeTokens(tokens);
  }

  function commitAccount(meta, id, token) {
    if (!token && meta.accounts.some((a) => a.id === id)) return writeMeta(meta);
    const tokens = readTokens();
    const next = { ...tokens };
    if (token) next[id] = token;
    else delete next[id];
    if (token || id in tokens) writeTokens(next);
    try {
      writeMeta(meta);
    } catch (err) {
      if (token || id in tokens) writeTokens(tokens);
      throw err;
    }
  }

  function upsertAccount({
    id = null,
    email,
    alias = null,
    planLabel = 'Google AI Pro',
    monthlyQuotaCu = 200,
    resetDay = null,
    subscriptionStart = null,
    subscriptionEnd = null,
    tokenObj = null,
    setActive = false,
  }) {
    const meta = readMeta();
    const normEmail = String(email || '').trim().toLowerCase();
    const now = Date.now();

    let existing =
      (id && meta.accounts.find((a) => a.id === id)) ||
      (normEmail && meta.accounts.find((a) => String(a.email || '').toLowerCase() === normEmail)) ||
      null;

    if (existing) {
      if (alias != null && String(alias).trim()) existing.alias = String(alias).trim();
      if (normEmail) existing.email = normEmail;
      if (planLabel != null) existing.planLabel = String(planLabel).trim() || 'Google AI Pro';
      if (monthlyQuotaCu != null && Number.isFinite(Number(monthlyQuotaCu))) {
        existing.monthlyQuotaCu = Math.max(0, Number(monthlyQuotaCu));
      }
      if (resetDay !== undefined) {
        existing.resetDay = normalizeResetDay(resetDay);
      }
      if (subscriptionStart !== undefined) {
        existing.subscriptionStart = normalizeIsoDate(subscriptionStart);
      }
      if (subscriptionEnd !== undefined) {
        existing.subscriptionEnd = normalizeIsoDate(subscriptionEnd);
      }
      existing.updatedAt = now;
    } else {
      const nextIndex = meta.accounts.length + 1;
      const defaultAlias = nextIndex === 1 ? '主号' : nextIndex === 2 ? '副号' : `账号 ${nextIndex}`;
      existing = {
        id: id || `acct_${randomUUID().slice(0, 8)}`,
        alias: (alias && String(alias).trim()) || defaultAlias,
        email: normEmail,
        planLabel: (planLabel && String(planLabel).trim()) || 'Google AI Pro',
        monthlyQuotaCu: Number.isFinite(Number(monthlyQuotaCu)) ? Math.max(0, Number(monthlyQuotaCu)) : 200,
        resetDay: normalizeResetDay(resetDay),
        subscriptionStart: normalizeIsoDate(subscriptionStart),
        subscriptionEnd: normalizeIsoDate(subscriptionEnd),
        lastKnownBalance: null,
        lastRefillDetectedAt: null,
        addedAt: now,
        updatedAt: now,
      };
      meta.accounts.push(existing);
    }

    if (setActive || !meta.activeAccountId) {
      meta.activeAccountId = existing.id;
    }

    commitAccount(meta, existing.id, tokenObj);
    return { account: existing, activeAccountId: meta.activeAccountId };
  }

  function updateAccountMeta(accountId, patch = {}) {
    const meta = readMeta();
    const acct = meta.accounts.find((a) => a.id === accountId);
    if (!acct) return null;

    if (patch.alias !== undefined) {
      const trimmed = String(patch.alias || '').trim();
      if (trimmed) acct.alias = trimmed.slice(0, 32);
    }
    if (patch.planLabel !== undefined) {
      acct.planLabel = String(patch.planLabel || '').trim().slice(0, 40) || 'Google AI Pro';
    }
    if (patch.monthlyQuotaCu !== undefined) {
      const n = Number(patch.monthlyQuotaCu);
      if (Number.isFinite(n) && n >= 0 && n <= 100000) {
        acct.monthlyQuotaCu = Math.round(n * 100) / 100;
      }
    }
    if (patch.resetDay !== undefined) {
      acct.resetDay = normalizeResetDay(patch.resetDay);
    }
    if (patch.subscriptionStart !== undefined) {
      acct.subscriptionStart = normalizeIsoDate(patch.subscriptionStart);
    }
    if (patch.subscriptionEnd !== undefined) {
      acct.subscriptionEnd = normalizeIsoDate(patch.subscriptionEnd);
    }
    acct.updatedAt = Date.now();
    writeMeta(meta);
    return acct;
  }

  function recordBalanceObservation(accountId, balance) {
    if (!Number.isFinite(balance)) return null;
    const meta = readMeta();
    const acct = meta.accounts.find((a) => a.id === accountId);
    if (!acct) return null;

    let refillDetected = false;
    if (
      typeof acct.lastKnownBalance === 'number' &&
      balance - acct.lastKnownBalance >= 20
    ) {
      acct.lastRefillDetectedAt = Date.now();
      refillDetected = true;
    }
    if (acct.lastKnownBalance !== balance || refillDetected) {
      acct.lastKnownBalance = balance;
      acct.updatedAt = Date.now();
      writeMeta(meta);
    }
    return { refillDetected, lastRefillDetectedAt: acct.lastRefillDetectedAt };
  }

  function setActiveAccountId(accountId) {
    const meta = readMeta();
    if (accountId && !meta.accounts.some((a) => a.id === accountId)) {
      throw new Error(`Account not found: ${accountId}`);
    }
    meta.activeAccountId = accountId || null;
    writeMeta(meta);
    return meta;
  }

  function removeAccount(accountId) {
    const meta = readMeta();
    const idx = meta.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return { removed: false, activeAccountId: meta.activeAccountId };

    meta.accounts.splice(idx, 1);
    if (meta.activeAccountId === accountId) {
      meta.activeAccountId = meta.accounts[0]?.id || null;
    }
    const backup = join(sessionsBackupDir, `${accountId}.json`);
    const sessions = existsSync(backup) ? readFileSync(backup) : null;
    if (sessions) rmSync(backup);
    try {
      commitAccount(meta, accountId, null);
    } catch (err) {
      if (sessions) writeAtomic(backup, sessions);
      throw err;
    }
    return { removed: true, activeAccountId: meta.activeAccountId };
  }

  /**
   * Swap ~/.config/colab-cli/sessions.json between accounts so `colab status`/`sessions`
   * stays aligned with the switched account.
   */
  function swapCliSessionsFile(fromAccountId, toAccountId) {
    const liveSessions = join(colabConfigDir, 'sessions.json');
    if (fromAccountId === toAccountId) return () => {};
    const original = existsSync(liveSessions) ? readFileSync(liveSessions) : null;
    if (original && (fromAccountId || original.toString('utf8').trim())) {
      let backup = join(sessionsBackupDir, `${fromAccountId}.json`);
      if (!fromAccountId) {
        let timestamp = Date.now();
        do {
          backup = join(sessionsBackupDir, `_unassigned-backup-${timestamp++}.json`);
        } while (existsSync(backup));
      }
      writeAtomic(backup, original);
    }
    const target = toAccountId && join(sessionsBackupDir, `${toAccountId}.json`);
    if (target && existsSync(target)) writeAtomic(liveSessions, readFileSync(target));
    else if (original) writeAtomic(liveSessions, '{}');
    return () => {
      if (original) writeAtomic(liveSessions, original);
      else rmSync(liveSessions, { force: true });
    };
  }

  return {
    dataDir,
    accountsFile,
    vaultFile,
    listAccounts,
    getAccount,
    getToken,
    setToken,
    upsertAccount,
    updateAccountMeta,
    recordBalanceObservation,
    setActiveAccountId,
    removeAccount,
    swapCliSessionsFile,
  };
}

/**
 * Read the currently active OAuth2 token from official google-colab-cli's OS keyring
 * using colab-cli's own installed Python `keyring` (exact same format, zero Win32 P/Invoke).
 */
export function readActiveCliKeyringToken(colabPath, { strict = false } = {}) {
  const { pythonPath } = findColabRuntimeFiles(colabPath);
  if (pythonPath && existsSync(pythonPath)) {
    const res = spawnSync(
      pythonPath,
      [
        '-I', '-c',
        'import keyring, sys; v = keyring.get_password("google-colab-cli", "oauth_token"); sys.stdout.buffer.write((v or "").encode("utf-8"))',
      ],
      {
        cwd: dirname(pythonPath),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000,
        windowsHide: true,
      }
    );
    if (res.status === 0) {
      if (!res.stdout.trim()) return null;
      try { return JSON.parse(res.stdout.trim()); } catch { /* Report below */ }
    }
  }

  if (strict) throw new Error('无法读取 CLI 系统凭据，已取消账号变更。');
  return null;
}

/**
 * Sync target account's OAuth2 token into official google-colab-cli's OS keyring
 * so `colab` commands in terminal and Agent immediately operate on the switched account.
 */
export function writeActiveCliKeyringToken(colabPath, tokenObj) {
  const { pythonPath } = findColabRuntimeFiles(colabPath);
  if (pythonPath && existsSync(pythonPath)) {
    const script = [
      'import keyring, sys',
      'key = ("google-colab-cli", "oauth_token")',
      'old = keyring.get_password(*key)',
      'target = sys.stdin.buffer.read().decode("utf-8") or None',
      'def write(value):',
      '    if value is not None: keyring.set_password(*key, value)',
      '    elif keyring.get_password(*key) is not None: keyring.delete_password(*key)',
      'try:',
      '    write(target)',
      '    if keyring.get_password(*key) != target: raise ValueError()',
      'except Exception:',
      '    write(old)',
      '    sys.exit(1 if keyring.get_password(*key) == old else 2)',
    ].join('\n');
    const res = spawnSync(pythonPath, ['-I', '-c', script], {
      cwd: dirname(pythonPath), input: tokenObj ? JSON.stringify(tokenObj) : '',
      encoding: 'utf8', timeout: 10_000, windowsHide: true,
    });
    return res.status === 0 ? { ok: true, method: 'keyring' }
      : { ok: false, method: 'keyring', error: '系统凭据写入或读回校验失败，请核实 CLI 当前账号。' };
  }

  return { ok: false, method: 'none', error: '未检测到本机 google-colab-cli，无法同步活跃 CLI 凭据' };
}
