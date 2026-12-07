import { execFileSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { gunzipSync, inflateSync } from 'node:zlib';

const PROXY_CACHE_TTL_MS = 60_000;
let winProxyCache = { at: 0, value: null };

/**
 * Parse a proxy server string from env or Windows WinINet registry.
 * Supports:
 *   - "http://127.0.0.1:7897"
 *   - "127.0.0.1:7897"
 *   - "http=127.0.0.1:7897;https=127.0.0.1:7897"
 */
export function parseProxyString(raw, targetProtocol = 'https:') {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let chosen = trimmed;
  if (/^(?:http|https|socks)=/i.test(trimmed)) {
    const entries = {};
    for (const part of trimmed.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx + 1).trim();
      if (val) entries[key] = val;
    }
    const want = targetProtocol.replace(':', '').toLowerCase();
    chosen = entries[want] || entries.https || entries.http || '';
    if (!chosen) return null;
  }

  if (/^socks/i.test(chosen)) return null;
  const withScheme = /^https?:\/\//i.test(chosen) ? chosen : `http://${chosen}`;
  try {
    const u = new URL(withScheme);
    if (!u.hostname) return null;
    return {
      href: u.href.replace(/\/$/, ''),
      protocol: u.protocol,
      hostname: u.hostname,
      port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
      auth: u.username || u.password
        ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`
        : null,
    };
  } catch {
    return null;
  }
}

export function isBypassedHost(hostname, noProxyList, port) {
  if (!hostname || !noProxyList) return false;
  const host = hostname.toLowerCase();
  const entries = String(noProxyList)
    .split(/[,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const rule of entries) {
    const match = rule.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
    if (match && Number(match[2]) !== Number(port)) continue;
    const entry = match ? match[1] : rule;
    if (entry === '*') return true;
    if (entry === '<local>' && !host.includes('.')) return true;
    const clean = entry.replace(/^\*\.?/, '').replace(/^\./, '');
    if (!clean) continue;
    if (host === clean || host.endsWith(`.${clean}`)) return true;
  }
  return false;
}

function readWindowsProxy() {
  if (process.platform !== 'win32') return null;
  const now = Date.now();
  if (winProxyCache.value !== null && now - winProxyCache.at < PROXY_CACHE_TTL_MS) {
    return winProxyCache.value;
  }
  try {
    const out = execFileSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2500,
        windowsHide: true,
      }
    );
    const enableMatch = out.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/);
    const enabled = enableMatch ? parseInt(enableMatch[1], 16) === 1 : false;
    const serverMatch = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/);
    const overrideMatch = out.match(/ProxyOverride\s+REG_SZ\s+([^\r\n]+)/);
    const value = enabled && serverMatch
      ? {
          server: serverMatch[1].trim(),
          override: overrideMatch ? overrideMatch[1].trim() : '',
        }
      : { server: '', override: '' };
    winProxyCache = { at: now, value };
    return value;
  } catch {
    winProxyCache = { at: now, value: { server: '', override: '' } };
    return winProxyCache.value;
  }
}

export function resolveProxyForUrl(targetUrl, env = process.env) {
  const urlObj = typeof targetUrl === 'string' ? new URL(targetUrl) : targetUrl;
  const port = urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80);
  const noProxy = env.NO_PROXY || env.no_proxy || '';
  if (isBypassedHost(urlObj.hostname, noProxy, port)) return null;

  const envProxy =
    urlObj.protocol === 'https:'
      ? env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
      : env.HTTP_PROXY || env.http_proxy;

  if (envProxy) {
    return parseProxyString(envProxy, urlObj.protocol);
  }

  const winProxy = readWindowsProxy();
  if (winProxy?.server && !isBypassedHost(urlObj.hostname, winProxy.override, port)) {
    return parseProxyString(winProxy.server, urlObj.protocol);
  }

  return null;
}

function decodeResponseBuffer(buf, contentEncoding, maxResponseBytes) {
  const enc = String(contentEncoding || '').toLowerCase().trim();
  if (enc === 'gzip' || enc === 'x-gzip') {
    return gunzipSync(buf, { maxOutputLength: maxResponseBytes }).toString('utf8');
  }
  if (enc === 'deflate') {
    return inflateSync(buf, { maxOutputLength: maxResponseBytes }).toString('utf8');
  }
  return buf.toString('utf8');
}

function sendSingleRequest(urlObj, { method, headers, payload, deadline, maxResponseBytes, proxy }) {
  const timeoutMs = deadline - Date.now();
  if (timeoutMs <= 0) throw new Error('请求超过总时限');
  const isHttps = urlObj.protocol === 'https:';
  const transport = isHttps ? https : http;

  const agent = proxy
    ? new transport.Agent({
        keepAlive: false,
        proxyEnv: isHttps
          ? { HTTPS_PROXY: proxy.href }
          : { HTTP_PROXY: proxy.href },
      })
    : false;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const req = transport.request(
      urlObj,
      {
        method,
        headers,
        agent,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxResponseBytes) {
            const err = new Error('响应体超过大小限制');
            finishErr(err);
            req.destroy(err);
          } else {
            chunks.push(chunk);
          }
        });
        res.on('error', (err) => finishErr(err));
        res.on('end', () => {
          try {
            const rawBuf = Buffer.concat(chunks);
            const text = decodeResponseBuffer(rawBuf, res.headers['content-encoding'], maxResponseBytes);
            const status = res.statusCode || 0;
            if (Date.now() >= deadline) throw new Error('请求超过总时限');
            finishOk({
              status,
              ok: status >= 200 && status < 300,
              headers: res.headers,
              text,
              json() {
                return JSON.parse(text);
              },
            });
          } catch (err) {
            finishErr(err);
          }
        });
        res.on('close', () => {
          if (!settled) {
            const err = new Error(`Connection closed prematurely (${urlObj.hostname})`);
            err.code = 'ECONNRESET';
            finishErr(err);
          }
        });
      }
    );

    timer = setTimeout(() => {
      const err = new Error('请求超过总时限');
      finishErr(err);
      req.destroy(err);
      if (agent) agent.destroy();
    }, timeoutMs);
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms: ${urlObj.hostname}`));
    });
    req.on('error', (err) => finishErr(err));

    if (payload != null) {
      req.write(payload);
    }
    req.end();
  });
}

