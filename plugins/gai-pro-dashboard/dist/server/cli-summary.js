import { resolveDefaultPluginDataDir } from '../shared/defaults.js';
import { QuotaStore, computePoolPct } from '../core/store.js';
import { refreshAllCollectors } from '../core/refresh.js';
async function main() {
    const doRefresh = process.argv.includes('--refresh');
    const asJson = process.argv.includes('--json');
    const dataDir = resolveDefaultPluginDataDir();
    const snap = doRefresh
        ? await refreshAllCollectors(new QuotaStore(dataDir, Number(process.env.GAI_DASHBOARD_PORT || '4310')))
        : QuotaStore.readOnlySnapshot(dataDir);
    if (asJson) {
        console.log(JSON.stringify(snap, null, 2));
        return;
    }
    const lines = [
        `# Google AI Pro 5 池额度摘要`,
        `- 已同步健康度：${snap.kpis.overallHealthPct}%（已激活 ${snap.kpis.onlinePools}/${snap.kpis.totalPools}）`,
        `- 调度建议：${snap.advisor.headline}`,
        '',
        '| 权益池 | 剩余额度 | 周限额剩余 | 占比 | 状态 | 同步方式 |',
        '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ];
    for (const p of snap.pools) {
        const val = p.remaining === null
            ? '未同步'
            : p.unit === 'USD'
                ? `$${p.remaining.toFixed(2)}`
                : p.unit === '%'
                    ? `${p.remaining}%`
                    : `${p.remaining} / ${p.total} ${p.unit}`;
        const weeklyStr = typeof p.meta?.weeklyPct === 'number' ? `${p.meta.weeklyPct}%` : '—';
        lines.push(`| ${p.name} | ${val} | ${weeklyStr} | ${computePoolPct(p)}% | ${p.status} | ${p.syncMode} |`);
    }
    if (snap.kpis.monthlyCreditClaimDue) {
        lines.push('', `> 提醒：${snap.kpis.currentMonth} 的 $10 AI Studio Cloud 赠金尚未记录领取。`);
    }
    console.log(lines.join('\n'));
}
main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
});
