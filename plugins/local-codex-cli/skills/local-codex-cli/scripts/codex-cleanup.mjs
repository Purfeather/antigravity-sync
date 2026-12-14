#!/usr/bin/env node
import { runSessionCleanup } from '../../../lib/session-cleanup.mjs';

function parseArgs(argv) {
  const opts = {
    days: 7,
    mode: 'delete',
    apply: false,
    includeArchived: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--apply' || a === '--confirm') opts.apply = true;
    else if (a === '--include-archived') opts.includeArchived = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--days' && argv[i + 1]?.trim()) opts.days = Number(argv[++i]);
    else if (a === '--mode' && i + 1 < argv.length) opts.mode = String(argv[++i]).toLowerCase();
    else if (a === '--id' && opts.id === undefined && i + 1 < argv.length) opts.id = argv[++i];
    else {
      console.error(`Invalid or incomplete option: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function formatAgeDays(updatedAt) {
  if (!updatedAt) return '-';
  const diffDays = (Date.now() - updatedAt) / 86_400_000;
  if (diffDays < 1) return `${Math.max(0, Math.round(diffDays * 24))}h前`;
  return `${diffDays.toFixed(1)}天前`;
}

function formatMB(bytes) {
  return `${(Number(bytes || 0) / 1_048_576).toFixed(2)} MB`;
}

const opts = parseArgs(process.argv.slice(2));

if (opts.help) {
  console.log(`Usage: node codex-cleanup.mjs [options]

Safely preview or clean up non-ephemeral \`codex exec\` sessions via official \`codex delete --force\` / \`codex archive\`.
Archived, pinned and active sessions are protected. Cleanup pauses while CLI jobs are running.

Options:
  --days <N>            Match codex_exec sessions older than N days (default: 7; 0 = all non-active exec sessions)
  --mode delete|archive Cleanup action (default: delete)
  --id <UUID>           Target one eligible exec session, ignoring the age in days
  --include-archived    Include archived exec sessions in delete previews only (incompatible with --apply)
  --apply               Execute cleanup (omit for dry-run preview)
  --json                Output structured JSON
  -h, --help            Show this help message`);
  process.exit(0);
}

if (opts.mode !== 'delete' && opts.mode !== 'archive') {
  console.error(`Invalid --mode "${opts.mode}". Expected "delete" or "archive".`);
  process.exit(2);
}

if (!Number.isFinite(opts.days) || opts.days < 0) {
  console.error(`Invalid --days value. Expected a non-negative number.`);
  process.exit(2);
}

const report = await runSessionCleanup(opts);

if (opts.json) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (!report.ok && report.error) {
  console.error(`[codex-cleanup] Error: ${report.error}`);
  process.exit(1);
}

const actionLabel = opts.mode === 'archive' ? '归档' : '永久删除';
if (!opts.apply) {
  const rule = opts.id ? '指定的 codex_exec 会话' : `codex_exec 且超过 ${opts.days} 天`;
  console.log(`[预览模式 / Dry-Run] 数据源: ${report.backend} | 规则: ${rule} | 动作: ${actionLabel}`);
  console.log(`匹配会话: ${report.matchedCount} 个（约 ${formatMB(report.totalBytes)}）`);
  for (const s of report.candidates) {
    const title = s.title ? ` | ${s.title.slice(0, 48)}` : '';
    console.log(`  - ${s.id}${s.archived ? '（已归档，仅预览）' : ''} | ${formatAgeDays(s.updatedAt)} | ${s.projectName || '-'} | ${formatMB(s.sizeBytes)}${title}`);
  }
  if (report.matchedCount > 0 && !opts.includeArchived) {
    console.log(`\n确认执行请追加 --apply 参数。`);
  }
  process.exit(0);
}

console.log(`[已执行 ${actionLabel}] 成功: ${report.succeededCount ?? 0} / ${report.matchedCount}，失败: ${report.failedCount ?? 0}`);
for (const r of report.results) {
  if (r.ok) {
    console.log(`  [OK] ${r.id}${r.message ? ` — ${r.message}` : ''}`);
  } else {
    console.log(`  [FAIL] ${r.id} — ${r.error}`);
  }
}
process.exit(report.ok ? 0 : 1);
