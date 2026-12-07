import { createHash, randomBytes } from 'node:crypto';
import { httpRequest } from './http-client.mjs';

export const COLAB_DOMAIN = 'https://colab.research.google.com';
export const REMOTE_REDIRECT_URI =
  'https://sdk.cloud.google.com/applicationdefaultauthcode.html';

export const PUBLIC_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/colaboratory',
  'https://www.googleapis.com/auth/drive.file',
];

export function trustedTokenUri(uri = 'https://oauth2.googleapis.com/token') {
  if (uri !== 'https://oauth2.googleapis.com/token' && uri !== 'https://accounts.google.com/o/oauth2/token') {
    throw new Error('OAuth token_uri 必须是受信任的 Google 令牌端点。');
  }
  return uri;
}

const XSSI_PREFIX = ")]}'\n";

function base64Url(buf) {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function stripXssiPrefix(text) {
  if (typeof text !== 'string') return '';
  return text.startsWith(XSSI_PREFIX) ? text.slice(XSSI_PREFIX.length) : text;
}

/**
 * Create a PKCE-protected Google OAuth2 remote copy-paste authorization session
 * identical to `google-colab-cli`'s `_run_remote_flow()`.
 */
export function createRemoteAuthSession(clientConfig) {
  if (!clientConfig?.client_id) {
    throw new Error('缺少 google-colab-cli 的 OAuth client_config（请先确认已安装 google-colab-cli）。');
  }
  const sessionId = randomBytes(12).toString('hex');
  const codeVerifier = base64Url(randomBytes(32));
  const codeChallenge = base64Url(createHash('sha256').update(codeVerifier).digest());
  const state = base64Url(randomBytes(16));

  const authUri = clientConfig.auth_uri || 'https://accounts.google.com/o/oauth2/auth';
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientConfig.client_id,
    redirect_uri: REMOTE_REDIRECT_URI,
    scope: PUBLIC_SCOPES.join(' '),
    state,
    prompt: 'consent',
    access_type: 'offline',
    token_usage: 'remote',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return {
    sessionId,
    authUrl: `${authUri}?${params.toString()}`,
    codeVerifier,
    state,
    createdAt: Date.now(),
  };
}

/**
 * Exchange the user-pasted Google authorization code for a google-colab-cli compatible OAuth2 token JSON.
 */
export async function exchangeAuthCode(clientConfig, { code, codeVerifier }, deps = {}) {
  const reqFn = deps.httpRequest || httpRequest;
  const cleanCode = String(code || '').trim();
  if (!cleanCode) {
    throw new Error('授权码不能为空');
  }

  const tokenUri = trustedTokenUri(clientConfig.token_uri);
  const form = new URLSearchParams({
    code: cleanCode,
    client_id: clientConfig.client_id,
    client_secret: clientConfig.client_secret || '',
    redirect_uri: REMOTE_REDIRECT_URI,
    grant_type: 'authorization_code',
  });
  if (codeVerifier) {
    form.set('code_verifier', codeVerifier);
  }

  const res = await reqFn(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    timeoutMs: 15_000,
  });

  let data = null;
  try {
    data = res.json();
  } catch {
    // non-json
  }
  if (!res.ok || !data?.access_token) {
    const desc = data?.error_description || data?.error || res.text.slice(0, 180);
    throw new Error(`换取 OAuth Token 失败（HTTP ${res.status}）：${desc}`);
  }

  const expiresIn = Number(data.expires_in) || 3500;
  const expiryIso = new Date(Date.now() + expiresIn * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const grantedScopes = typeof data.scope === 'string' && data.scope.trim()
    ? data.scope.trim().split(/\s+/)
    : PUBLIC_SCOPES;

  return {
    token: data.access_token,
    refresh_token: data.refresh_token || null,
    token_uri: tokenUri,
    client_id: clientConfig.client_id,
    client_secret: clientConfig.client_secret || '',
    scopes: grantedScopes,
    expiry: expiryIso,
  };
}

export function isTokenExpired(tokenObj, skewMs = 120_000) {
  if (!tokenObj?.token) return true;
  if (!tokenObj.expiry) return false;
  const expMs = Date.parse(tokenObj.expiry);
  if (!Number.isFinite(expMs)) return true;
  return Date.now() + skewMs >= expMs;
}

export async function refreshOAuthToken(tokenObj, clientConfig = null, deps = {}) {
  const reqFn = deps.httpRequest || httpRequest;
  const refreshToken = tokenObj?.refresh_token;
  if (!refreshToken) {
    throw new Error('缺少 refresh_token，请重新绑定该账号。');
  }

  const tokenUri = trustedTokenUri(tokenObj.token_uri ?? clientConfig?.token_uri);
  const clientId = tokenObj.client_id || clientConfig?.client_id;
  const clientSecret = tokenObj.client_secret ?? clientConfig?.client_secret ?? '';

  if (!clientId) {
    throw new Error('缺少 OAuth client_id，无法刷新令牌。');
  }

  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await reqFn(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    timeoutMs: 15_000,
  });

  let data = null;
  try {
    data = res.json();
  } catch {
    // ignore
  }
  if (!res.ok || !data?.access_token) {
    const desc = data?.error_description || data?.error || res.text.slice(0, 180);
    throw new Error(`刷新 Token 失败（HTTP ${res.status}）：${desc}`);
  }

  const expiresIn = Number(data.expires_in) || 3500;
  const expiryIso = new Date(Date.now() + expiresIn * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    ...tokenObj,
    token: data.access_token,
    refresh_token: data.refresh_token || refreshToken,
    token_uri: tokenUri,
    client_id: clientId,
    client_secret: clientSecret,
    expiry: expiryIso,
  };
}

