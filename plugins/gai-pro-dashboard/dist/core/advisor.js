import { computePoolPct, isMonthlyCreditClaimDue } from './store.js';
function daysUntil(iso, now) {
    if (!iso)
        return null;
    const diff = new Date(iso).getTime() - now.getTime();
    if (diff <= 0)
        return null;
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
}
function isMeasured(pool) {
    return pool.remaining !== null && pool.lastSyncedAt !== null;
}
export function buildAdvisorRecommendation(pools, now = new Date()) {
    const byId = new Map(pools.map((p) => [p.id, p]));
    const alerts = [];
    const bullets = [];
    const agy = byId.get('antigravity');
    const colab = byId.get('colab');
    const aistudio = byId.get('aistudio');
    const flow = byId.get('flow');
    const app = byId.get('gemini-app');
    if (isMonthlyCreditClaimDue(aistudio, now)) {
        alerts.push({
            poolId: 'aistudio',
            severity: 'warn',
            message: '本月 $10 AI Studio Cloud 赠金尚未记录领取，建议尽快前往 Billing 页 Claim（可累计 12 个月）。',
        });
    }
    for (const p of pools) {
        if (!isMeasured(p) || p.id === 'aistudio')
            continue;
        const pct = computePoolPct(p);
        if (pct <= 15) {
            alerts.push({
                poolId: p.id,
                severity: 'critical',
                message: `${p.name} 剩余仅 ${pct}%，建议切换到其他独立配额池。`,
            });
        }
    }
    const colabDays = daysUntil(colab.resetAt, now);
    if (isMeasured(colab) && (colab.remaining ?? 0) > 20 && colabDays !== null && colabDays <= 10) {
        bullets.push(`Colab 尚余 ${colab.remaining} CCU 且 ${colabDays} 天后按月清零，适合优先安排 GPU 推理或批量 Python 任务。`);
    }
    const flowDays = daysUntil(flow.resetAt, now);
    if (isMeasured(flow) && (flow.remaining ?? 0) > 200 && flowDays !== null && flowDays <= 10) {
        bullets.push(`Flow / Flow Music 尚余 ${flow.remaining} Credits 且 ${flowDays} 天后清零，可优先消化视频/作曲素材。`);
    }
    const agyPct = isMeasured(agy) ? computePoolPct(agy) : null;
    const agyWeekly = typeof agy.meta?.weeklyPct === 'number' ? agy.meta.weeklyPct : null;
    const appWeekly = app.meta?.weeklyPct;
    const appHasWeeklyQuota = appWeekly === undefined || appWeekly > 30;
    let preferredPool = 'antigravity';
    if (agyWeekly !== null && agyWeekly <= 15) {
        preferredPool = 'aistudio';
        alerts.push({
            poolId: 'antigravity',
            severity: 'critical',
            message: `Antigravity / Agy CLI 本周总额度仅剩 ${agyWeekly}%，建议切换至 AI Studio API 或等待周配额重置。`,
        });
    }
    else if ((agyPct !== null && agyPct <= 30) || (agyWeekly !== null && agyWeekly <= 30)) {
        preferredPool = 'aistudio';
        bullets.push(`Antigravity / Agy CLI 配额偏紧（5h ${agyPct === null ? '未知' : `${agyPct}%`}${agyWeekly !== null ? ` / 周 ${agyWeekly}%` : ''}），轻量脚本与聊天任务可分流至 AI Studio API${appHasWeeklyQuota ? ' 或 Gemini App' : ''}。`);
    }
    else if (agyPct !== null && agyPct >= 60) {
        bullets.push(`Antigravity / Agy CLI 5h 窗口充裕（${agyPct}%），可承接重度多文件开发与第三方 Agent 调用。`);
    }
    if (isMeasured(colab) && computePoolPct(colab) >= 50 && bullets.length < 3) {
        bullets.push(`Colab 云端 GPU 余量充足（${colab.remaining ?? 0}/${colab.total} CCU），重算力任务无需占本地资源。`);
    }
    if (typeof appWeekly === 'number' && appWeekly <= 15) {
        alerts.push({
            poolId: 'gemini-app', severity: 'critical',
            message: `Gemini App 本周余量仅剩 ${appWeekly}%，请等待周配额重置或改用其他池。`,
        });
    }
    if (isMeasured(app) && computePoolPct(app) >= 60 && appHasWeeklyQuota && bullets.length < 3) {
        bullets.push(`Gemini App（${computePoolPct(app)}%）适合承接 1M 长文档阅读与 Deep Research 调研。`);
    }
    const hasAnyMeasured = pools.some((p) => isMeasured(p));
    const headline = alerts.length > 0
        ? (alerts.find((alert) => alert.severity === 'critical') ?? alerts[0]).message
        : bullets[0] ||
            (hasAnyMeasured
                ? '已同步配额池状态健康，可按任务属性自由调度（编码走 Antigravity/Agy CLI，算力走 Colab，API/RP 走 AI Studio，创作走 Flow）。'
                : '尚无已同步的实时配额，可点击卡片「快捷更新」、运行 agy/colab CLI 采集或安装油猴脚本开始追踪。');
    return {
        headline,
        bullets,
        alerts,
        preferredPool,
    };
}
