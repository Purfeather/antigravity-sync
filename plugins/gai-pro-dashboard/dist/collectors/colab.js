import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
export function parseColabUsageOutput(stdout) {
    const balanceMatch = stdout.match(/Current balance:\s*(\d+(?:\.\d+)?)\s*compute units/i);
    if (!balanceMatch)
        return null;
    const balance = Number(balanceMatch[1]);
    if (!Number.isFinite(balance) || balance < 0)
        return null;
    const rateMatch = stdout.match(/Usage rate:\s*(\d+(?:\.\d+)?)\s*\/\s*hr/i);
    const assignMatch = stdout.match(/Active assignments:\s*(\d+)/i);
    const usageRatePerHr = rateMatch && Number.isFinite(Number(rateMatch[1])) ? Number(rateMatch[1]) : null;
    const activeAssignments = assignMatch && Number.isFinite(Number(assignMatch[1])) ? Number.parseInt(assignMatch[1], 10) : null;
    return {
        balance,
        usageRatePerHr,
        activeAssignments,
    };
}
export async function collectColabQuota(now = new Date()) {
    const checkedAt = now.toISOString();
    const baseStatus = {
        id: 'colab',
        available: false,
        message: '尚未检测到 google-colab-cli',
        installHint: 'uv tool install google-colab-cli && colab auth',
        lastCheckedAt: checkedAt,
    };
    try {
        const { stdout } = await execFileAsync('colab', ['usage'], {
            timeout: 6000,
            windowsHide: true,
        });
        const parsed = parseColabUsageOutput(stdout);
        if (!parsed) {
            return {
                status: {
                    ...baseStatus,
                    available: false,
                    message: '已找到 colab CLI，但未返回余额（请先运行 colab auth 登录）',
                },
            };
        }
        const meta = {};
        if (parsed.activeAssignments !== null)
            meta.activeVms = parsed.activeAssignments;
        if (parsed.usageRatePerHr !== null)
            meta.burnRatePerHr = parsed.usageRatePerHr;
        const parts = [];
        if (parsed.activeAssignments !== null)
            parts.push(`运行中 ${parsed.activeAssignments} VM`);
        if (parsed.usageRatePerHr !== null)
            parts.push(`${parsed.usageRatePerHr.toFixed(2)}/hr`);
        return {
            status: {
                ...baseStatus,
                available: true,
                message: `已自动同步 (${parsed.balance} CCU)`,
            },
            patch: {
                remaining: Math.round(parsed.balance * 100) / 100,
                ...(parts.length > 0 ? { secondaryLabel: parts.join(' · ') } : {}),
                syncMode: 'auto-cli',
                ...(Object.keys(meta).length > 0 ? { meta } : {}),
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
                message: 'colab usage 执行失败（可能未登录或网络超时）',
            },
        };
    }
}