export async function ensureFreshToken(tokenObj, clientConfig = null, deps = {}) {
  trustedTokenUri(tokenObj?.token_uri ?? clientConfig?.token_uri);
  if (!isTokenExpired(tokenObj)) {
    return { tokenObj, refreshed: false };
  }
  const updated = await refreshOAuthToken(tokenObj, clientConfig, deps);
  return { tokenObj: updated, refreshed: true };
}

export async function fetchTokenInfo(accessToken, deps = {}) {
  const reqFn = deps.httpRequest || httpRequest;
  const res = await reqFn('https://openidconnect.googleapis.com/v1/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    timeoutMs: 10_000,
  });
  if (!res.ok) {
    throw new Error(`账号身份查询失败（HTTP ${res.status}）`);
  }
  const info = res.json();
  return {
    email: info.email || null,
    expiresIn: Number(info.expires_in) || 0,
    scopes: String(info.scope || '').split(/\s+/).filter(Boolean),
  };
}

function mapVariantLabel(v) {
  if (v === 1 || v === 'GPU') return 'GPU';
  if (v === 2 || v === 'TPU') return 'TPU';
  return 'CPU';
}

function mapShapeLabel(shape) {
  if (shape === 1 || shape === 'HIGH_RAM' || shape === 'SHAPE_HIGHMEM') return 'High-RAM';
  return 'Standard';
}

function mapHardwareLabel(accelerator) {
  const val = String(accelerator || 'NONE').toUpperCase();
  return val === 'NONE' || !val ? 'CPU' : val;
}

export function buildConnectUrl(endpoint, host = COLAB_DOMAIN) {
  const cleanHost = host.replace(/\/+$/, '');
  const backendPath = `/tun/m/${endpoint}`;
  const dbu = encodeURIComponent(backendPath);
  return `${cleanHost}/notebooks/empty.ipynb?dbu=${dbu}#datalabBackendUrl=${cleanHost}${backendPath}`;
}

