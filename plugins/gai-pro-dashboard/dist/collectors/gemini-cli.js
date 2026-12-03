import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getNextPacificMidnightIso } from '../shared/defaults.js';
export function getDefaultGeminiCredsPath() {
    return path.join(os.homedir(), '.gemini', 'oauth_creds.json');
}
export function parseUserQuotaBuckets(buckets, totalDaily = 1500) {
    if (!Array.isArray(buckets) || buckets.length === 0)
        return null;
    const fractions = buckets
        .map((b) => typeof b.remainingFraction === 'number' && Number.isFinite(b.remainingFraction)
        ? Math.max(0, Math.min(1, b.remainingFraction))
        : null)
        .filter((v) => v !== null);
    if (fractions.length === 0)
        return null;
    const avgFraction = fractions.reduce((a, b) => a + b, 0) / fractions.length;
    const remainingReqs = Math.round(avgFraction * totalDaily);
    const pct = Math.max(0, Math.min(100, Math.round(avgFraction * 100)));
    const resetTimes = buckets
        .map((b) => (typeof b.resetTime === 'string' ? b.resetTime : null))
        .filter((s) => s !== null && !Number.isNaN(new Date(s).getTime()))
        .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
    return {
        remainingPct: pct,
        remainingReqs,
        resetAt: resetTimes[0] ?? null,
        summary: `已通过 OAuth 同步 · ${fractions.length} 个模型池均值 ${pct}%`,
    };
}
export async function collectGeminiCliQuota(now = new Date(), credsPath = getDefaultGeminiCredsPath(), totalDaily = 1500) {
    const checkedAt = now.toISOString();
    const baseStatus = {
        id: 'gemini-cli',
        available: false,
        message: '尚未检测到 ~/.gemini/oauth_creds.json',
        installHint: 'npm i -g @google/gemini-cli && gemini',
        lastCheckedAt: checkedAt,
    };
    if (!fs.existsSync(credsPath)) {
        return { status: baseStatus };
    }
    let creds;
    try {
        const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf-8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {
                status: {
                    ...baseStatus,
                    message: 'oauth_creds.json 内容不是有效对象，请重新运行 gemini 登录',
                },
            };
        }
        creds = parsed;
    }
    catch {
        return {
            status: {
                ...baseStatus,
                message: 'oauth_creds.json 解析失败，请重新运行 gemini 登录',
            },
        };
    }
    if (typeof creds.access_token !== 'string' || !creds.access_token.trim()) {
        return {
            status: {
                ...baseStatus,
                message: 'oauth_creds.json 缺少 access_token，请运行 gemini 刷新登录态',
            },
        };
    }
    if (typeof creds.expiry_date === 'number' && creds.expiry_date <= now.getTime()) {
        return {
            status: {
                ...baseStatus,
                message: 'OAuth 令牌已过期，请运行一次 gemini 自动刷新令牌',
            },
        };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
        const project = process.env.GOOGLE_CLOUD_PROJECT || creds.project_id;
        const reqBody = project ? { project } : {};
        const resp = await fetch('https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${creds.access_token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(reqBody),
            signal: controller.signal,
        });
        if (!resp.ok) {
            return {
                status: {
                    ...baseStatus,
                    message: `OAuth 凭证存在，但配额接口返回 HTTP ${resp.status}`,
                },
            };
        }
        const payload = (await resp.json());
        const parsed = parseUserQuotaBuckets(payload.buckets ?? [], totalDaily);
        if (!parsed) {
            return {
                status: {
                    ...baseStatus,
                    available: true,
                    message: 'OAuth 凭证有效，但暂未返回模型配额桶',
                },
            };
        }
        return {
            status: {
                ...baseStatus,
                available: true,
                message: `已自动同步 (${parsed.remainingPct}%)`,
            },
            patch: {
                remaining: parsed.remainingReqs,
                secondaryLabel: parsed.summary,
                resetAt: parsed.resetAt || getNextPacificMidnightIso(now),
                syncMode: 'auto-oauth',
            },
        };
    }
    catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        return {
            status: {
                ...baseStatus,
                message: isAbort ? '连接 Gemini CLI 配额接口超时（6s）' : '无法连接 Gemini CLI 配额接口（网络受限或响应异常）',
            },
        };
    }
    finally {
        clearTimeout(timer);
    }
}
