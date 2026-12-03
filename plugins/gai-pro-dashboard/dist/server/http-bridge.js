import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { POOL_ORDER } from '../shared/defaults.js';
import { StoreCorruptedError, ValidationError } from '../core/store.js';
import { refreshAllCollectors } from '../core/refresh.js';
const SYNC_CORS_ORIGINS = new Set([
    'https://gemini.google.com',
    'https://labs.google',
    'https://flow.google.com',
    'https://aistudio.google.com',
    'https://colab.research.google.com',
]);
export class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function isValidPoolId(id) {
    return POOL_ORDER.includes(id);
}
function safeEqual(a, b) {
    const bufA = Buffer.from(a, 'utf-8');
    const bufB = Buffer.from(b, 'utf-8');
    if (bufA.length !== bufB.length)
        return false;
    return crypto.timingSafeEqual(bufA, bufB);
}
function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader)
        return out;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1)
            continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k)
            out[k] = v;
    }
    return out;
}
export async function readJsonBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > 256 * 1024) {
            throw new HttpError(413, 'Request body exceeds 256 KiB limit');
        }
        chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf-8').trim();
    if (!text)
        return {};
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        throw new HttpError(400, 'Malformed JSON body');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(422, 'JSON body must be an object');
    }
    return parsed;
}
export function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
}
export async function startHttpBridge(options) {
    const requestedPort = options.port ?? 4310;
    const host = options.host ?? '127.0.0.1';
    const { store, htmlPath } = options;
    // Per-process ephemeral UI session & CSRF token for browser dashboard
    const uiSessionSecret = crypto.randomBytes(24).toString('hex');
    const uiCsrfToken = crypto.randomBytes(24).toString('hex');
    let boundPort = requestedPort;
    const isAllowedLoopbackHost = (hostHeader) => {
        if (!hostHeader)
            return false;
        const normalized = hostHeader.toLowerCase();
        return normalized === `127.0.0.1:${boundPort}` || normalized === `localhost:${boundPort}`;
    };
    const isSameOrigin = (origin) => {
        if (!origin)
            return true;
        return origin === `http://127.0.0.1:${boundPort}` || origin === `http://localhost:${boundPort}`;
    };
    const hasValidBearer = (req) => {
        const auth = req.headers.authorization || '';
        if (!auth.startsWith('Bearer '))
            return false;
        const token = auth.slice('Bearer '.length);
        return safeEqual(token, store.getSyncToken());
    };
    const hasValidUiSession = (req) => {
        const cookies = parseCookies(req.headers.cookie);
        const cookieVal = cookies.gai_ui_session || '';
        const csrfHeader = String(req.headers['x-gai-csrf'] || '');
        return safeEqual(cookieVal, uiSessionSecret) && safeEqual(csrfHeader, uiCsrfToken);
    };
    const requireLocalUiOrBearer = (req) => {
        if (!isSameOrigin(req.headers.origin)) {
            throw new HttpError(403, 'Forbidden cross-origin request');
        }
        if (hasValidUiSession(req) || hasValidBearer(req)) {
            return;
        }
        throw new HttpError(401, 'Unauthorized: valid dashboard session or Bearer token required');
    };
    const server = http.createServer(async (req, res) => {
        try {
            // Strict Host header validation to prevent DNS rebinding
            if (!isAllowedLoopbackHost(req.headers.host)) {
                sendJson(res, 403, { error: 'Forbidden Host header' });
                return;
            }
            let url;
            try {
                url = new URL(req.url || '/', `http://${host}:${boundPort}`);
            }
            catch {
                sendJson(res, 400, { error: 'Invalid request URL' });
                return;
            }
            const pathname = url.pathname;
            const origin = req.headers.origin;
            // Route-scoped CORS: only /api/sync/* allows cross-origin requests from allowlisted Google sites
            if (pathname.startsWith('/api/sync/')) {
                if (origin && (SYNC_CORS_ORIGINS.has(origin) || isSameOrigin(origin))) {
                    res.setHeader('Access-Control-Allow-Origin', origin);
                    res.setHeader('Vary', 'Origin');
                    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
                    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
                }
                if (req.method === 'OPTIONS') {
                    res.writeHead(204);
                    res.end();
                    return;
                }
            }
            else if (req.method === 'OPTIONS') {
                res.writeHead(405);
                res.end();
                return;
            }
            // Serve single-file Obsidian Dashboard HTML with strict CSP + HttpOnly session cookie + CSRF meta
            if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
                if (!fs.existsSync(htmlPath)) {
                    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Dashboard HTML not built yet. Run: npm run build');
                    return;
                }
                const rawHtml = fs.readFileSync(htmlPath, 'utf-8');
                const csrfMeta = `<meta name="gai-csrf-token" content="${uiCsrfToken}" />`;
                const html = rawHtml.includes('</head>')
                    ? rawHtml.replace('</head>', `${csrfMeta}</head>`)
                    : `${csrfMeta}${rawHtml}`;
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
                    'Set-Cookie': `gai_ui_session=${uiSessionSecret}; HttpOnly; SameSite=Strict; Path=/`,
                });
                res.end(html);
                return;
            }
            // Health check (minimal non-sensitive info)
            if (req.method === 'GET' && pathname === '/api/health') {
                sendJson(res, 200, { ok: true, service: 'gai-pro-dashboard', port: boundPort });
                return;
            }
            // Full dashboard state (requires authenticated local UI session or Bearer token)
            if (req.method === 'GET' && pathname === '/api/state') {
                requireLocalUiOrBearer(req);
                sendJson(res, 200, store.getSnapshot());
                return;
            }
            // Setup info (requires authenticated local UI session or Bearer token — never anonymous!)
            if (req.method === 'GET' && pathname === '/api/setup') {
                requireLocalUiOrBearer(req);
                const snap = store.getSnapshot();
                const httpStatus = store.getHttpStatus();
                sendJson(res, 200, {
                    httpUrl: httpStatus.url ?? '',
                    httpListening: httpStatus.listening,
                    syncToken: httpStatus.listening ? store.getSyncToken() : '',
                    dataPath: store.getDataPath(),
                    collectors: snap.collectors,
                });
                return;
            }
            // Trigger CLI/OAuth collectors refresh (requires auth)
            if (req.method === 'POST' && pathname === '/api/refresh') {
                requireLocalUiOrBearer(req);
                const snap = await refreshAllCollectors(store);
                sendJson(res, 200, snap);
                return;
            }
            // Claim monthly $10 AI Studio credit (requires auth)
            if (req.method === 'POST' && pathname === '/api/aistudio/claim') {
                requireLocalUiOrBearer(req);
                const body = await readJsonBody(req);
                const amountUsd = body.amountUsd === undefined ? 10 : Number(body.amountUsd);
                const month = typeof body.month === 'string' ? body.month : undefined;
                store.claimMonthlyAiStudioCredit(amountUsd, month);
                sendJson(res, 200, store.getSnapshot());
                return;
            }
            // External authenticated sync endpoint (for Tampermonkey / webhooks)
            if (req.method === 'POST' && pathname.startsWith('/api/sync/')) {
                const poolId = pathname.slice('/api/sync/'.length);
                if (!isValidPoolId(poolId)) {
                    sendJson(res, 400, { error: `Unknown poolId: ${poolId}` });
                    return;
                }
                if (!hasValidBearer(req)) {
                    sendJson(res, 401, { error: 'Unauthorized: invalid or missing Bearer syncToken' });
                    return;
                }
                const body = await readJsonBody(req);
                const patch = {
                    ...(typeof body.remaining === 'number' ? { remaining: body.remaining } : {}),
                    ...(typeof body.total === 'number' ? { total: body.total } : {}),
                    ...(typeof body.secondaryLabel === 'string' ? { secondaryLabel: body.secondaryLabel } : {}),
                    ...(typeof body.resetAt === 'string' || body.resetAt === null
                        ? { resetAt: body.resetAt }
                        : {}),
                    ...(typeof body.note === 'string' ? { note: body.note } : {}),
                    syncMode: 'browser-sync',
                    ...(body.meta && typeof body.meta === 'object'
                        ? { meta: body.meta }
                        : {}),
                };
                const updated = store.updatePool(poolId, patch);
                // Return only the updated pool confirmation (do not leak other pools' private notes)
                sendJson(res, 200, {
                    ok: true,
                    pool: {
                        id: updated.id,
                        remaining: updated.remaining,
                        total: updated.total,
                        unit: updated.unit,
                        status: updated.status,
                        lastSyncedAt: updated.lastSyncedAt,
                    },
                });
                return;
            }
            // Local UI manual pool update (requires authenticated local UI session or Bearer token)
            if (req.method === 'POST' && pathname.startsWith('/api/pool/')) {
                requireLocalUiOrBearer(req);
                const poolId = pathname.slice('/api/pool/'.length);
                if (!isValidPoolId(poolId)) {
                    sendJson(res, 400, { error: `Unknown poolId: ${poolId}` });
                    return;
                }
                const body = await readJsonBody(req);
                const patch = {
                    ...(typeof body.remaining === 'number' ? { remaining: body.remaining } : {}),
                    ...(typeof body.total === 'number' ? { total: body.total } : {}),
                    ...(typeof body.secondaryLabel === 'string' ? { secondaryLabel: body.secondaryLabel } : {}),
                    ...(typeof body.resetAt === 'string' || body.resetAt === null
                        ? { resetAt: body.resetAt }
                        : {}),
                    ...(typeof body.note === 'string' ? { note: body.note } : {}),
                    syncMode: 'manual',
                    ...(body.meta && typeof body.meta === 'object'
                        ? { meta: body.meta }
                        : {}),
                };
                store.updatePool(poolId, patch);
                sendJson(res, 200, store.getSnapshot());
                return;
            }
            sendJson(res, 404, { error: 'Not Found' });
        }
        catch (err) {
            if (err instanceof HttpError) {
                sendJson(res, err.status, { error: err.message });
                return;
            }
            if (err instanceof ValidationError) {
                sendJson(res, 422, { error: err.message });
                return;
            }
            if (err instanceof StoreCorruptedError) {
                console.error('[HttpBridge] Store corrupted:', err.message);
                sendJson(res, 500, { error: '本地账本文件损坏，请检查 quotas.json 备份后再试' });
                return;
            }
            console.error('[HttpBridge] Unexpected request error:', err);
            sendJson(res, 500, { error: 'Internal server error' });
        }
    });
    return new Promise((resolve) => {
        server.once('error', (err) => {
            store.setHttpStatus(false);
            if (err.code === 'EADDRINUSE') {
                console.error(`[HttpBridge] Port ${requestedPort} already in use; continuing in shared-file mode.`);
            }
            else {
                console.error('[HttpBridge] Failed to start:', err);
            }
            resolve({
                server: null,
                port: requestedPort,
                listening: false,
                close: async () => { },
            });
        });
        server.listen(requestedPort, host, () => {
            const addr = server.address();
            boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
            store.setHttpStatus(true, boundPort);
            console.error(`[HttpBridge] Listening at http://${host}:${boundPort}`);
            resolve({
                server,
                port: boundPort,
                listening: true,
                close: () => new Promise((resClose) => {
                    store.setHttpStatus(false);
                    server.close(() => resClose());
                }),
            });
        });
    });
}