export function parseCcuInfoPayload(rawText) {
  const cleaned = stripXssiPrefix(rawText);
  const data = JSON.parse(cleaned);
  const balance = data?.currentBalance ?? data?.paidComputeUnitsBalance;
  const burnRateHourly = data?.consumptionRateHourly;
  const assignmentsCount = data?.assignmentsCount;
  if (![balance, burnRateHourly, assignmentsCount].every(Number.isFinite) ||
      !Number.isInteger(assignmentsCount) || assignmentsCount < 0) {
    throw new Error('ccu-info 缺少有效的余额、消耗速率或会话数量。');
  }
  return { balance, burnRateHourly, assignmentsCount };
}

export function parseAssignmentsPayload(rawText) {
  const cleaned = stripXssiPrefix(rawText);
  const data = JSON.parse(cleaned);
  const list = data?.assignments;
  if (!Array.isArray(list)) throw new Error('会话列表格式无效');
  return list.map((a) => ({
    endpoint: a.endpoint,
    accelerator: mapHardwareLabel(a.accelerator),
    variant: mapVariantLabel(a.variant),
    machineShape: mapShapeLabel(a.machineShape),
    connectUrl: a.endpoint ? buildConnectUrl(a.endpoint) : null,
  }));
}

async function colabAuthorizedRequest(tokenObj, clientConfig, path, options = {}, deps = {}) {
  const reqFn = deps.httpRequest || httpRequest;
  let { tokenObj: activeToken, refreshed } = await ensureFreshToken(tokenObj, clientConfig, deps);

  if (refreshed) options.onTokenRefresh?.(activeToken);
  const runOnce = async (tok) => {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${COLAB_DOMAIN}${path}${sep}authuser=0`;
    return reqFn(url, {
      method: options.method || 'GET',
      headers: {
        Accept: 'application/json',
        'X-Colab-Client-Agent': 'colab-cli',
        Authorization: `Bearer ${tok.token}`,
        ...(options.headers || {}),
      },
      body: options.body ?? null,
      timeoutMs: options.timeoutMs || 15_000,
    });
  };

  let res = await runOnce(activeToken);
  if (res.status === 401 && activeToken.refresh_token) {
    activeToken = await refreshOAuthToken(activeToken, clientConfig, deps);
    refreshed = true;
    options.onTokenRefresh?.(activeToken);
    res = await runOnce(activeToken);
  }
  return { res, tokenObj: activeToken, refreshed };
}

/**
 * Fetch live CU balance, burn rate, and active VM assignments for a single account
 * without touching google-colab-cli's active OS keyring slot.
 */
export async function fetchAccountLiveMetrics(tokenObj, clientConfig = null, deps = {}) {
  const ccuOut = await colabAuthorizedRequest(tokenObj, clientConfig, '/tun/m/ccu-info', {}, deps);
  if (!ccuOut.res.ok) {
    throw new Error(`Colab ccu-info 请求失败（HTTP ${ccuOut.res.status}）`);
  }
  const ccu = parseCcuInfoPayload(ccuOut.res.text);

  let updatedToken = ccuOut.refreshed ? ccuOut.tokenObj : null;
  let assignments = [];
  let assignmentsError = null;
  try {
    const assignOut = await colabAuthorizedRequest(
      ccuOut.tokenObj,
      clientConfig,
      '/tun/m/assignments',
      { onTokenRefresh: (token) => { updatedToken = token; } },
      deps
    );
    if (assignOut.res.ok) {
      assignments = parseAssignmentsPayload(assignOut.res.text);
    } else {
      assignmentsError = `HTTP ${assignOut.res.status}`;
    }
  } catch (err) {
    assignmentsError = err.message;
  }

  const estimatedHoursLeft =
    ccu.burnRateHourly > 0 ? Math.round((ccu.balance / ccu.burnRateHourly) * 10) / 10 : null;

  return {
    balance: Math.round(ccu.balance * 100) / 100,
    burnRateHourly: Math.round(ccu.burnRateHourly * 100) / 100,
    assignmentsCount: Math.max(ccu.assignmentsCount, assignments.length),
    estimatedHoursLeft,
    assignments,
    assignmentsError,
    updatedToken,
  };
}

/**
 * Safely terminate a running Colab VM assignment using the exact 2-step XSRF protocol
 * from `colab_cli/client.py#unassign`.
 */
export async function stopAssignment(tokenObj, clientConfig, endpoint, deps = {}) {
  if (!endpoint) throw new Error('缺少会话 endpoint');
  const safeEndpoint = encodeURIComponent(endpoint);
  const path = `/tun/m/unassign/${safeEndpoint}`;

  const step1 = await colabAuthorizedRequest(tokenObj, clientConfig, path, { method: 'GET' }, deps);
  if (!step1.res.ok) {
    throw new Error(`获取停止会话令牌失败（HTTP ${step1.res.status}）`);
  }
  const xsrfData = JSON.parse(stripXssiPrefix(step1.res.text));
  if (!xsrfData?.token) {
    throw new Error('Colab 未返回 XSRF 停止令牌');
  }

  const step2 = await colabAuthorizedRequest(
    step1.tokenObj,
    clientConfig,
    path,
    {
      method: 'POST',
      headers: { 'X-Goog-Colab-Token': xsrfData.token },
      body: '{}',
    },
    deps
  );
  if (!step2.res.ok) {
    throw new Error(`停止会话失败（HTTP ${step2.res.status}）`);
  }

  return {
    ok: true,
    endpoint,
    updatedToken: step1.refreshed || step2.refreshed ? step2.tokenObj : null,
  };
}

export function normalizeResetDay(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val !== 'number' && !(typeof val === 'string' && /^\d{1,2}$/.test(val.trim()))) return null;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  return n;
}

export function normalizeIsoDate(val) {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const date = new Date(`${trimmed}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === trimmed ? trimmed : null;
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function makeLocalMidnight(year, monthIndex, day) {
  const clamped = Math.min(day, daysInMonth(year, monthIndex));
  return new Date(year, monthIndex, clamped, 0, 0, 0, 0);
}

/**
 * Compute monthly CU grant countdown & 90-day expiry context from an account's configured resetDay (1-31).
 */
export function computeRefreshCycle({ resetDay = null, subscriptionEnd = null, nowMs = Date.now() } = {}) {
  resetDay = normalizeResetDay(resetDay);
  subscriptionEnd = normalizeIsoDate(subscriptionEnd);
  const now = new Date(nowMs);
  const result = {
    configured: resetDay !== null,
    resetDay: resetDay || null,
    nextResetAt: null,
    nextResetDate: null,
    daysUntilReset: null,
    hoursUntilReset: null,
    lastResetDate: null,
    unitExpiryDaysNote: 90,
    subscriptionEnd: subscriptionEnd || null,
    daysUntilSubEnd: null,
  };

  if (subscriptionEnd) {
    const endMs = new Date(`${subscriptionEnd}T23:59:59`).getTime();
    if (Number.isFinite(endMs)) {
      result.daysUntilSubEnd = Math.ceil((endMs - nowMs) / 86_400_000);
    }
  }

  if (!result.configured) return result;

  const year = now.getFullYear();
  const month = now.getMonth();
  let nextDate = makeLocalMidnight(year, month, resetDay);
  let prevDate;

  if (nextDate.getTime() <= nowMs) {
    prevDate = nextDate;
    nextDate = makeLocalMidnight(year, month + 1, resetDay);
  } else {
    prevDate = makeLocalMidnight(year, month - 1, resetDay);
  }

  const diffMs = Math.max(0, nextDate.getTime() - nowMs);
  const fmt = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  result.nextResetAt = nextDate.getTime();
  result.nextResetDate = fmt(nextDate);
  result.lastResetDate = fmt(prevDate);
  const calendarDay = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  result.daysUntilReset = calendarDay(nextDate) - calendarDay(now);
  result.hoursUntilReset = Math.ceil(diffMs / 3_600_000);
  return result;
}
