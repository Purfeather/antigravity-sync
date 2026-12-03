import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
function parseFractionToPct(val) {
    if (typeof val !== 'number' || !Number.isFinite(val))
        return null;
    if (val < 0 || val > 1)
        return null;
    return Math.round(val * 100);
}
function parsePercentToPct(val) {
    if (typeof val !== 'number' || !Number.isFinite(val))
        return null;
    if (val < 0 || val > 100)
        return null;
    return Math.round(val);
}
function parseRatioToPct(rem, total) {
    if (typeof rem !== 'number' ||
        !Number.isFinite(rem) ||
        typeof total !== 'number' ||
        !Number.isFinite(total) ||
        total <= 0 ||
        rem < 0 || rem > total) {
        return null;
    }
    return Math.round((rem / total) * 100);
}
function parseResetIso(rec) {
    const raw = typeof rec.reset_time === 'string'
        ? rec.reset_time
        : typeof rec.resetTime === 'string'
            ? rec.resetTime
            : typeof rec.resetAt === 'string'
                ? rec.resetAt
                : typeof rec.reset_at === 'string'
                    ? rec.reset_at
                    : null;
    if (!raw || Number.isNaN(new Date(raw).getTime()))
        return null;
    return raw;
}
function isWeeklyBucket(rec) {
    const idStr = [rec.bucket_id, rec.bucketId, rec.id, rec.type, rec.quota_type, rec.window, rec.period, rec.label, rec.name,
        rec.display_name, rec.refresh_window_label, rec.displayName, rec.refreshWindowLabel]
        .filter((v) => typeof v === 'string')
        .join(' ')
        .toLowerCase();
    return rec.weekly_cap === true || /(?:^|[^a-z0-9])(?:week(?:ly)?|7\s*d(?:ays?)?|168\s*h)(?:[^a-z0-9]|$)|每周|本周/.test(idStr);
}
function extractBucketPct(rec) {
    return (parseFractionToPct(rec.remaining_fraction) ??
        parseFractionToPct(rec.remainingFraction) ??
        parsePercentToPct(rec.remaining_pct) ??
        parsePercentToPct(rec.remaining_percent) ??
        parsePercentToPct(rec.remainingPct) ??
        parsePercentToPct(rec.remainingPercent) ??
        parseRatioToPct(rec.remaining, rec.total ?? rec.limit));
}
function extractWeeklyPct(rec) {
    const cap = rec.weekly_cap;
    return (parseFractionToPct(rec.weekly_remaining_fraction) ??
        parseFractionToPct(rec.weeklyRemainingFraction) ??
        parsePercentToPct(rec.weekly_remaining_pct) ??
        parsePercentToPct(rec.weeklyRemainingPct) ??
        parsePercentToPct(rec.weeklyPct) ??
        (cap && typeof cap === 'object' ? extractBucketPct(cap) : null));
}
function collectBucketsFromJson(root) {
    const out = [];
    const pushBuckets = (arr) => {
        if (!Array.isArray(arr))
            return;
        for (const item of arr) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
                out.push(item);
            }
        }
    };
    // Real Antigravity CLI 1.5.22 schema: command.data.groups[].buckets[]
    const cmdData = root.command && typeof root.command === 'object'
        ? root.command.data
        : root.data;
    const groups = cmdData && typeof cmdData === 'object' && Array.isArray(cmdData.groups)
        ? cmdData.groups
        : Array.isArray(root.groups)
            ? root.groups
            : null;
    if (groups) {
        for (const g of groups) {
            if (!g || typeof g !== 'object')
                continue;
            const gObj = g;
            pushBuckets(gObj.buckets);
            pushBuckets(gObj.quotas);
        }
    }
    // Fallback top-level arrays
    pushBuckets(root.buckets);
    pushBuckets(root.models);
    pushBuckets(root.quotas);
    return out;
}
/**
 * Parse `agy usage --json` (including CLI 1.5.22 `command.data.groups[].buckets[]`) or plain-text fallback.
 */
