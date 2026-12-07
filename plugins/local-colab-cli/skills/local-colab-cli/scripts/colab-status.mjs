#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { createColabBridge } from '../../../lib/monitor-bridge.mjs';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const force = args.includes('--force');
const checkUpdate = args.includes('--check-update');
const confirmFlag = args.includes('--confirm');

const switchIdx = args.indexOf('--switch');
const switchTarget = switchIdx >= 0 ? args[switchIdx + 1] : null;

const bridge = createColabBridge();

export function resolveSwitchTarget(accounts, target) {
  const key = target.toLowerCase();
  const exact = accounts.find((a) => a.id === target) || accounts.find((a) => a.email.toLowerCase() === key);
  if (exact) return exact;
  const aliases = accounts.filter((a) => a.alias.toLowerCase() === key);
  if (aliases.length > 1) {
    throw new Error('别名对应多个账号，请指定邮箱或 ID：' + aliases.map((a) => `${a.email} (${a.id})`).join('、'));
  }
  return aliases[0];
}

async function main() {
  if (checkUpdate) {
    const out = await bridge.checkCliUpdate();
    if (asJson) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(out.message);
    }
    process.exit(out.ok ? 0 : 1);
  }

  if (switchTarget) {
    const status = await bridge.getStatus({ force: false });
    let match;
    try {
      match = resolveSwitchTarget(status.accounts || [], switchTarget);
    } catch (err) {
      console.error(asJson ? JSON.stringify({ ok: false, message: err.message }) : err.message);
      process.exit(1);
    }
    if (!match) {
      const msg = `Account not found: ${switchTarget}`;
      console.error(asJson ? JSON.stringify({ ok: false, message: msg }) : msg);
      process.exit(1);
    }
    const res = await bridge.switchAccount({
      accountId: match.id,
      confirmIfActive: confirmFlag,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(res.message);
    }
    process.exit(res.ok ? 0 : 1);
  }

  const status = await bridge.getStatus({ force });
  if (asJson) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  const cli = status.cli || {};
  console.log(`Colab CLI: ${cli.installed ? `v${cli.version || '?'} (${cli.path})` : 'Not found'}`);
  if (cli.updateAvailable) {
    console.log(`Update available: v${cli.latestVersion}`);
  }
  console.log(`State: ${status.workState?.label || 'Unknown'} (${status.workState?.detail || ''})`);
  if (status.summary?.accountCount > 0) {
    console.log(
      `Total CU: ${status.summary.totalBalance.toFixed(2)} / ${status.summary.totalMonthlyQuota} CU | Burn: ${status.summary.totalBurnRateHourly.toFixed(2)} CU/hr | Active VMs: ${status.summary.totalActiveAssignments}`
    );
    for (const a of status.accounts) {
      const activeTag = a.isActive ? '[ACTIVE] ' : '         ';
      const bal = a.balance != null ? `${Number(a.balance).toFixed(2)} CU` : 'N/A';
      const reset = a.cycle?.configured
        ? `next reset ${a.cycle.nextResetDate} (${a.cycle.daysUntilReset}d)`
        : 'reset day unset';
      console.log(`  ${activeTag}${a.alias} <${a.email}> | ${bal} | ${reset}${a.error ? ` | ERR: ${a.error}` : ''}`);
    }
  } else {
    console.log('No bound accounts yet. Open the Colab Monitor sidebar to bind your Google accounts.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
