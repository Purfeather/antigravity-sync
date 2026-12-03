import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { QuotaStore, computePoolPct } from '../core/store.js';
import { refreshAllCollectors } from '../core/refresh.js';
import { startHttpBridge } from './http-bridge.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_URI = 'ui://gai-pro-dashboard/app.html';
function parseArg(flag) {
    const idx = process.argv.indexOf(flag);
    if (idx !== -1 && process.argv[idx + 1])
        return process.argv[idx + 1];
    const prefix = `${flag}=`;
    const matched = process.argv.find((a) => a.startsWith(prefix));
    return matched ? matched.slice(prefix.length) : undefined;
}
function resolveDataDir() {
    const fromArg = parseArg('--data-dir') || parseArg('--data_dir');
    if (fromArg)
        return path.resolve(fromArg);
    if (process.env.GAI_DASHBOARD_DATA_DIR)
        return path.resolve(process.env.GAI_DASHBOARD_DATA_DIR);
    return path.resolve(__dirname, '..', '..', 'data');
}
function resolveHtmlPath() {
    if (process.env.GAI_DASHBOARD_HTML)
        return path.resolve(process.env.GAI_DASHBOARD_HTML);
    return path.resolve(__dirname, '..', 'web', 'index.html');
}
function formatSummaryMarkdown(snap) {
    const lines = [
        `# Google AI Pro 5 池额度摘要`,
        `- 综合健康度：${snap.kpis.overallHealthPct}%（已激活 ${snap.kpis.onlinePools}/${snap.kpis.totalPools}）`,
        `- 调度建议：${snap.advisor.headline}`,
        '',
        '| 权益池 | 剩余额度 | 占比 | 状态 | 同步方式 |',
        '| :--- | :--- | :--- | :--- | :--- |',
    ];
    for (const p of snap.pools) {
        const val = p.remaining === null
            ? '未同步'
            : p.unit === 'USD'
                ? `$${p.remaining.toFixed(2)}`
                : p.unit === '%'
                    ? `${p.remaining}%`
                    : `${p.remaining} / ${p.total} ${p.unit}`;
        lines.push(`| ${p.name} | ${val} | ${computePoolPct(p)}% | ${p.status} | ${p.syncMode} |`);
    }
    if (snap.kpis.monthlyCreditClaimDue) {
        lines.push('', `> 提醒：${snap.kpis.currentMonth} 的 $10 AI Studio Cloud 赠金尚未记录领取。`);
    }
    return lines.join('\n');
}
async function main() {
    const dataDir = resolveDataDir();
    const htmlPath = resolveHtmlPath();
    const httpPort = Number(parseArg('--port') || process.env.GAI_DASHBOARD_PORT || '4310');
    const store = new QuotaStore(dataDir, httpPort);
    // Start local HTTP bridge in background (safe on EADDRINUSE; updates store.setHttpStatus)
    const disableHttp = process.argv.includes('--no-http') || process.env.GAI_DASHBOARD_NO_HTTP === '1';
    if (!disableHttp) {
        await startHttpBridge({ store, htmlPath, port: httpPort });
    }
    else {
        store.setHttpStatus(false);
    }
    const server = new McpServer({
        name: 'gai-pro-dashboard',
        version: '0.1.0',
    }, {
        capabilities: {
            resources: {},
            tools: {},
        },
    });
    // Register MCP App UI resource
    server.registerResource('gai-pro-dashboard-ui', APP_URI, {
        title: 'Google AI Pro 曜石指挥舱',
        description: 'Obsidian Mission Control UI for Google AI Pro quotas',
        mimeType: 'text/html;profile=mcp-app',
        _meta: {
            ui: {
                prefersBorder: false,
            },
        },
    }, async () => {
        const html = fs.existsSync(htmlPath)
            ? fs.readFileSync(htmlPath, 'utf-8')
            : '<!doctype html><html><body><p>Dashboard bundle missing. Run npm run build.</p></body></html>';
        return {
            contents: [
                {
                    uri: APP_URI,
                    mimeType: 'text/html;profile=mcp-app',
                    text: html,
                },
            ],
        };
    });
    // 1. Open interactive dashboard (aux_pane + global sidebar entrypoints)
    server.registerTool('open_quota_dashboard', {
        title: 'AI Pro 额度',
        description: '打开 Google AI Pro 5 大独立权益额度的曜石指挥舱交互看板，并可选择自动刷新本地 CLI 采集器。',
        inputSchema: {
            refresh: z.boolean().optional().describe('打开前是否执行一次本地 CLI 采集刷新（默认 false）'),
        },
        _meta: {
            ui: {
                resourceUri: APP_URI,
            },
            'com.google.antigravity/ui': {
                entrypoints: [
                    { type: 'aux_pane', title: 'AI Pro 额度' },
                ],
            },
        },
    }, async (args) => {
        const snap = args?.refresh ? await refreshAllCollectors(store) : store.getSnapshot();
        return {
            content: [{ type: 'text', text: formatSummaryMarkdown(snap) }],
            structuredContent: snap,
        };
    });
    // 2. Read-only summary tool for the Agent when planning work
    server.registerTool('get_quota_summary', {
        title: '查询 Google AI Pro 剩余额度摘要',
        description: '静默查询用户 Google AI Pro 5 大独立配额池（Antigravity/Agy CLI、Colab、AI Studio 赠金、Flow/Lyria、Gemini App）的实时余量与调度建议，适合在做任务规划前调用。',
        inputSchema: {
            refresh: z.boolean().optional().describe('是否顺便触发本地 CLI 采集刷新（默认 false）'),
        },
    }, async (args) => {
        const snap = args?.refresh ? await refreshAllCollectors(store) : store.getSnapshot();
        return {
            content: [{ type: 'text', text: formatSummaryMarkdown(snap) }],
            structuredContent: snap,
        };
    });
    // 3. App-only tools (called from the UI iframe via app.callServerTool)
    const APP_ONLY_META = { ui: { visibility: ['app'] } };
    server.registerTool('app_get_state', {
        title: 'Read current quota snapshot',
        description: 'App-only tool to read the latest persisted snapshot without running external CLIs.',
        _meta: APP_ONLY_META,
    }, async () => {
        const snap = store.getSnapshot();
        return {
            content: [{ type: 'text', text: 'State loaded' }],
            structuredContent: snap,
        };
    });
    server.registerTool('app_refresh_quotas', {
        title: 'Refresh local quota collectors',
        description: 'App-only tool to re-run local CLI/OAuth quota collectors.',
        _meta: APP_ONLY_META,
    }, async () => {
        const snap = await refreshAllCollectors(store);
        return {
            content: [{ type: 'text', text: 'Refreshed' }],
            structuredContent: snap,
        };
    });
    const poolIdEnum = z.enum(['antigravity', 'colab', 'aistudio', 'flow', 'gemini-app']);
    server.registerTool('app_update_pool', {
        title: 'Update pool quota manually',
        description: 'App-only tool to persist manual quota updates eagerly.',
        inputSchema: {
            poolId: poolIdEnum,
            remaining: z.number().nonnegative().optional(),
            total: z.number().positive().optional(),
            secondaryLabel: z.string().optional(),
            resetAt: z.string().nullable().optional(),
            note: z.string().optional(),
            prepayActivated: z.boolean().optional(),
            weeklyPct: z.number().min(0).max(100).optional(),
        },
        _meta: APP_ONLY_META,
    }, async (args) => {
        const meta = {};
        if (typeof args.prepayActivated === 'boolean')
            meta.prepayActivated = args.prepayActivated;
        if (typeof args.weeklyPct === 'number')
            meta.weeklyPct = args.weeklyPct;
        store.updatePool(args.poolId, {
            remaining: args.remaining,
            total: args.total,
            secondaryLabel: args.secondaryLabel,
            resetAt: args.resetAt,
            note: args.note,
            syncMode: 'manual',
            ...(Object.keys(meta).length > 0 ? { meta } : {}),
        });
        const snap = store.getSnapshot();
        return {
            content: [{ type: 'text', text: `Updated ${args.poolId}` }],
            structuredContent: snap,
        };
    });
    server.registerTool('app_claim_monthly_credit', {
        title: 'Record monthly $10 AI Studio credit claim',
        description: 'App-only tool to record claiming the monthly $10 AI Studio credit tranche.',
        inputSchema: {
            amountUsd: z.number().positive().max(500).optional(),
            month: z
                .string()
                .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
                .optional(),
        },
        _meta: APP_ONLY_META,
    }, async (args) => {
        store.claimMonthlyAiStudioCredit(args?.amountUsd ?? 10, args?.month);
        const snap = store.getSnapshot();
        return {
            content: [{ type: 'text', text: 'Claimed monthly credit' }],
            structuredContent: snap,
        };
    });
    server.registerTool('app_get_setup_info', {
        title: 'Get local bridge status and collector info',
        description: 'App-only tool returning local HTTP bridge status and collector status. Only exposes syncToken when explicitly requested by user action in UI and local bridge is actively listening.',
        inputSchema: {
            revealToken: z.boolean().optional(),
        },
        _meta: APP_ONLY_META,
    }, async (args) => {
        const snap = store.getSnapshot();
        const httpStatus = store.getHttpStatus();
        const setup = {
            httpUrl: httpStatus.url ?? '',
            httpListening: httpStatus.listening,
            syncToken: args?.revealToken && httpStatus.listening ? store.getSyncToken() : '',
            dataPath: store.getDataPath(),
            collectors: snap.collectors,
        };
        return {
            content: [{ type: 'text', text: 'Setup info loaded' }],
            structuredContent: setup,
        };
    });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error(`[MCP] gai-pro-dashboard connected (dataDir=${dataDir})`);
}
main().catch((err) => {
    console.error('[MCP] Fatal error:', err);
    process.exit(1);
});
