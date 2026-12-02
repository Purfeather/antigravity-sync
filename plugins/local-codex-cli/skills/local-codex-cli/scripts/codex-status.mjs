#!/usr/bin/env node
import { createMonitorService } from '../../../lib/monitor-bridge.mjs';
import { formatWindowLabel } from '../../../lib/codex-rpc.mjs';

function formatCountdown(tsMs) {
  if (!tsMs) return '未知';
  const diff = tsMs - Date.now();
  if (diff <= 0) return '即将重置';
  const mins = Math.floor(diff / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days > 0) return `${days}天${hours}小时`;
  if (hours > 0) return `${hours}小时${remMins}分`;
  return `${remMins}分钟`;
}

function formatDate(tsMs) {
  if (!tsMs) return '-';
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const doRedeem = args.includes('--redeem');
const confirmed = args.includes('--confirm');
const creditIdIdx = args.indexOf('--credit-id');
const creditId = creditIdIdx >= 0 ? args[creditIdIdx + 1] : null;

const service = createMonitorService();

if (doRedeem) {
  const result = await service.consumeResetCredit({
    confirm: confirmed,
    creditId,
  });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[Codex Reset Credit] outcome=${result.outcome} ok=${result.ok}`);
    console.log(result.message);
  }
  process.exit(result.ok ? 0 : 1);
}

const data = await service.getStatus({ force: true });

if (asJson) {
  console.log(JSON.stringify(data, null, 2));
  process.exit(0);
}

const rl = data.rateLimits;
console.log(`Codex CLI: ${data.codex.version || '未安装'} (${data.codex.loggedIn ? '已登录' : '未登录'})`);
console.log(`工作状态: ${data.workState.label} — ${data.workState.detail}`);

if (rl?.primary) {
  const p = rl.primary;
  console.log(
    `主配额 (${rl.planType || 'codex'} / ${p.windowLabel || formatWindowLabel(p.windowDurationMins)}): ` +
      `剩余 ${p.remainingPercent}% (已用 ${p.usedPercent}%)，距离重置 ${formatCountdown(p.resetsAt)}`
  );
} else {
  console.log(`配额信息: 不可用${data.rpcError ? ` (${data.rpcError})` : ''}`);
}

if (rl?.secondary) {
  const s = rl.secondary;
  console.log(
    `次配额 (${s.windowLabel}): 剩余 ${s.remainingPercent}% (已用 ${s.usedPercent}%)，距离重置 ${formatCountdown(s.resetsAt)}`
  );
}

if (rl?.resetCredits) {
  console.log(`可用重置卡: ${rl.resetCredits.availableCount} 张`);
  for (const [i, c] of (rl.resetCredits.credits || []).entries()) {
    console.log(`  #${i + 1} [${c.status}] ${c.title} | 到期 ${formatDate(c.expiresAt)} | id=${c.id}`);
  }
}

if (data.processes.activeCliJobs.length > 0) {
  console.log(`活跃 CLI 任务: ${data.processes.activeCliJobs.length} 个`);
  for (const j of data.processes.activeCliJobs) {
    console.log(`  - PID ${j.pid} [${j.mode}] ${j.cwd || ''} (${j.elapsedSec ?? 0}s)`);
  }
}
