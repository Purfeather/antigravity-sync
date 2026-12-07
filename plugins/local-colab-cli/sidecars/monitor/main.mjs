import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeRefreshCycle,
  createRemoteAuthSession,
  ensureFreshToken,
  exchangeAuthCode,
  fetchAccountLiveMetrics,
  fetchTokenInfo,
  stopAssignment,
  trustedTokenUri,
} from '../../lib/colab-api.mjs';
import {
  compareVersions,
  fetchLatestPyPiVersion,
  findColabExecutable,
  findUvExecutable,
  getColabVersion,
  loadColabOAuthClientConfig,
  upgradeColabCli,
} from '../../lib/colab-locator.mjs';
import {
  createAccountStore,
  readActiveCliKeyringToken,
  writeActiveCliKeyringToken,
} from '../../lib/token-vault.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HTML_PATH = join(__dirname, 'index.html');
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Referrer-Policy': 'no-referrer',
};

const METRICS_TTL_MS = 60_000;
const META_TTL_MS = 120_000;
const PYPI_TTL_MS = 6 * 3600_000;
const AUTH_SESSION_TTL_MS = 10 * 60_000;

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'accounts.google.com',
  'colab.research.google.com',
  'one.google.com',
  'pypi.org',
  'github.com',
]);

export function isAllowedExternalUrl(rawUrl) {
  try {
    if (typeof rawUrl !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(rawUrl)) return false;
    if (!/^https:\/\//i.test(rawUrl) || /%0[0-9a-f]|%1[0-9a-f]|%7f/i.test(rawUrl)) return false;
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && ALLOWED_EXTERNAL_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function defaultOpenExternalUrl(url) {
  return new Promise((resolvePromise) => {
    if (process.platform === 'win32') {
      const child = execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference = "Stop"; $u = [Console]::In.ReadToEnd().Trim(); Start-Process -FilePath $u'],
        { timeout: 5000, windowsHide: true },
        (err) => {
          if (err) {
            resolvePromise({ ok: false, message: '无法打开浏览器，请复制链接后打开。' });
          } else {
            resolvePromise({ ok: true });
          }
        }
      );
      child.stdin.on('error', () => resolvePromise({ ok: false, message: '无法向浏览器传递链接。' }));
      child.stdin.end(url);
      return;
    }
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    execFile(opener, [url], { timeout: 5000 }, (err) => {
      resolvePromise(err ? { ok: false, message: '无法打开浏览器，请复制链接后打开。' } : { ok: true });
    });
  });
}

export function summarizeWorkState({ cli, accounts, totalActiveAssignments, totalBurnRateHourly }) {
  if (!cli.installed && accounts.length === 0) {
    return {
      state: 'logged_out',
      label: '未检测到 CLI',
      detail: '未检测到本机 google-colab-cli，且尚未绑定账号',
    };
  }
  if (accounts.length === 0) {
    return {
      state: 'logged_out',
      label: '未绑定账号',
      detail: '点击「添加账号」或导入已登录的 colab CLI 账号',
    };
  }
  const incomplete = accounts.some((a) => a.live?.assignmentsError || a.error || !a.live);
  if (totalActiveAssignments > 0 || totalBurnRateHourly > 0) {
    return {
      state: 'working',
      label: incomplete ? '运行中 · 会话数待确认' : `运行中 · ${totalActiveAssignments} 实例`,
      detail: `当前速率 ${totalBurnRateHourly.toFixed(2)} CU/hr，注意及时停止防漏烧`,
    };
  }
  if (incomplete) {
    return { state: 'unknown', label: '同步异常', detail: '部分账号状态未知，请刷新后确认会话和消耗。' };
  }
  return {
    state: 'idle',
    label: '空闲 · 0 消耗',
    detail: `已连接 ${accounts.length} 个账号，当前无活跃 GPU/TPU 实例`,
  };
}

export function createMonitorService(deps = {}) {
  const store = deps.store || createAccountStore();
  const locatorOptions = { persistCache: deps.readOnly !== true };
  const locateFn = deps.findColabExecutable || findColabExecutable;
  const findUvFn = deps.findUvExecutable || findUvExecutable;
  const versionFn = deps.getColabVersion || getColabVersion;
  const loadOAuthConfigFn = deps.loadColabOAuthClientConfig || loadColabOAuthClientConfig;
  const fetchPyPiFn = deps.fetchLatestPyPiVersion || fetchLatestPyPiVersion;
  const upgradeCliFn = deps.upgradeColabCli || upgradeColabCli;
  const fetchMetricsFn = deps.fetchAccountLiveMetrics || fetchAccountLiveMetrics;
  const stopAssignFn = deps.stopAssignment || stopAssignment;
  const exchangeCodeFn = deps.exchangeAuthCode || exchangeAuthCode;
  const fetchTokenInfoFn = deps.fetchTokenInfo || fetchTokenInfo;
  const ensureFreshFn = deps.ensureFreshToken || ensureFreshToken;
  const readCliKeyringFn = deps.readActiveCliKeyringToken || readActiveCliKeyringToken;
  const writeCliKeyringFn = deps.writeActiveCliKeyringToken || writeActiveCliKeyringToken;
  const openUrlFn = deps.openExternalUrl || defaultOpenExternalUrl;
  const nowFn = deps.now || Date.now;

  let metaCache = { at: 0, value: null };
  let pypiCache = { at: 0, latestVersion: null, error: null };
  let metricsCache = { at: 0, byAccountId: {} };
  const metricsInFlight = new Map();
  const authSessions = new Map();
  let generation = 0;
  function invalidateMetrics() {
    generation++;
    metricsCache = { at: 0, byAccountId: {} };
    metricsInFlight.clear();
  }

  function pruneAuthSessions() {
    const now = nowFn();
    for (const [id, sess] of authSessions.entries()) {
      if (now - sess.createdAt > AUTH_SESSION_TTL_MS) {
        authSessions.delete(id);
      }
    }
  }

  function getCliMeta(force = false) {
    const now = nowFn();
    if (!force && metaCache.value && now - metaCache.at < META_TTL_MS) {
      return metaCache.value;
    }
    const loc = locateFn(locatorOptions);
    const version = loc.path ? versionFn(loc.path) : null;
    const uvPath = findUvFn(locatorOptions);
    let oauthConfigError = null;
    const oauthConfig = loadOAuthConfigFn(loc.path, { onError: (msg) => { oauthConfigError = msg; } });
    const cliToken = loc.path ? readCliKeyringFn(loc.path) : null;

    const value = {
      installed: Boolean(loc.path),
      path: loc.path,
      source: loc.source,
      version,
      uvAvailable: Boolean(uvPath),
      oauthConfigError,
      oauthConfigReady: Boolean(oauthConfig?.client_id),
      cliHasKeyringToken: Boolean(cliToken?.refresh_token || cliToken?.token),
      _oauthConfig: oauthConfig,
    };
    metaCache = { at: now, value };
    return value;
  }

  async function refreshPyPiVersion(force = false) {
    const now = nowFn();
    if (!force && pypiCache.at > 0 && now - pypiCache.at < PYPI_TTL_MS) {
      return pypiCache;
    }
    try {
      const latestVersion = await fetchPyPiFn();
      pypiCache = { at: nowFn(), latestVersion, error: null };
    } catch (err) {
      pypiCache = {
        at: nowFn(),
        latestVersion: pypiCache.latestVersion,
        error: err?.message || String(err),
      };
    }
    return pypiCache;
  }

  async function refreshAccountMetrics(id, clientConfig) {
    if (metricsInFlight.has(id)) return metricsInFlight.get(id);
    const started = generation;
    const previous = metricsCache.byAccountId[id];
    const pending = (async () => {
      let observation;
      try {
        const token = store.getToken(id);
        if (!token) throw new Error('缺少授权令牌，请重新绑定此账号');
        const { updatedToken, ...live } = await fetchMetricsFn(token, clientConfig);
        if (generation !== started) return null;
        if (updatedToken) store.setToken(id, updatedToken);
        store.recordBalanceObservation(id, live.balance);
        observation = { live, error: null, fetchedAt: nowFn() };
      } catch (err) {
        observation = { live: previous?.live || null, error: err.message || String(err),
          fetchedAt: previous?.fetchedAt || null };
      }
      if (generation !== started) return null;
      metricsCache.byAccountId[id] = observation;
      return observation;
    })();
    metricsInFlight.set(id, pending);
    try {
      return await pending;
    } finally {
      if (metricsInFlight.get(id) === pending) metricsInFlight.delete(id);
    }
  }

  async function refreshAllAccountMetrics(clientConfig, force = false) {
    const { accounts } = store.listAccounts();
    const cached = !force && metricsCache.at > 0 && nowFn() - metricsCache.at < METRICS_TTL_MS &&
      accounts.every((a) => metricsCache.byAccountId[a.id]);
    if (cached) return;
    const started = generation;
    await Promise.all(accounts.map((a) => refreshAccountMetrics(a.id, clientConfig)));
    if (started === generation) metricsCache.at = nowFn();
  }

  async function getStatus({ force = false, checkPyPi = false } = {}) {
    const cliMeta = getCliMeta(force);
    const [, pypi] = await Promise.all([
      refreshAllAccountMetrics(cliMeta._oauthConfig, force),
      refreshPyPiVersion(checkPyPi),
    ]);

    const metrics = metricsCache;
    const stored = store.listAccounts();
    const now = nowFn();

    const accounts = stored.accounts.map((acct) => {
      const m = metrics.byAccountId[acct.id] || { live: null, error: null, fetchedAt: null };
      const live = m.live;
      const quotaBase = Number.isFinite(acct.monthlyQuotaCu) && acct.monthlyQuotaCu >= 0 ? acct.monthlyQuotaCu : 200;
      const observedBalance = live ? live.balance : acct.lastKnownBalance;
      const balance = Number.isFinite(observedBalance) ? observedBalance : null;
      const remainingPercent =
        Number.isFinite(balance) && quotaBase > 0
          ? Math.max(0, Math.min(100, Math.round((balance / quotaBase) * 100)))
          : null;
      const cycle = computeRefreshCycle({
        resetDay: acct.resetDay,
        subscriptionEnd: acct.subscriptionEnd,
        nowMs: now,
      });
      return {
        id: acct.id,
        alias: acct.alias,
        email: acct.email,
        planLabel: acct.planLabel,
        monthlyQuotaCu: quotaBase,
        resetDay: cycle.resetDay,
        subscriptionStart: acct.subscriptionStart,
        subscriptionEnd: cycle.subscriptionEnd,
        lastRefillDetectedAt: acct.lastRefillDetectedAt,
        isActive: acct.id === stored.activeAccountId,
        live,
        balance,
        remainingPercent,
        cycle,
        error: m.error,
        fetchedAt: m.fetchedAt,
      };
    });

    const activeAccount =
      accounts.find((a) => a.isActive) || accounts[0] || null;

    let totalBalance = 0;
    let hasAnyBalance = false;
    let paidBalance = 0;
    let hasPaidBalance = false;
    let totalMonthlyQuota = 0;
    let totalBurnRateHourly = 0;
    let totalActiveAssignments = 0;
    let soonestReset = null;
    const allAssignments = [];

    for (const a of accounts) {
      totalMonthlyQuota += a.monthlyQuotaCu || 0;
      if (Number.isFinite(a.balance)) {
        if (a.monthlyQuotaCu > 0) {
          paidBalance += a.balance;
          hasPaidBalance = true;
        }
        totalBalance += a.balance;
        hasAnyBalance = true;
      }
      if (a.live) {
        totalBurnRateHourly += a.live.burnRateHourly || 0;
        totalActiveAssignments += a.live.assignmentsCount || 0;
        for (const item of a.live.assignments || []) {
          allAssignments.push({
            ...item,
            accountId: a.id,
            accountAlias: a.alias,
            accountEmail: a.email,
            isActiveAccount: a.isActive,
          });
        }
      }
      if (a.cycle?.configured && a.cycle.nextResetAt) {
        if (!soonestReset || a.cycle.nextResetAt < soonestReset.nextResetAt) {
          soonestReset = {
            accountId: a.id,
            accountAlias: a.alias,
            nextResetAt: a.cycle.nextResetAt,
            nextResetDate: a.cycle.nextResetDate,
            daysUntilReset: a.cycle.daysUntilReset,
          };
        }
      }
    }

    totalBalance = Math.round(totalBalance * 100) / 100;
    totalBurnRateHourly = Math.round(totalBurnRateHourly * 100) / 100;

    const updateAvailable = Boolean(
      cliMeta.version &&
      pypi.latestVersion &&
      compareVersions(pypi.latestVersion, cliMeta.version) > 0
    );

    const cliPublic = {
      installed: cliMeta.installed,
      path: cliMeta.path,
      source: cliMeta.source,
      version: cliMeta.version,
      latestVersion: pypi.latestVersion,
      updateAvailable,
      uvAvailable: cliMeta.uvAvailable,
      oauthConfigError: cliMeta.oauthConfigError,
      oauthConfigReady: cliMeta.oauthConfigReady,
      cliHasKeyringToken: cliMeta.cliHasKeyringToken,
      pypiError: pypi.error,
    };

    const workState = summarizeWorkState({
      cli: cliPublic,
      accounts,
      totalActiveAssignments,
      totalBurnRateHourly,
    });

    return {
      ok: true,
      fetchedAt: now,
      metricsUpdatedAt: metrics.at || null,
      cli: cliPublic,
      workState,
      summary: {
        accountCount: accounts.length,
        hasAnyBalance,
        totalBalance,
        totalMonthlyQuota,
        totalRemainingPercent:
          hasPaidBalance && totalMonthlyQuota > 0
            ? Math.max(0, Math.min(100, Math.round((paidBalance / totalMonthlyQuota) * 100)))
            : null,
        totalBurnRateHourly,
        totalActiveAssignments,
        soonestReset,
      },
      activeAccountId: activeAccount?.id || null,
      accounts,
      assignments: allAssignments,
    };
  }

  function startAuthFlow() {
    pruneAuthSessions();
    const cliMeta = getCliMeta(false);
    const clientConfig = cliMeta._oauthConfig;
    if (!clientConfig) {
      return {
        ok: false,
        message: cliMeta.oauthConfigError || '未找到 google-colab-cli 的 OAuth 配置，请先确认已安装 google-colab-cli。',
      };
    }
    const session = createRemoteAuthSession(clientConfig);
    authSessions.set(session.sessionId, session);
    return {
      ok: true,
      sessionId: session.sessionId,
      authUrl: session.authUrl,
    };
  }

  // The synchronous commit runs only after sessions and verified CLI credentials agree.
  function commitWithCli(cliPath, fromId, toId, token, commit) {
    trustedTokenUri(token?.token_uri);
    if (!cliPath) return { result: commit(), cliSync: { ok: true, method: 'vault-only' } };
    const previous = readCliKeyringFn(cliPath, { strict: true });
    const undoSessions = store.swapCliSessionsFile(fromId, toId);
    let cliSync;
    try {
      cliSync = writeCliKeyringFn(cliPath, token);
      if (cliSync?.ok !== true) throw new Error(cliSync?.error || '系统凭据同步失败。');
      return { result: commit(), cliSync };
    } catch (err) {
      try {
        undoSessions?.();
      } finally {
        if (cliSync?.ok && !writeCliKeyringFn(cliPath, previous)?.ok) {
          throw new Error('账号保存失败，旧 CLI 凭据恢复失败，请核实 CLI 当前账号。');
        }
      }
      throw err;
    }
  }

  function bindingToken(token, existing) {
    if (typeof token.refresh_token === 'string' && token.refresh_token.trim()) return token;
    const previous = existing && store.getToken(existing.id);
    if (token.client_id && previous?.client_id === token.client_id && previous.refresh_token) {
      return { ...token, refresh_token: previous.refresh_token };
    }
    throw new Error('缺少 refresh_token，请重新授权并同意离线访问。');
  }

  async function completeAuthFlow({
    sessionId,
    code,
    alias = null,
    planLabel = 'Google AI Pro',
    monthlyQuotaCu = 200,
    resetDay = null,
    subscriptionStart = null,
    subscriptionEnd = null,
    setActive = true,
  } = {}) {
    pruneAuthSessions();
    const started = generation;
    const session = authSessions.get(sessionId);
    if (!session) {
      return { ok: false, message: '授权会话已过期，请重新点击「获取授权链接」。' };
    }
    const cliMeta = getCliMeta(false);
    const clientConfig = cliMeta._oauthConfig;
    if (!clientConfig) {
      return { ok: false, message: '未找到 OAuth client_config。' };
    }

    try {
      const tokenObj = await exchangeCodeFn(clientConfig, {
        code,
        codeVerifier: session.codeVerifier,
      });
      const info = await fetchTokenInfoFn(tokenObj.token);
      if (!info.email) {
        return { ok: false, message: '授权成功但未能读取账号邮箱，请确认已勾选全部权限范围。' };
      }

      if (started !== generation) throw new Error('账号状态已变化，请重新绑定。');
      const prevMeta = store.listAccounts();
      const existing = prevMeta.accounts.find((a) => a.email.toLowerCase() === info.email.trim().toLowerCase());
      const token = bindingToken(tokenObj, existing);
      const id = existing?.id || `acct_${randomUUID().slice(0, 8)}`;
      const shouldActivate = Boolean(setActive || !prevMeta.activeAccountId || prevMeta.activeAccountId === id);
      const { result: { account }, cliSync } = commitWithCli(
        shouldActivate && cliMeta.path, prevMeta.activeAccountId, id, token,
        () => store.upsertAccount({ id, email: info.email, alias, planLabel, monthlyQuotaCu,
          resetDay, subscriptionStart, subscriptionEnd, tokenObj: token, setActive: shouldActivate })
      );

      authSessions.delete(sessionId);
      invalidateMetrics();
      metaCache = { at: 0, value: null };

      return {
        ok: true,
        account,
        cliSync,
        message: `已绑定账号 ${account.alias}（${account.email}）${shouldActivate ? '并设为当前活跃 CLI 账号' : ''}`,
      };
    } catch (err) {
      return { ok: false, message: err?.message || String(err) };
    }
  }

  async function importActiveCliAccount({
    alias = null,
    resetDay = null,
    monthlyQuotaCu = 200,
    planLabel = 'Google AI Pro',
  } = {}) {
    const cliMeta = getCliMeta(true);
    if (!cliMeta.path) {
      return { ok: false, message: '未检测到本机 google-colab-cli。' };
    }
    const started = generation;
    const rawToken = readCliKeyringFn(cliMeta.path);
    if (!rawToken) {
      return {
        ok: false,
        message: '本机 colab CLI 尚未登录（凭据库为空），请直接使用「添加账号」完成授权。',
      };
    }

    try {
      const { tokenObj } = await ensureFreshFn(rawToken, cliMeta._oauthConfig);
      const info = await fetchTokenInfoFn(tokenObj.token);
      if (!info.email) {
        return { ok: false, message: '无法识别当前 CLI 账号邮箱。' };
      }
      if (started !== generation) throw new Error('账号状态已变化，请重新导入。');
      const meta = store.listAccounts();
      const existing = meta.accounts.find((a) => a.email.toLowerCase() === info.email.trim().toLowerCase());
      const token = bindingToken(tokenObj, existing);
      const current = readCliKeyringFn(cliMeta.path, { strict: true });
      if (current?.token !== rawToken.token || current?.refresh_token !== rawToken.refresh_token) {
        throw new Error('CLI 登录账号已变化，请重新导入。');
      }
      // Imported sessions already belong to the signed-in CLI identity.
      const commit = () => store.upsertAccount({
        email: info.email,
        alias,
        planLabel,
        monthlyQuotaCu,
        resetDay,
        ...existing,
        tokenObj: token,
        setActive: true,
      });
      const account = token === rawToken ? commit().account
        : commitWithCli(cliMeta.path, existing?.id, existing?.id, token, commit).result.account;
      invalidateMetrics();
      return {
        ok: true,
        account,
        message: `已导入本机 CLI 当前账号：${account.alias}（${account.email}）`,
      };
    } catch (err) {
      return { ok: false, message: `导入失败：${err?.message || String(err)}` };
    }
  }

  async function switchActiveAccount({ accountId, confirmIfActive = false } = {}) {
    if (!accountId) {
      return { ok: false, message: '缺少目标账号 ID。' };
    }
    const meta = store.listAccounts();
    const target = meta.accounts.find((a) => a.id === accountId);
    if (!target) {
      return { ok: false, message: '目标账号不存在。' };
    }
    if (meta.activeAccountId === target.id) {
      return { ok: true, outcome: 'alreadyActive', message: `${target.alias} 已是当前活跃账号。` };
    }

    const prevId = meta.activeAccountId;
    const prevAccount = prevId ? meta.accounts.find((a) => a.id === prevId) : null;
    const cliMeta = getCliMeta(false);
    let observation = metricsCache.byAccountId[prevId];
    if (prevId && confirmIfActive !== true && (!observation || nowFn() - observation.fetchedAt >= METRICS_TTL_MS)) {
      const started = generation;
      observation = await refreshAccountMetrics(prevId, cliMeta._oauthConfig);
      if (generation !== started || store.listAccounts().activeAccountId !== prevId) {
        return { ok: false, message: '账号状态已变化，请重新切换。' };
      }
    }
    const unknown = !observation?.live || observation.error || observation.live.assignmentsError;
    const activeCount = observation?.live?.assignmentsCount ?? 0;

    if (prevId && (activeCount > 0 || unknown || observation.live.burnRateHourly > 0) && confirmIfActive !== true) {
      return {
        ok: false,
        outcome: 'activeSessionsWarning',
        activeCount,
        prevAlias: prevAccount?.alias || '当前账号',
        targetAlias: target.alias,
        message: unknown ? '无法确认旧号是否仍在计费，确认仍要切换？'
          : `旧账号仍${activeCount ? `有 ${activeCount} 个运行中的实例` : '在消耗 CU'}。切号后旧号将继续运行，确认切换？`,
      };
    }

    let targetToken;
    try {
      targetToken = store.getToken(target.id);
    } catch (err) {
      return { ok: false, message: `读取目标账号凭据失败：${err.message}` };
    }
    if (!targetToken) {
      return { ok: false, message: '目标账号缺少授权令牌，请重新绑定。' };
    }

    // Preserve any refreshed token that external `colab` CLI commands wrote to keyring for prevAccount
    if (prevId && cliMeta.path) {
      try {
        const currentKeyring = readCliKeyringFn(cliMeta.path);
        if (currentKeyring?.refresh_token) {
          const prevSaved = store.getToken(prevId);
          if (prevSaved?.refresh_token === currentKeyring.refresh_token) {
            store.setToken(prevId, currentKeyring);
          }
        }
      } catch {
        // Non-fatal
      }
    }

    let cliSync;
    try {
      ({ cliSync } = commitWithCli(cliMeta.path, prevId, target.id, targetToken, () => store.setActiveAccountId(target.id)));
    } catch (err) {
      return { ok: false, message: `切换失败：${err.message}` };
    }
    metaCache = { at: 0, value: null };
    return {
      ok: true,
      outcome: 'switched',
      activeAccountId: target.id,
      cliSync,
      message: `已切换至「${target.alias}」（${target.email}）${cliMeta.path ? '，本机 colab CLI 已同步生效' : ''}`,
    };
  }

  function updateAccount(payload = {}) {
    if (!payload.accountId) {
      return { ok: false, message: '缺少账号 ID。' };
    }
    const updated = store.updateAccountMeta(payload.accountId, payload);
    if (!updated) {
      return { ok: false, message: '账号不存在。' };
    }
    return { ok: true, account: updated, message: `已保存「${updated.alias}」配置` };
  }

  function removeAccount({ accountId, confirm = false } = {}) {
    if (confirm !== true) {
      return { ok: false, outcome: 'confirmationRequired', message: '缺少确认参数，已拦截删除。' };
    }
    const prevMeta = store.listAccounts();
    const target = prevMeta.accounts.find((a) => a.id === accountId);
    if (!target) {
      return { ok: false, message: '账号不存在。' };
    }
    const wasActive = prevMeta.activeAccountId === accountId;
    const next = wasActive && prevMeta.accounts.find((a) => a.id !== accountId);
    let activeAccountId;
    try {
      const path = next && getCliMeta(false).path;
      const token = path && store.getToken(next.id);
      if (path && !token) throw new Error('接替账号缺少授权令牌。');
      const { result } = commitWithCli(path, accountId, next?.id, token, () => store.removeAccount(accountId));
      activeAccountId = result.activeAccountId;
    } catch (err) {
      return { ok: false, message: `解绑失败：${err.message}` };
    }
    invalidateMetrics();
    metaCache = { at: 0, value: null };
    return {
      ok: true,
      activeAccountId,
      message: `已解绑账号「${target.alias}」（${target.email}）${wasActive && !next ? '，保留本机 CLI 登录状态' : ''}`,
    };
  }

  async function stopSession(payload = {}) {
    const { accountId, endpoint, stopAll, confirm } = payload;
    if (confirm !== true) {
      return { ok: false, outcome: 'confirmationRequired', message: '缺少显式确认参数（confirm: true），已拦截停止操作。' };
    }
    const hasAll = Object.hasOwn(payload, 'stopAll');
    if ((hasAll && (typeof stopAll !== 'boolean' || Object.hasOwn(payload, 'endpoint'))) ||
        (stopAll !== true && (typeof endpoint !== 'string' || !endpoint.trim()))) {
      return { ok: false, message: '请单独指定会话 endpoint，或使用布尔值 stopAll: true。' };
    }
    const acct = store.getAccount(accountId);
    if (!acct) {
      return { ok: false, message: '账号不存在。' };
    }
    const tokenObj = store.getToken(accountId);
    if (!tokenObj) {
      return { ok: false, message: '该账号缺少授权令牌。' };
    }

    const cliMeta = getCliMeta(false);
    const clientConfig = cliMeta._oauthConfig;

    let endpoints = [];
    const started = generation;
    const changed = { ok: false, message: '账号或会话状态已变化，请刷新后重试。' };
    if (stopAll === true) {
      let live;
      try {
        live = await fetchMetricsFn(tokenObj, clientConfig);
      } catch {
        return { ok: false, message: '会话列表查询失败，已取消全停。' };
      }
      if (started !== generation) return changed;
      if (live.updatedToken) store.setToken(accountId, live.updatedToken);
      endpoints = [...new Set((live.assignments || []).map((a) => a.endpoint)
        .filter((ep) => typeof ep === 'string' && ep.trim()))];
      if (live.assignmentsError || live.assignmentsCount > endpoints.length) {
        return { ok: false, message: '会话列表查询失败或不完整，已取消全停。' };
      }
      if (endpoints.length === 0) {
        invalidateMetrics();
        return { ok: true, stoppedCount: 0, message: `「${acct.alias}」当前没有活跃会话。` };
      }
    } else {
      endpoints = [endpoint];
    }

    let currentTok = store.getToken(accountId) || tokenObj;
    const stopped = [];
    const errors = [];
    for (const ep of endpoints) {
      if (started !== generation) return changed;
      try {
        const res = await stopAssignFn(currentTok, clientConfig, ep);
        if (started !== generation) return changed;
        if (res.updatedToken) {
          currentTok = res.updatedToken;
          store.setToken(accountId, currentTok);
        }
        stopped.push(ep);
      } catch (err) {
        errors.push(`${ep}: ${err?.message || String(err)}`);
      }
    }

    invalidateMetrics();
    if (errors.length > 0 && stopped.length === 0) {
      return { ok: false, message: `停止会话失败：${errors.join('；')}` };
    }
    return {
      ok: errors.length === 0,
      stoppedCount: stopped.length,
      errors,
      message:
        errors.length > 0
          ? `已停止 ${stopped.length} 个会话，另有 ${errors.length} 个失败`
          : `已安全停止 ${stopped.length} 个 Colab 运行时会话`,
    };
  }

  async function checkCliUpdate() {
    metaCache = { at: 0, value: null };
    const cliMeta = getCliMeta(true);
    const pypi = await refreshPyPiVersion(true);
    const updateAvailable = Boolean(
      cliMeta.version &&
      pypi.latestVersion &&
      compareVersions(pypi.latestVersion, cliMeta.version) > 0
    );
    return {
      ok: !pypi.error,
      currentVersion: cliMeta.version,
      latestVersion: pypi.latestVersion,
      updateAvailable,
      message: pypi.error
        ? `检查官方更新失败：${pypi.error}`
        : updateAvailable
          ? `发现官方新版 google-colab-cli v${pypi.latestVersion}（当前 v${cliMeta.version}）`
          : `当前已是最新官方版本（v${cliMeta.version || pypi.latestVersion || '未知'}）`,
    };
  }

  async function upgradeCli({ confirm = false } = {}) {
    if (confirm !== true) {
      return { ok: false, outcome: 'confirmationRequired', message: '请确认后执行官方 CLI 升级。' };
    }
    const cliMeta = getCliMeta(false);
    const res = await upgradeCliFn({ ...locatorOptions, colabPath: cliMeta.path });
    metaCache = { at: 0, value: null };
    return res;
  }

  async function openExternalUrl({ url } = {}) {
    if (!isAllowedExternalUrl(url)) return { ok: false, message: '不允许打开非白名单外链。' };
    return openUrlFn(new URL(url).href);
  }

  return {
    getStatus,
    startAuthFlow,
    completeAuthFlow,
    importActiveCliAccount,
    switchActiveAccount,
    updateAccount,
    removeAccount,
    stopSession,
    checkCliUpdate,
    upgradeCli,
    openExternalUrl,
    shutdown: invalidateMetrics,
  };
}

export function registerMonitorRoutes(app, ResponseCtor, service) {
  app.page('/', () => {
    const html = readFileSync(HTML_PATH, 'utf8');
    return new ResponseCtor(html, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: NO_STORE_HEADERS,
    });
  });

  app.api(
    '/api/status',
    async (params) => {
      const force = params?.force === '1' || params?.force === 'true' || params?.force === true;
      return service.getStatus({ force });
    },
    'GET'
  );

  app.api('/api/refresh', async () => service.getStatus({ force: true }), 'POST');
  app.api('/api/auth/start', async () => service.startAuthFlow(), 'POST');
  app.api('/api/auth/complete', async (data) => service.completeAuthFlow(data || {}), 'POST');
  app.api('/api/accounts/import-active', async (data) => service.importActiveCliAccount(data || {}), 'POST');
  app.api('/api/accounts/switch', async (data) => service.switchActiveAccount(data || {}), 'POST');
  app.api('/api/accounts/update', async (data) => service.updateAccount(data || {}), 'POST');
  app.api('/api/accounts/remove', async (data) => service.removeAccount(data || {}), 'POST');
  app.api('/api/sessions/stop', async (data) => service.stopSession(data || {}), 'POST');
  app.api('/api/cli/check-update', async () => service.checkCliUpdate(), 'POST');
  app.api('/api/cli/upgrade', async (data) => service.upgradeCli(data || {}), 'POST');
  app.api('/api/open-url', async (data) => service.openExternalUrl(data || {}), 'POST');
}

async function loadSidecarSdk() {
  try {
    return await import('sidecar_sdk');
  } catch {
    const fallbackPaths = [
      join(homedir(), '.gemini', 'config', 'node_modules', 'sidecar_sdk', 'index.mjs'),
      join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'),
    ];
    for (const p of fallbackPaths) {
      if (existsSync(p)) {
        return await import(pathToFileURL(p).href);
      }
    }
    throw new Error('Cannot locate sidecar_sdk');
  }
}

function startHostWatchdog(lsAddress, onShutdown) {
  if (!lsAddress) return () => {};
  const url = /^https?:\/\//i.test(lsAddress)
    ? `${lsAddress.replace(/\/+$/, '')}/healthz`
    : `http://${lsAddress}/healthz`;
  let failures = 0;
  const timer = setInterval(async () => {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) {
        failures = 0;
        return;
      }
      failures++;
    } catch {
      failures++;
    }
    if (failures >= 3) {
      clearInterval(timer);
      onShutdown();
    }
  }, 5000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function startStandalone(port = 43220, deps = {}) {
  const source = deps.store || createAccountStore();
  const meta = structuredClone(source.listAccounts());
  const tokens = new Map();
  const service = createMonitorService({ ...deps, readOnly: true, store: {
    listAccounts: () => meta,
    getToken: (id) => tokens.has(id) ? tokens.get(id) : source.getToken(id),
    setToken: (id, token) => tokens.set(id, token),
    recordBalanceObservation(id, balance) {
      const account = meta.accounts.find((a) => a.id === id);
      if (account && Number.isFinite(balance)) account.lastKnownBalance = balance;
    },
  } });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${server.address().port}`);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE_HEADERS });
      res.end(readFileSync(HTML_PATH, 'utf8'));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end('window.sidecar = { fetch: (u, o) => fetch(u, o) };');
      return;
    }

    req.resume();
    req.on('end', async () => {
      try {
        const origin = String(req.headers.origin || '');
        const isLoopbackOrigin =
          !origin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin);
        if (req.method !== 'GET' && !isLoopbackOrigin) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin write request' }));
          return;
        }
        const jsonOut = (obj, code = 200) => {
          res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE_HEADERS });
          res.end(JSON.stringify(obj));
        };

        if (req.method === 'GET' && url.pathname === '/api/status') {
          return jsonOut(await service.getStatus({ force: url.searchParams.get('force') === '1' }));
        }
        if (req.method === 'POST' && url.pathname === '/api/refresh') {
          return jsonOut(await service.getStatus({ force: true }));
        }
        if (req.method === 'POST' && url.pathname === '/api/cli/check-update') {
          return jsonOut(await service.checkCliUpdate());
        }
        if (req.method === 'POST' && [
          '/api/open-url',
          '/api/auth/start',
          '/api/auth/complete',
          '/api/accounts/import-active',
          '/api/accounts/switch',
          '/api/accounts/update',
          '/api/accounts/remove',
          '/api/sessions/stop',
          '/api/cli/upgrade',
        ].includes(url.pathname)) {
          return jsonOut(
            { ok: false, outcome: 'standaloneReadOnly', message: '独立预览模式默认只读，请在 Antigravity 侧边栏面板中执行写操作。' },
            403
          );
        }

        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  });

  return server.listen(port, '127.0.0.1', () => {
    console.log(`[colab-monitor standalone] http://127.0.0.1:${server.address().port}`);
  });
}

async function startSidecar() {
  if (process.argv.includes('--standalone')) {
    const portIdx = process.argv.indexOf('--port');
    const port = portIdx >= 0 ? Number(process.argv[portIdx + 1]) || 43220 : 43220;
    await startStandalone(port);
    return;
  }

  const { SidecarApp, Response } = await loadSidecarSdk();
  const app = new SidecarApp();
  const service = createMonitorService();
  registerMonitorRoutes(app, Response, service);

  let closing = false;
  let stopWatchdog = () => {};
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    stopWatchdog();
    service.shutdown();
    try {
      await app.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  stopWatchdog = startHostWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);

  await app.run();
}

const isEntry =
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isEntry) {
  startSidecar().catch((err) => {
    console.error('[local-colab-cli sidecar] failed:', err?.message || err);
    process.exit(1);
  });
}