/**
 * Perform an HTTP/HTTPS request with automatic env + Windows WinINet proxy support,
 * gzip decoding, strict stream-error settlement, and 1 retry on transient GET resets.
 */
export async function httpRequest(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    timeoutMs = 15_000,
    maxResponseBytes = 10 * 1024 * 1024,
    env = process.env,
  } = options;

  const deadline = Date.now() + timeoutMs;
  const urlObj = new URL(url);
  const proxy = resolveProxyForUrl(urlObj, env);

  const reqHeaders = { ...headers };
  if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'accept-encoding')) {
    reqHeaders['Accept-Encoding'] = 'gzip';
  }

  let payload = body;
  if (payload != null && !Buffer.isBuffer(payload) && typeof payload !== 'string') {
    payload = JSON.stringify(payload);
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      reqHeaders['Content-Type'] = 'application/json';
    }
  }
  if (payload != null) {
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
    payload = buf;
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['Content-Length'] = String(buf.length);
    }
  } else if (method.toUpperCase() === 'POST') {
    reqHeaders['Content-Length'] = '0';
  }

  const maxAttempts = method.toUpperCase() === 'GET' ? 2 : 1;
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await sendSingleRequest(urlObj, {
        method,
        headers: reqHeaders,
        payload,
        deadline,
        maxResponseBytes,
        proxy,
      });
    } catch (err) {
      lastErr = err;
      const retryable = err?.code === 'ECONNRESET' || err?.code === 'EPIPE';
      if (!retryable || attempt + 1 >= maxAttempts) {
        throw err;
      }
    }
  }
  throw lastErr;
}