export function parseAgyUsageOutput(stdout) {
    const trimmed = stdout.trim();
    if (!trimmed)
        return null;
    // 1. Structured JSON output
    try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const obj = parsed;
            const buckets = collectBucketsFromJson(obj);
            if (buckets.length > 0) {
                const shortPcts = [];
                const weeklyPcts = [];
                const shortResets = [];
                for (const rec of buckets) {
                    const pct = extractBucketPct(rec);
                    const explicitWeekly = extractWeeklyPct(rec);
                    if (explicitWeekly !== null) {
                        weeklyPcts.push(explicitWeekly);
                    }
                    if (pct !== null) {
                        if (isWeeklyBucket(rec)) {
                            weeklyPcts.push(pct);
                        }
                        else {
                            shortPcts.push(pct);
                            const rst = parseResetIso(rec);
                            if (rst)
                                shortResets.push({ pct, reset: rst });
                        }
                    }
                }
                if (shortPcts.length > 0) {
                    const minShort = Math.min(...shortPcts);
                    const minWeekly = weeklyPcts.length > 0 ? Math.min(...weeklyPcts) : null;
                    const resets = shortResets.filter((r) => r.pct === minShort)
                        .sort((a, b) => Date.parse(a.reset) - Date.parse(b.reset));
                    return {
                        remainingPct: minShort,
                        weeklyPct: minWeekly,
                        resetAt: resets[0]?.reset ?? null,
                        summary: `Agy CLI 自动同步 · ${shortPcts.length} 个模型桶最低 5h 余量 ${minShort}%`,
                    };
                }
            }
            // Top-level direct fields
            const directPct = extractBucketPct(obj);
            if (directPct !== null && !isWeeklyBucket(obj)) {
                return {
                    remainingPct: directPct,
                    weeklyPct: extractWeeklyPct(obj),
                    resetAt: parseResetIso(obj),
                    summary: `Agy CLI 自动同步 · 5h 余量 ${directPct}%`,
                };
            }
            return null;
        }
        return null;
    }
    catch {
        // Fall through to plain-text line parser
    }
    // 2. Strict line-by-line plain-text fallback (never confuses `used` with `remaining` or `weekly` with `5h`)
    let shortRemaining = null;
    let weeklyRemaining = null;
    for (const line of trimmed.split(/\r?\n/)) {
        const windows = [...line.matchAll(/\bweek(?:ly)?\b|(?:本|每)?周|\b5[\s-]*h(?:ours?)?\b|5\s*小时|short\s*window/gi)];
        for (const [i, window] of windows.entries()) {
            const segment = line.slice(window.index + window[0].length, windows[i + 1]?.index);
            for (const clause of segment.split(/[;,，；|/()（）]/)) {
                const values = [...clause.matchAll(/(?<![\w.+-])(-?\d+(?:\.\d+)?|\.\d+)\s*%/g)];
                const used = /\bused\b|已用/i.test(clause);
                const remaining = /\bremaining\b|\bleft\b|剩余|余量/i.test(clause);
                if (values.length !== 1 || used === remaining)
                    continue;
                const value = Number(values[0][1]);
                if (value < 0 || value > 100)
                    continue;
                const pct = Math.round(used ? 100 - value : value);
                if (/week|周/i.test(window[0])) {
                    weeklyRemaining = Math.min(weeklyRemaining ?? 100, pct);
                }
                else {
                    shortRemaining = Math.min(shortRemaining ?? 100, pct);
                }
            }
        }
    }
    if (shortRemaining === null)
        return null;
    return {
        remainingPct: shortRemaining,
        weeklyPct: weeklyRemaining,
        resetAt: null,
        summary: `Agy CLI 文本解析 · 5h 余量 ${shortRemaining}%`,
    };
}
export async function collectAntigravityQuota(now = new Date()) {
    const checkedAt = now.toISOString();
    const baseStatus = {
        id: 'antigravity',
        available: false,
        message: '尚未检测到 agy CLI（安装后可自动拉取 Agy 5h/周配额）',
        installHint: 'agy usage --json  (安装 Antigravity CLI 后自动识别)',
        lastCheckedAt: checkedAt,
    };
    try {
        const { stdout } = await execFileAsync('agy', ['usage', '--json'], {
            timeout: 6000,
            windowsHide: true,
        });
        const parsed = parseAgyUsageOutput(stdout);
        if (!parsed) {
            return {
                status: {
                    ...baseStatus,
                    available: false,
                    message: '已找到 agy CLI，但未返回可解析配额（请先运行 agy 登录）',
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
                remaining: parsed.remainingPct,
                secondaryLabel: parsed.summary,
                resetAt: parsed.resetAt,
                syncMode: 'auto-cli',
                meta: { weeklyPct: parsed.weeklyPct },
            },
        };
    }
    catch (err) {
        const code = err?.code;
        if (code === 'ENOENT') {
            return { status: baseStatus };
        }
        return {
            status: {
                ...baseStatus,
                available: false,
                message: 'agy usage --json 执行失败（可能未登录或网络超时）',
            },
        };
    }
}
