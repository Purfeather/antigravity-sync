import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { POOL_ORDER, resolveDefaultPluginDataDir } from '../shared/defaults.js';
import { QuotaStore, StoreCorruptedError, ValidationError } from '../core/store.js';
import { refreshAllCollectors } from '../core/refresh.js';
import { HttpError, readJsonBody, sendJson, startHttpBridge } from './http-bridge.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const NO_STORE_HEADERS = {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Referrer-Policy': 'no-referrer',
};
function isValidPoolId(id) {
    return POOL_ORDER.includes(id);
}
const poolPatchSchema = z.object({
    remaining: z.number().nonnegative().optional(),
    total: z.number().positive().optional(),
    secondaryLabel: z.string().optional(),
    resetAt: z.string().refine((v) => Number.isFinite(Date.parse(v)), '无效的重置时间').nullable().optional(),
    note: z.string().optional(),
    meta: z.object({
        weeklyPct: z.number().min(0).max(100).optional(),
        prepayActivated: z.boolean().optional(),
        activeVms: z.number().nonnegative().optional(),
        burnRatePerHr: z.number().nonnegative().optional(),
        tranches: z.array(z.object({
            id: z.string(), month: z.string(), amountUsd: z.number().positive(),
            remainingUsd: z.number().nonnegative(), claimedAt: z.string(), expiresAt: z.string(),
        })).optional(),
    }).strict().optional(),
}).strict();
const claimSchema = z.object({
    amountUsd: z.number().default(10),
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
}).strict();
function resolveHtmlPath() {
    if (process.env.GAI_DASHBOARD_HTML) {
        return path.resolve(process.env.GAI_DASHBOARD_HTML);
    }
    return path.resolve(__dirname, '..', 'web', 'index.html');
}
async function loadSidecarSdk() {
    try {
        const pkgName = 'sidecar_sdk';
        return (await import(pkgName));
    }
    catch {
        const fallbackPath = path.join(os.homedir(), '.gemini', 'config', 'node_modules', 'sidecar_sdk', 'index.mjs');
        if (fs.existsSync(fallbackPath)) {
            return (await import(pathToFileURL(fallbackPath).href));
        }
        throw new Error('Cannot locate Antigravity sidecar_sdk');
    }
}
// The SDK checks the token, then parses JSON outside the registered handler.
// Give its dashboard routes a body stream that receives only validated objects.
// Pages and host-owned /_sidecar routes keep their original IncomingMessage.
function validateDashboardBodies(server) {
    const [dispatch] = server.listeners('request');
    server.removeListener('request', dispatch);
    server.on('request', async (req, res) => {
        const url = URL.parse(req.url ?? '/', 'http://localhost');
        if (!url)
            return sendJson(res, 400, { error: 'Invalid URL' });
        if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) {
            return dispatch.call(server, req, res);
        }
        const body = Object.assign(new PassThrough(), {
            method: req.method, url: req.url, headers: req.headers,
        });
        try {
            await dispatch.call(server, body, res);
            if (res.writableEnded) {
                body.destroy();
                req.resume();
                return;
            }
            body.end(JSON.stringify(await readJsonBody(req)));
        }
        catch (err) {
            body.destroy();
            if (!res.destroyed && !res.headersSent) {
                if (err instanceof HttpError)
                    sendJson(res, err.status, { error: err.message });
                else
                    sendJson(res, 500, { error: 'Internal server error' });
            }
        }
    });
}
function startHostWatchdog(lsAddress, onShutdown) {
    if (!lsAddress)
        return () => { };
    const url = /^https?:\/\//i.test(lsAddress)
        ? `${lsAddress.replace(/\/+$/, '')}/healthz`
        : `http://${lsAddress}/healthz`;
    let failures = 0;
    const timer = setInterval(async () => {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
            if (res.ok) {
                failures = 0;
                return;
            }
            failures++;
        }
        catch {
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
function jsonResponse(ResponseCtor, status, payload) {
    return new ResponseCtor(JSON.stringify(payload), {
        status,
        contentType: 'application/json; charset=utf-8',
        headers: NO_STORE_HEADERS,
    });
}
function wrapApiHandler(ResponseCtor, fn) {
    return async (data) => {
        try {
            const result = await fn(data || {});
            return jsonResponse(ResponseCtor, 200, result);
        }
        catch (err) {
            if (err instanceof z.ZodError) {
                const issue = err.issues[0];
                return jsonResponse(ResponseCtor, 422, { error: `${issue.path.join('.') || '请求参数'}: ${issue.message}` });
            }
            if (err instanceof ValidationError) {
                return jsonResponse(ResponseCtor, 422, { error: err.message });
            }
            if (err instanceof StoreCorruptedError) {
                console.error('[Sidecar] Store corrupted:', err.message);
                return jsonResponse(ResponseCtor, 500, {
                    error: '本地账本文件损坏，请检查 quotas.json 备份后再试',
                });
            }
            if (err instanceof HttpError) {
                return jsonResponse(ResponseCtor, err.status, { error: err.message });
            }
            console.error('[Sidecar] API error:', err);
            return jsonResponse(ResponseCtor, 500, { error: 'Internal server error' });
        }
    };
}
async function main() {
    if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
        throw new Error('Missing required ANTIGRAVITY_SIDECAR_UI_TOKEN');
    }
    const dataDir = resolveDefaultPluginDataDir();
    const htmlPath = resolveHtmlPath();
    const httpPort = Number(process.env.GAI_DASHBOARD_PORT || '4310');
    const store = new QuotaStore(dataDir, httpPort);
    let httpHandle = null;
    if (process.env.GAI_DASHBOARD_NO_HTTP !== '1') {
        httpHandle = await startHttpBridge({ store, htmlPath, port: httpPort });
    }
    else {
        store.setHttpStatus(false);
    }
    const { SidecarApp, Response } = await loadSidecarSdk();
    const app = new SidecarApp();
    app.page('/', () => {
        const rawHtml = fs.existsSync(htmlPath)
            ? fs.readFileSync(htmlPath, 'utf-8')
            : '<!doctype html><html><body><p>Dashboard bundle missing. Run npm run build.</p></body></html>';
        const preloadTag = '<script src="/preload.js"></script>';
        const html = rawHtml.includes('</head>')
            ? rawHtml.replace('</head>', `${preloadTag}</head>`)
            : `${preloadTag}${rawHtml}`;
        return new Response(html, {
            status: 200,
            contentType: 'text/html; charset=utf-8',
            headers: NO_STORE_HEADERS,
        });
    });
    // Register ALL Sidecar API routes as POST so Antigravity sidecar_sdk enforces UI token authentication on every route
    app.api('/api/state', wrapApiHandler(Response, () => store.getSnapshot()), 'POST');
    app.api('/api/setup', wrapApiHandler(Response, (data) => {
        const reveal = data.revealToken === true || data.revealToken === '1' || data.revealToken === 'true';
        const snap = store.getSnapshot();
        const httpStatus = store.getHttpStatus();
        return {
            httpUrl: httpStatus.url ?? '',
            httpListening: httpStatus.listening,
            syncToken: reveal && httpStatus.listening ? store.getSyncToken() : '',
            dataPath: store.getDataPath(),
            collectors: snap.collectors,
        };
    }), 'POST');
    app.api('/api/refresh', wrapApiHandler(Response, () => refreshAllCollectors(store)), 'POST');
    app.api('/api/aistudio/claim', wrapApiHandler(Response, (data) => {
        const { amountUsd, month } = claimSchema.parse(data);
        store.claimMonthlyAiStudioCredit(amountUsd, month);
        return store.getSnapshot();
    }), 'POST');
    app.api('/api/pool/update', wrapApiHandler(Response, (data) => {
        const { poolId, ...fields } = data;
        if (typeof poolId !== 'string' || !isValidPoolId(poolId)) {
            throw new HttpError(400, `Unknown poolId: ${typeof poolId === 'string' ? poolId : '(invalid)'}`);
        }
        const patch = poolPatchSchema.parse(fields);
        if (!Object.keys(patch).some((key) => key !== 'meta') && !Object.keys(patch.meta ?? {}).length) {
            throw new ValidationError('请提供至少一个要修改的字段');
        }
        store.updatePool(poolId, { ...patch, syncMode: 'manual' });
        return store.getSnapshot();
    }), 'POST');
    let closing = false;
    let stopWatchdog = () => { };
    const shutdown = async () => {
        if (closing)
            return;
        closing = true;
        stopWatchdog();
        const forceExitTimer = setTimeout(() => process.exit(0), 3000);
        forceExitTimer.unref?.();
        await Promise.allSettled([
            httpHandle ? httpHandle.close() : Promise.resolve(),
            app.close(),
        ]);
        process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    stopWatchdog = startHostWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);
    refreshAllCollectors(store).catch((err) => {
        console.error('[Sidecar] Initial refresh warning:', err);
    });
    validateDashboardBodies(await app.run());
}
main().catch((err) => {
    console.error('[gai-pro-dashboard sidecar] fatal:', err);
    process.exit(1);
});
