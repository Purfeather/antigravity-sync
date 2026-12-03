import { collectAntigravityQuota } from '../collectors/antigravity.js';
import { collectColabQuota } from '../collectors/colab.js';
export async function refreshAllCollectors(store, now = new Date()) {
    const [agySettled, colabSettled] = await Promise.allSettled([
        collectAntigravityQuota(now),
        collectColabQuota(now),
    ]);
    const items = [];
    if (agySettled.status === 'fulfilled') {
        items.push({ poolId: 'antigravity', ...agySettled.value });
    }
    else {
        items.push({
            poolId: 'antigravity',
            status: {
                id: 'antigravity',
                available: false,
                message: `Agy CLI 采集异常: ${String(agySettled.reason)}`,
                installHint: 'agy usage --json  (安装 Antigravity CLI 后自动识别)',
                lastCheckedAt: now.toISOString(),
            },
        });
    }
    if (colabSettled.status === 'fulfilled') {
        items.push({ poolId: 'colab', ...colabSettled.value });
    }
    else {
        items.push({
            poolId: 'colab',
            status: {
                id: 'colab',
                available: false,
                message: `Colab 采集异常: ${String(colabSettled.reason)}`,
                installHint: 'uv tool install google-colab-cli && colab auth',
                lastCheckedAt: now.toISOString(),
            },
        });
    }
    return store.applyRefreshResults(items, now);
}
