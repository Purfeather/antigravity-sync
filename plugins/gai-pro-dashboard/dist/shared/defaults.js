import os from 'node:os';
import path from 'node:path';
export const POOL_ORDER = [
    'antigravity',
    'colab',
    'aistudio',
    'flow',
    'gemini-app',
];
/**
 * Default persistent data directory outside the plugin install folder (matches Antigravity ${PLUGIN_DATA}).
 */
export function resolveDefaultPluginDataDir() {
    if (process.env.GAI_DASHBOARD_DATA_DIR) {
        return path.resolve(process.env.GAI_DASHBOARD_DATA_DIR);
    }
    return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'gai-pro-dashboard');
}
export function getNextMonthlyResetIso(now = new Date()) {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
    return next.toISOString();
}
/**
 * Accurately compute the next 00:00:00 in America/Los_Angeles (handles PST UTC-8 and PDT UTC-7).
 */
export function getNextPacificMidnightIso(now = new Date()) {
    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
    const year = Number(parts.year);
    const month = Number(parts.month);
    const day = Number(parts.day);
    const nextDayUtcNoon = new Date(Date.UTC(year, month - 1, day + 1, 12, 0, 0));
    const nextParts = Object.fromEntries(fmt.formatToParts(nextDayUtcNoon).map((p) => [p.type, p.value]));
    const ny = Number(nextParts.year);
    const nm = Number(nextParts.month);
    const nd = Number(nextParts.day);
    for (const utcHour of [7, 8]) {
        const candidate = new Date(Date.UTC(ny, nm - 1, nd, utcHour, 0, 0));
        const cp = Object.fromEntries(fmt.formatToParts(candidate).map((p) => [p.type, p.value]));
        const ch = Number(cp.hour) % 24;
        if (Number(cp.year) === ny && Number(cp.month) === nm && Number(cp.day) === nd && ch === 0) {
            return candidate.toISOString();
        }
    }
    return new Date(Date.UTC(ny, nm - 1, nd, 8, 0, 0)).toISOString();
}
export function getCurrentMonthKey(now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}
export function createDefaultPools(now = new Date()) {
    const monthlyReset = getNextMonthlyResetIso(now);
    return {
        antigravity: {
            id: 'antigravity',
            name: 'Google Antigravity (IDE & Agy CLI)',
            shortCode: 'AGY',
            category: '编程 Agent / CLI',
            accent: '#38bdf8',
            primaryLabel: '5h 滚动窗口',
            remaining: null,
            total: 100,
            unit: '%',
            secondaryLabel: '支持 agy usage --json 自动采集或快捷更新',
            resetRule: 'rolling-5h',
            resetAt: null,
            syncMode: 'manual',
            status: 'unconfigured',
            lastSyncedAt: null,
            quickUrl: 'https://antigravity.google/docs/cli/reference',
            note: '主力 Agent 编码、Antigravity IDE 与第三方 Agent 调用 Agy CLI 共用配额池',
            meta: {},
        },
        colab: {
            id: 'colab',
            name: 'Google Colab',
            shortCode: 'CLB',
            category: '云端 GPU',
            accent: '#f59e0b',
            primaryLabel: '本月计算单元',
            remaining: null,
            total: 200,
            unit: 'CCU',
            secondaryLabel: '每月 200 CCU（待首次同步）',
            resetRule: 'monthly',
            resetAt: monthlyReset,
            syncMode: 'manual',
            status: 'unconfigured',
            lastSyncedAt: null,
            quickUrl: 'https://colab.research.google.com/',
            note: 'A100 / L4 / T4 云端 GPU 算力，按月刷新',
            meta: {},
        },
        aistudio: {
            id: 'aistudio',
            name: 'AI Studio & Cloud 赠金',
            shortCode: 'API',
            category: 'API / 赠金',
            accent: '#a78bfa',
            primaryLabel: '累计可用赠金',
            remaining: 0,
            total: 10,
            unit: 'USD',
            secondaryLabel: '每月 $10 赠金（需 $5 预存激活，可累计 12 个月）',
            resetRule: 'cumulative-12m',
            resetAt: null,
            syncMode: 'manual',
            status: 'warn',
            lastSyncedAt: null,
            quickUrl: 'https://aistudio.google.com/billing',
            note: '支持调用 Gemini / Lyria / Veo API（含 MaiBot/RP 接入），扣费优先用赠金',
            meta: {
                prepayActivated: false,
                tranches: [],
            },
        },
        flow: {
            id: 'flow',
            name: 'Flow / Flow Music / Whisk',
            shortCode: 'FLW',
            category: '视频 / 音乐 / 图像',
            accent: '#f472b6',
            primaryLabel: '本月 AI Credits',
            remaining: null,
            total: 1000,
            unit: 'Credits',
            secondaryLabel: '含 Veo 视频、Lyria 作曲与 Whisk 生图（待首次同步）',
            resetRule: 'monthly',
            resetAt: monthlyReset,
            syncMode: 'manual',
            status: 'unconfigured',
            lastSyncedAt: null,
            quickUrl: 'https://labs.google/fx/tools/flow',
            note: '按月刷新清零，建议优先安排视频/音乐/视觉创作',
        },
        'gemini-app': {
            id: 'gemini-app',
            name: 'Gemini App',
            shortCode: 'APP',
            category: '对话 / 深度研究',
            accent: '#60a5fa',
            primaryLabel: '5h 旗舰额度',
            remaining: null,
            total: 100,
            unit: '%',
            secondaryLabel: '1M 长上下文 & Deep Research 独立池（待首次同步）',
            resetRule: 'rolling-5h',
            resetAt: null,
            syncMode: 'manual',
            status: 'unconfigured',
            lastSyncedAt: null,
            quickUrl: 'https://gemini.google.com/',
            note: '长文档分析与 Deep Research 调研专用',
            meta: {},
        },
    };
}
export function createDefaultCollectors() {
    return {
        antigravity: {
            id: 'antigravity',
            available: false,
            message: '尚未检测到 agy CLI（安装后可自动拉取 Agy 5h/周配额）',
            installHint: 'agy usage --json  (安装 Antigravity CLI 后自动识别)',
            lastCheckedAt: null,
        },
        colab: {
            id: 'colab',
            available: false,
            message: '尚未检测到 google-colab-cli',
            installHint: 'uv tool install google-colab-cli && colab auth',
            lastCheckedAt: null,
        },
    };
}
